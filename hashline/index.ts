// pi-web hashline: overrides pi's built-in `read` and `edit` tools with hash-anchored line IDs
// (LINE#HASH|content) for small local models, keeping exact-match oldText/newText as a fallback.

import { constants } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { Type } from "typebox";
import { applyEdits, DEFAULT_READ_BYTES, DEFAULT_READ_LINES, formatFileRead, normalizeEditInput } from "./hashline.ts";

export interface CtxLike {
	cwd: string;
	model?: { input?: string[]; inputLimits?: { images?: { resize?: { maxWidth?: number; maxHeight?: number; maxBytes?: number; jpegQuality?: number } } } };
}

export interface ToolResult {
	content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
	details?: unknown;
	isError?: boolean;
}

export interface PiLike {
	registerTool(tool: {
		name: string;
		label: string;
		description: string;
		promptSnippet?: string;
		promptGuidelines?: string[];
		parameters: unknown;
		execute(id: string, params: any, signal: AbortSignal | undefined, onUpdate: unknown, ctx: CtxLike): Promise<ToolResult>;
	}): void;
}

const MAX_IMAGE_BYTES = 2_000_000;

function sniffImageMime(buf: Buffer): string | null {
	if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
	if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")) return "image/gif";
	if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
	return null;
}

function resolvePath(raw: string, cwd: string): string {
	const cleaned = raw.startsWith("@") ? raw.slice(1) : raw;
	const expanded = cleaned === "~" ? homedir() : cleaned.startsWith("~/") ? resolve(homedir(), cleaned.slice(2)) : cleaned;
	return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

// Per-file async queue so concurrent edits to the same path never race.
const fileQueues = new Map<string, Promise<unknown>>();
function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	const prev = fileQueues.get(filePath) ?? Promise.resolve();
	const next = prev.catch(() => {}).then(fn);
	fileQueues.set(filePath, next);
	void next.finally(() => {
		if (fileQueues.get(filePath) === next) fileQueues.delete(filePath);
	});
	return next;
}

const readSchema = Type.Object({
	path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

const editItemSchema = Type.Object({
	start: Type.Optional(Type.String({ description: 'Start line anchor from read, e.g. "42#k9". Preferred over oldText.' })),
	end: Type.Optional(Type.String({ description: 'Optional inclusive end line anchor for multi-line replacement, e.g. "48#m2".' })),
	after: Type.Optional(Type.Boolean({ description: "When true, insert newText after the start line without replacing it." })),
	oldText: Type.Optional(Type.String({ description: "Fallback exact text to replace if not using start/end LINE#HASH anchors." })),
	newText: Type.String({ description: "Replacement text (empty string deletes the targeted lines). Do not include LINE#HASH| prefixes." }),
});

const editSchema = Type.Object({
	path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
	edits: Type.Array(editItemSchema, {
		description: "One or more non-overlapping edits matched against the current file. Prefer start/end LINE#HASH anchors from read.",
	}),
});

export default function hashline(pi: PiLike): void {
	pi.registerTool({
		name: "read",
		label: "read",
		description: `Read a file. Text lines are prefixed with LINE#HASH| anchors (e.g. 42#k9|code) for exact editing with the edit tool. Default cap is ${DEFAULT_READ_LINES} lines or ${DEFAULT_READ_BYTES / 1024}KB; pass offset/limit to paginate. Supports PNG/JPEG/GIF/WebP images.`,
		promptSnippet: "Read file contents with LINE#HASH line anchors for reliable editing",
		promptGuidelines: ["Use read to examine files instead of cat or sed.", "Use the LINE#HASH anchors from read when calling edit."],
		parameters: readSchema,
		async execute(_id, params: { path: string; offset?: number; limit?: number }, signal, _onUpdate, ctx) {
			if (signal?.aborted) return { content: [{ type: "text", text: "Operation aborted" }], isError: true };
			const full = resolvePath(params.path, ctx.cwd);
			await access(full, constants.R_OK);
			const buf = await readFile(full);
			const mimeType = sniffImageMime(buf);
			if (mimeType) {
				if (ctx.model?.input && !ctx.model.input.includes("image")) {
					return { content: [{ type: "text", text: `Read image file [${mimeType}] (current model does not support images).` }] };
				}
				if (buf.length > MAX_IMAGE_BYTES) {
					return { content: [{ type: "text", text: `Image ${params.path} is ${(buf.length / 1_000_000).toFixed(1)} MB (limit 2 MB).` }], isError: true };
				}
				return {
					content: [
						{ type: "text", text: `Read image file [${mimeType}]` },
						{ type: "image", data: buf.toString("base64"), mimeType },
					],
				};
			}
			const result = formatFileRead(buf.toString("utf8"), { offset: params.offset, limit: params.limit });
			return {
				content: [{ type: "text", text: result.text }],
				details: { startLine: result.startLine, endLine: result.endLine, totalLines: result.totalLines, truncated: result.truncated },
			};
		},
	});

	pi.registerTool({
		name: "edit",
		label: "edit",
		description:
			"Edit a file atomically using LINE#HASH anchors from read (preferred: { start, end?, newText, after? }) or exact-match { oldText, newText }. All anchors are verified before writing; a mismatch returns fresh anchors.",
		promptSnippet: "Make precise file edits using LINE#HASH anchors from read (or exact oldText replacement)",
		promptGuidelines: [
			"Prefer edit with start/end LINE#HASH anchors from read (no need to copy unchanged lines).",
			"When changing multiple locations in one file, batch them into one edit call's edits[] array.",
			"On a hash mismatch error, use the updated LINE#HASH anchors returned in the error without re-reading the whole file.",
		],
		parameters: editSchema,
		async execute(_id, rawParams: unknown, signal, _onUpdate, ctx) {
			if (signal?.aborted) return { content: [{ type: "text", text: "Operation aborted" }], isError: true };
			const { path: rawPath, edits } = normalizeEditInput(rawParams);
			if (!rawPath) return { content: [{ type: "text", text: "Edit input is invalid: missing path." }], isError: true };
			const full = resolvePath(rawPath, ctx.cwd);
			return withFileLock(full, async () => {
				await access(full, constants.R_OK | constants.W_OK);
				const original = await readFile(full, "utf8");
				const applied = applyEdits(original, edits);
				if (!applied.ok) return { content: [{ type: "text", text: applied.error }], isError: true };
				await writeFile(full, applied.content, "utf8");
				return {
					content: [{ type: "text", text: `Updated ${rawPath} (${applied.changedLines} lines touched):\n${applied.diff}` }],
					details: { diff: applied.diff, changedLines: applied.changedLines },
				};
			});
		},
	});
}
