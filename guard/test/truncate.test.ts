import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanSpillDir, truncateToolOutput } from "../truncate.ts";

test("truncateToolOutput leaves small outputs and other tools untouched", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-trunc-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	assert.equal(truncateToolOutput("bash", "ok\n", "c1", dir), undefined);
	assert.equal(truncateToolOutput("read", "x\n".repeat(1000), "c2", dir), undefined);
});

test("truncateToolOutput caps bash output to head+tail, preserves RESULT line, and spills full text", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-trunc-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const lines = Array.from({ length: 400 }, (_, i) => `line-${i + 1}`);
	lines[150] = 'RESULT {"ok":true,"file":"/tmp/screen.png"}';
	const full = lines.join("\n");

	const res = truncateToolOutput("bash", full, "call-1", dir);
	assert.ok(res);
	assert.ok(res.text.includes("line-1"));
	assert.ok(res.text.includes("line-25"));
	assert.ok(res.text.includes('RESULT {"ok":true,"file":"/tmp/screen.png"}'));
	assert.ok(res.text.includes("line-400"));
	assert.ok(!res.text.includes("line-150\n"));
	assert.ok(res.text.includes(res.spillPath));
	assert.equal(readFileSync(res.spillPath, "utf8"), full);

	cleanSpillDir(dir);
	assert.equal(existsSync(dir), false);
});

test("truncateToolOutput head-truncates oversized grep/find results and spills to disk", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-trunc-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const full = Array.from({ length: 250 }, (_, i) => `src/file-${i + 1}.ts:1:match`).join("\n");
	const res = truncateToolOutput("grep", full, "call-2", dir);
	assert.ok(res);
	assert.ok(res.text.includes("src/file-1.ts"));
	assert.ok(!res.text.includes("src/file-250.ts"));
	assert.equal(readFileSync(res.spillPath, "utf8"), full);
});
