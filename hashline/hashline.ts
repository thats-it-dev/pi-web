// Pure hash-anchored read/edit logic. Zero runtime dependencies.

/** Unambiguous lowercase alphanumeric alphabet (omits 0, 1, i, l, o): 31^2 = 961 2-char buckets. */
export const HASH_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const BASE = HASH_ALPHABET.length;
const BUCKETS = BASE * BASE;

export const DEFAULT_READ_LINES = 400;
export const DEFAULT_READ_BYTES = 20 * 1024;
export const HARD_READ_LINES = 2000;
export const HARD_READ_BYTES = 50 * 1024;
const MAX_DIFF_LINES = 80;

const ANCHOR_RE = /^\s*(\d+)#([2-9a-hjkmnpqrstuvwxyz]{2})(?:\|[\s\S]*)?$/;
const PREFIX_RE = /^\d+#[2-9a-hjkmnpqrstuvwxyz]{2}\|/;

/** Deterministic 2-char FNV-1a hash of a single line (trailing CR stripped). */
export function lineHash(line: string): string {
	const s = line.endsWith("\r") ? line.slice(0, -1) : line;
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	const n = h % BUCKETS;
	return HASH_ALPHABET[Math.floor(n / BASE)] + HASH_ALPHABET[n % BASE];
}

/** Formats one 1-indexed line with its anchor prefix. */
export function formatLine(lineNo: number, line: string): string {
	return `${lineNo}#${lineHash(line)}|${line}`;
}

export interface ReadResult {
	text: string;
	startLine: number;
	endLine: number;
	totalLines: number;
	truncated: boolean;
	totalBytes: number;
}

/** Splits file text into logical lines (without trailing empty element from final newline). */
export function splitLines(text: string): { bom: string; eol: "\r\n" | "\n"; lines: string[]; trailingNewline: boolean } {
	const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
	const body = bom ? text.slice(1) : text;
	if (body.length === 0) return { bom, eol: "\n", lines: [], trailingNewline: false };
	const crlf = body.includes("\r\n");
	const eol: "\r\n" | "\n" = crlf ? "\r\n" : "\n";
	const normalized = crlf ? body.replace(/\r\n/g, "\n") : body;
	const trailingNewline = normalized.endsWith("\n");
	const raw = normalized.split("\n");
	if (trailingNewline) raw.pop();
	return { bom, eol, lines: raw, trailingNewline };
}

/** Formats a file read with LINE#HASH| prefixes and local-model-friendly default caps. */
export function formatFileRead(
	content: string,
	opts: { offset?: number; limit?: number; defaultMaxLines?: number; defaultMaxBytes?: number; hardMaxLines?: number; hardMaxBytes?: number } = {},
): ReadResult {
	const totalBytes = Buffer.byteLength(content, "utf8");
	const { lines } = splitLines(content);
	const totalLines = lines.length;
	if (totalLines === 0) {
		return { text: "(empty file)", startLine: 1, endLine: 0, totalLines: 0, truncated: false, totalBytes };
	}
	const startLine = Math.max(1, Math.floor(opts.offset ?? 1));
	if (startLine > totalLines) {
		return {
			text: `Offset ${startLine} is past end of file (${totalLines} lines).`,
			startLine,
			endLine: totalLines,
			totalLines,
			truncated: false,
			totalBytes,
		};
	}
	const explicitLimit = typeof opts.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : undefined;
	const maxLines = explicitLimit !== undefined ? Math.min(explicitLimit, opts.hardMaxLines ?? HARD_READ_LINES) : (opts.defaultMaxLines ?? DEFAULT_READ_LINES);
	const maxBytes = explicitLimit !== undefined ? (opts.hardMaxBytes ?? HARD_READ_BYTES) : (opts.defaultMaxBytes ?? DEFAULT_READ_BYTES);

	const out: string[] = [];
	let bytes = 0;
	let endLine = startLine - 1;
	let hitByteCap = false;
	for (let i = startLine - 1; i < totalLines && out.length < maxLines; i++) {
		const formatted = formatLine(i + 1, lines[i]);
		const b = Buffer.byteLength(formatted, "utf8") + (out.length > 0 ? 1 : 0);
		if (out.length > 0 && bytes + b > maxBytes) {
			hitByteCap = true;
			break;
		}
		out.push(formatted);
		bytes += b;
		endLine = i + 1;
	}
	const truncated = endLine < totalLines || hitByteCap;
	let text = out.join("\n");
	if (truncated) {
		const sizeKb = (totalBytes / 1024).toFixed(1);
		text += `\n\n[Showing lines ${startLine}-${endLine} of ${totalLines} (${sizeKb} KB). Use read with offset=${endLine + 1} for more.]`;
	}
	return { text, startLine, endLine, totalLines, truncated, totalBytes };
}

/** Parses an anchor like "42#k9" (or "42#k9|..." if the model copied the line). */
export function parseAnchor(raw: string): { line: number; hash: string } | null {
	const m = ANCHOR_RE.exec(raw);
	if (!m) return null;
	const line = Number(m[1]);
	if (!Number.isInteger(line) || line < 1) return null;
	return { line, hash: m[2] };
}

/** Strips accidental LINE#HASH| prefixes when a model copies formatted lines into newText. */
export function stripHashPrefixes(text: string): string {
	if (!text) return text;
	const lines = text.split("\n");
	const nonEmpty = lines.filter((l) => l.length > 0);
	if (nonEmpty.length === 0) return text;
	if (!nonEmpty.every((l) => PREFIX_RE.test(l))) return text;
	return lines.map((l) => l.replace(PREFIX_RE, "")).join("\n");
}

export type HashEdit = {
	start: string;
	end?: string;
	newText: string;
	after?: boolean;
};

export type LegacyEdit = {
	oldText: string;
	newText: string;
};

export type RawEdit = HashEdit | LegacyEdit;

function isEditObj(v: unknown): v is Record<string, unknown> {
	if (!v || typeof v !== "object" || Array.isArray(v)) return false;
	const o = v as Record<string, unknown>;
	return (typeof o.start === "string" && typeof o.newText === "string") || (typeof o.oldText === "string" && typeof o.newText === "string");
}

/** Normalizes malformed single-edit or JSON-string edits inputs from small models. */
export function normalizeEditInput(raw: unknown): { path?: string; edits: RawEdit[] } {
	if (!raw || typeof raw !== "object") return { edits: [] };
	const o = raw as Record<string, unknown>;
	const path = typeof o.path === "string" ? o.path : undefined;
	let edits: unknown = o.edits;
	if (typeof edits === "string") {
		try {
			edits = JSON.parse(edits);
		} catch {
			edits = [];
		}
	}
	const list: RawEdit[] = [];
	if (Array.isArray(edits)) {
		for (const item of edits) if (isEditObj(item)) list.push(item as RawEdit);
	} else if (isEditObj(edits)) {
		list.push(edits as RawEdit);
	}
	if (isEditObj(o)) {
		if (typeof o.start === "string") {
			list.push({
				start: o.start,
				...(typeof o.end === "string" ? { end: o.end } : {}),
				newText: o.newText as string,
				...(typeof o.after === "boolean" ? { after: o.after } : {}),
			});
		} else if (typeof o.oldText === "string") {
			list.push({ oldText: o.oldText, newText: o.newText as string });
		}
	}
	return { path, edits: list };
}

type LineOp = {
	kind: "replace" | "insertAfter";
	/** 0-indexed inclusive start line */
	startIdx: number;
	/** 0-indexed inclusive end line */
	endIdx: number;
	replacementLines: string[];
};

function contextSnippet(lines: string[], center1: number): string {
	const lo = Math.max(1, center1 - 2);
	const hi = Math.min(lines.length, center1 + 2);
	const out: string[] = [];
	for (let n = lo; n <= hi; n++) {
		const marker = n === center1 ? ">>> " : "    ";
		out.push(`${marker}${formatLine(n, lines[n - 1])}`);
	}
	return out.join("\n");
}

export type ApplyEditsResult =
	| { ok: true; content: string; diff: string; changedLines: number }
	| { ok: false; error: string };

/** Validates and applies hash-anchored and/or exact-match edits atomically against original content. */
export function applyEdits(original: string, edits: RawEdit[]): ApplyEditsResult {
	if (!edits.length) return { ok: false, error: "Edit input is invalid: edits must contain at least one edit." };
	const { bom, eol, lines, trailingNewline } = splitLines(original);
	const hasHash = edits.some((e) => "start" in e);
	const hasLegacy = edits.some((e) => "oldText" in e && !("start" in e));

	// Pure exact-match path: preserves character-level replacement semantics cleanly.
	if (hasLegacy && !hasHash) {
		return applyLegacyEdits(original, bom, eol, edits as LegacyEdit[]);
	}

	const ops: LineOp[] = [];
	const errors: string[] = [];

	for (let idx = 0; idx < edits.length; idx++) {
		const edit = edits[idx];
		if ("start" in edit) {
			const s = parseAnchor(edit.start);
			if (!s) {
				errors.push(`Edit #${idx + 1}: invalid start anchor "${edit.start}" (expected "<line>#<2-char-hash>", e.g. "42#k9").`);
				continue;
			}
			if (s.line > lines.length) {
				errors.push(`Edit #${idx + 1}: start line ${s.line} is out of range (file has ${lines.length} lines).`);
				continue;
			}
			const actualStartHash = lineHash(lines[s.line - 1]);
			if (actualStartHash !== s.hash) {
				errors.push(
					`Edit #${idx + 1}: hash mismatch at line ${s.line} (expected ${s.line}#${s.hash}, actual ${s.line}#${actualStartHash}). Current lines:\n${contextSnippet(lines, s.line)}`,
				);
				continue;
			}
			let endLine = s.line;
			if (edit.end !== undefined) {
				if (edit.after) {
					errors.push(`Edit #${idx + 1}: cannot combine "after: true" with "end".`);
					continue;
				}
				const e = parseAnchor(edit.end);
				if (!e) {
					errors.push(`Edit #${idx + 1}: invalid end anchor "${edit.end}".`);
					continue;
				}
				if (e.line < s.line || e.line > lines.length) {
					errors.push(`Edit #${idx + 1}: end line ${e.line} is out of range (${s.line}..${lines.length}).`);
					continue;
				}
				const actualEndHash = lineHash(lines[e.line - 1]);
				if (actualEndHash !== e.hash) {
					errors.push(
						`Edit #${idx + 1}: hash mismatch at line ${e.line} (expected ${e.line}#${e.hash}, actual ${e.line}#${actualEndHash}). Current lines:\n${contextSnippet(lines, e.line)}`,
					);
					continue;
				}
				endLine = e.line;
			}
			const clean = stripHashPrefixes(edit.newText.replace(/\r\n/g, "\n"));
			const replacementLines = clean === "" ? [] : clean.split("\n");
			ops.push({
				kind: edit.after ? "insertAfter" : "replace",
				startIdx: s.line - 1,
				endIdx: endLine - 1,
				replacementLines,
			});
		} else {
			// Mixed call with a legacy oldText edit: resolve to exact full-line range.
			const normOld = edit.oldText.replace(/\r\n/g, "\n");
			const joined = lines.join("\n");
			const first = joined.indexOf(normOld);
			if (first < 0) {
				errors.push(`Edit #${idx + 1}: oldText not found in file.`);
				continue;
			}
			if (joined.indexOf(normOld, first + 1) >= 0) {
				errors.push(`Edit #${idx + 1}: oldText matches multiple locations; use LINE#HASH anchors or more context.`);
				continue;
			}
			const before = joined.slice(0, first);
			const after = joined.slice(first + normOld.length);
			const lineStart = before.lastIndexOf("\n") + 1;
			const nextNl = after.indexOf("\n");
			const lineEnd = nextNl < 0 ? joined.length : first + normOld.length + nextNl;
			const startIdx = before === "" ? 0 : before.slice(0, lineStart).split("\n").length - 1;
			const spanText = joined.slice(lineStart, lineEnd);
			const spanLineCount = spanText.split("\n").length;
			const prefixOnFirst = joined.slice(lineStart, first);
			const suffixOnLast = joined.slice(first + normOld.length, lineEnd);
			const cleanNew = stripHashPrefixes(edit.newText.replace(/\r\n/g, "\n"));
			const replacedBlock = `${prefixOnFirst}${cleanNew}${suffixOnLast}`;
			ops.push({
				kind: "replace",
				startIdx,
				endIdx: startIdx + spanLineCount - 1,
				replacementLines: replacedBlock === "" && prefixOnFirst === "" && suffixOnLast === "" ? [] : replacedBlock.split("\n"),
			});
		}
	}

	if (errors.length) return { ok: false, error: errors.join("\n\n") };

	// Detect overlapping replace ranges (insertAfter at the same line is allowed after sorting, replace overlaps are rejected).
	const sorted = [...ops].sort((a, b) => a.startIdx - b.startIdx || (a.kind === "replace" ? -1 : 1));
	for (let i = 1; i < sorted.length; i++) {
		const prev = sorted[i - 1];
		const cur = sorted[i];
		if (prev.kind === "replace" && cur.kind === "replace" && cur.startIdx <= prev.endIdx) {
			return {
				ok: false,
				error: `Overlapping edits at lines ${prev.startIdx + 1}-${prev.endIdx + 1} and ${cur.startIdx + 1}-${cur.endIdx + 1}. Merge them into one edit.`,
			};
		}
	}

	// Apply from bottom to top so earlier line indices remain valid.
	const next = [...lines];
	const desc = [...ops].sort((a, b) => b.startIdx - a.startIdx || (b.kind === "insertAfter" ? 1 : -1));
	let changedLines = 0;
	for (const op of desc) {
		if (op.kind === "insertAfter") {
			next.splice(op.startIdx + 1, 0, ...op.replacementLines);
			changedLines += op.replacementLines.length;
		} else {
			const count = op.endIdx - op.startIdx + 1;
			next.splice(op.startIdx, count, ...op.replacementLines);
			changedLines += Math.max(count, op.replacementLines.length);
		}
	}

	const newContent = bom + (next.length ? next.join(eol) + (trailingNewline || next.length > 0 ? eol : "") : "");
	const diff = formatCompactDiff(lines, next);
	return { ok: true, content: newContent, diff, changedLines };
}

function applyLegacyEdits(original: string, bom: string, eol: "\r\n" | "\n", edits: LegacyEdit[]): ApplyEditsResult {
	const body = bom ? original.slice(1) : original;
	const norm = eol === "\r\n" ? body.replace(/\r\n/g, "\n") : body;
	const matches: { start: number; end: number; newText: string }[] = [];
	for (let i = 0; i < edits.length; i++) {
		const oldText = edits[i].oldText.replace(/\r\n/g, "\n");
		const newText = stripHashPrefixes(edits[i].newText.replace(/\r\n/g, "\n"));
		if (!oldText) return { ok: false, error: `Edit #${i + 1}: oldText cannot be empty.` };
		const at = norm.indexOf(oldText);
		if (at < 0) return { ok: false, error: `Edit #${i + 1}: oldText not found in file. Use LINE#HASH anchors from read to avoid mismatch.` };
		if (norm.indexOf(oldText, at + 1) >= 0) {
			return { ok: false, error: `Edit #${i + 1}: oldText matched multiple locations; use LINE#HASH anchors or more context.` };
		}
		matches.push({ start: at, end: at + oldText.length, newText });
	}
	matches.sort((a, b) => a.start - b.start);
	for (let i = 1; i < matches.length; i++) {
		if (matches[i].start < matches[i - 1].end) return { ok: false, error: "Overlapping edits detected. Merge nearby edits into one." };
	}
	let out = norm;
	for (let i = matches.length - 1; i >= 0; i--) {
		out = out.slice(0, matches[i].start) + matches[i].newText + out.slice(matches[i].end);
	}
	const oldLines = splitLines(original).lines;
	const restored = bom + (eol === "\r\n" ? out.replace(/\n/g, "\r\n") : out);
	const newLines = splitLines(restored).lines;
	return {
		ok: true,
		content: restored,
		diff: formatCompactDiff(oldLines, newLines),
		changedLines: Math.max(1, Math.abs(newLines.length - oldLines.length) + edits.length),
	};
}

/** Compact diff summary bounded to MAX_DIFF_LINES with updated LINE#HASH anchors on added lines. */
export function formatCompactDiff(before: string[], after: string[]): string {
	let prefix = 0;
	while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
	let bEnd = before.length - 1;
	let aEnd = after.length - 1;
	while (bEnd >= prefix && aEnd >= prefix && before[bEnd] === after[aEnd]) {
		bEnd--;
		aEnd--;
	}
	if (prefix > bEnd && prefix > aEnd) return "(no changes)";
	const out: string[] = [];
	const ctxStart = Math.max(0, prefix - 2);
	const ctxEndAfter = Math.min(after.length - 1, aEnd + 2);
	out.push(`@@ -${prefix + 1},${Math.max(0, bEnd - prefix + 1)} +${prefix + 1},${Math.max(0, aEnd - prefix + 1)} @@`);
	for (let i = ctxStart; i < prefix; i++) out.push(`  ${formatLine(i + 1, after[i])}`);
	for (let i = prefix; i <= bEnd; i++) out.push(`- ${i + 1}|${before[i]}`);
	for (let i = prefix; i <= aEnd; i++) out.push(`+ ${formatLine(i + 1, after[i])}`);
	for (let i = aEnd + 1; i <= ctxEndAfter; i++) out.push(`  ${formatLine(i + 1, after[i])}`);
	if (out.length > MAX_DIFF_LINES) {
		return [...out.slice(0, MAX_DIFF_LINES), `... (${out.length - MAX_DIFF_LINES} more diff lines omitted)`].join("\n");
	}
	return out.join("\n");
}
