// Local-model tool-output truncation with spill-to-file.
// Tightens pi's cloud-sized 50 KB / 2,000-line defaults down to budgets small local models handle
// cleanly without context bloat, while saving the complete output under /tmp/pi-out/<pid>/ so the
// model can read or grep specific lines on demand.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const BASH_MAX_LINES = 150;
export const BASH_MAX_BYTES = 12 * 1024;
export const BASH_HEAD_LINES = 25;
export const BASH_TAIL_LINES = 125;

export const SEARCH_MAX_LINES = 120;
export const SEARCH_MAX_BYTES = 10 * 1024;

export interface TruncatedResult {
	text: string;
	spillPath: string;
	originalLines: number;
	originalBytes: number;
}

export function spillDir(pid = process.pid, root = tmpdir()): string {
	return join(root, "pi-out", String(pid));
}

export function cleanSpillDir(dir: string): void {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		// best effort
	}
}

function safeName(id: string): string {
	return id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "out";
}

function capBytesFromHead(lines: string[], maxBytes: number): string[] {
	const out: string[] = [];
	let bytes = 0;
	for (const line of lines) {
		const b = Buffer.byteLength(line, "utf8") + (out.length ? 1 : 0);
		if (out.length > 0 && bytes + b > maxBytes) break;
		if (out.length === 0 && b > maxBytes) {
			out.push(line.slice(0, maxBytes) + "…");
			break;
		}
		out.push(line);
		bytes += b;
	}
	return out;
}

function capBytesFromTail(lines: string[], maxBytes: number): string[] {
	const out: string[] = [];
	let bytes = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i];
		const b = Buffer.byteLength(line, "utf8") + (out.length ? 1 : 0);
		if (out.length > 0 && bytes + b > maxBytes) break;
		if (out.length === 0 && b > maxBytes) {
			out.push("…" + line.slice(-maxBytes));
			break;
		}
		out.push(line);
		bytes += b;
	}
	return out.reverse();
}

/**
 * Truncates oversized `bash`, `grep`, or `find` output and writes the full text to `dir/<id>.log`.
 * Returns undefined when the tool is not capped or the output already fits within its budget.
 */
export function truncateToolOutput(toolName: string, text: string, toolCallId: string, dir = spillDir()): TruncatedResult | undefined {
	if (toolName !== "bash" && toolName !== "grep" && toolName !== "find") return undefined;
	const originalBytes = Buffer.byteLength(text, "utf8");
	const lines = text.split("\n");
	const originalLines = lines.length;
	const maxLines = toolName === "bash" ? BASH_MAX_LINES : SEARCH_MAX_LINES;
	const maxBytes = toolName === "bash" ? BASH_MAX_BYTES : SEARCH_MAX_BYTES;
	if (originalLines <= maxLines && originalBytes <= maxBytes) return undefined;

	const spillPath = join(dir, `${safeName(toolCallId)}.log`);
	try {
		mkdirSync(dirname(spillPath), { recursive: true });
		writeFileSync(spillPath, text, "utf8");
	} catch {
		// Still truncate so a full disk doesn't blow the model's context.
	}

	const sizeKb = (originalBytes / 1024).toFixed(1);
	const notice = `[pi-guard: truncated from ${originalLines} lines (${sizeKb} KB); full output saved to ${spillPath} — use read/grep to inspect]`;

	if (toolName === "bash") {
		const headBudget = Math.floor(maxBytes * 0.25);
		const tailBudget = maxBytes - headBudget;
		const head = capBytesFromHead(lines.slice(0, BASH_HEAD_LINES), headBudget);
		const remaining = lines.slice(head.length);
		const tail = capBytesFromTail(remaining.slice(-BASH_TAIL_LINES), tailBudget);
		const lastResult = lines.filter((l) => l.startsWith("RESULT ")).pop();
		const keptSet = new Set([...head, ...tail]);
		const parts = [...head, "", notice];
		if (lastResult && !keptSet.has(lastResult)) parts.push(lastResult);
		if (tail.length) parts.push("", ...tail);
		return { text: parts.join("\n"), spillPath, originalLines, originalBytes };
	}

	const head = capBytesFromHead(lines.slice(0, SEARCH_MAX_LINES), maxBytes);
	return { text: [...head, "", notice].join("\n"), spillPath, originalLines, originalBytes };
}
