import assert from "node:assert/strict";
import test from "node:test";
import { applyEdits, formatFileRead, formatLine, lineHash, normalizeEditInput, parseAnchor, stripHashPrefixes } from "../hashline.ts";

test("lineHash is deterministic, 2 chars from unambiguous alphabet, and ignores trailing CR", () => {
	const h = lineHash("const x = 1;");
	assert.equal(h.length, 2);
	assert.equal(lineHash("const x = 1;\r"), h);
	assert.match(h, /^[2-9a-hjkmnpqrstuvwxyz]{2}$/);
	assert.notEqual(lineHash("const x = 1;"), lineHash("const x = 2;"));
});

test("formatFileRead prefixes lines, caps at 400 lines by default, and respects explicit limit", () => {
	const big = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
	const r = formatFileRead(big);
	assert.equal(r.startLine, 1);
	assert.equal(r.endLine, 400);
	assert.equal(r.totalLines, 500);
	assert.equal(r.truncated, true);
	assert.match(r.text, /^1#[2-9a-z]{2}\|line 1\n/);
	assert.match(r.text, /offset=401/);

	const page2 = formatFileRead(big, { offset: 401, limit: 200 });
	assert.equal(page2.startLine, 401);
	assert.equal(page2.endLine, 500);
	assert.equal(page2.truncated, false);
	assert.match(page2.text, /^401#[2-9a-z]{2}\|line 401/);
});

test("parseAnchor accepts both LINE#HASH and copied LINE#HASH|content", () => {
	assert.deepEqual(parseAnchor("42#k9"), { line: 42, hash: "k9" });
	assert.deepEqual(parseAnchor("42#k9|  const x = 1;"), { line: 42, hash: "k9" });
	assert.equal(parseAnchor("0#k9"), null);
	assert.equal(parseAnchor("nope"), null);
});

test("stripHashPrefixes strips LINE#HASH| only when copied on all non-empty lines", () => {
	const a = formatLine(1, "alpha");
	const b = formatLine(2, "beta");
	assert.equal(stripHashPrefixes(`${a}\n${b}`), "alpha\nbeta");
	assert.equal(stripHashPrefixes("plain text\nno prefix"), "plain text\nno prefix");
});

test("applyEdits supports single-line replace, range replace, delete, and after insert", () => {
	const src = "alpha\nbeta\ngamma\ndelta\n";
	const h1 = `1#${lineHash("alpha")}`;
	const h2 = `2#${lineHash("beta")}`;
	const h3 = `3#${lineHash("gamma")}`;
	const h4 = `4#${lineHash("delta")}`;

	// Multi-edit: replace 2..3, insert after 4, replace 1
	const res = applyEdits(src, [
		{ start: h1, newText: "ALPHA" },
		{ start: h2, end: h3, newText: "BETA_GAMMA" },
		{ start: h4, after: true, newText: "epsilon" },
	]);
	assert.equal(res.ok, true);
	if (!res.ok) return;
	assert.equal(res.content, "ALPHA\nBETA_GAMMA\ndelta\nepsilon\n");
	assert.match(res.diff, /\+ 1#[2-9a-z]{2}\|ALPHA/);

	// Delete line 2
	const del = applyEdits(src, [{ start: h2, newText: "" }]);
	assert.equal(del.ok, true);
	if (!del.ok) return;
	assert.equal(del.content, "alpha\ngamma\ndelta\n");
});

test("applyEdits rejects hash mismatch atomically with fresh-anchor snippet", () => {
	const src = "one\ntwo\nthree\nfour\n";
	const badHash = lineHash("two") === "22" ? "33" : "22";
	const res = applyEdits(src, [{ start: `2#${badHash}`, newText: "TWO" }]);
	assert.equal(res.ok, false);
	if (res.ok) return;
	assert.match(res.error, /hash mismatch at line 2/);
	assert.ok(res.error.includes(`>>> ${formatLine(2, "two")}`));
});

test("applyEdits supports backwards-compatible oldText/newText fallback and preserves BOM/CRLF", () => {
	const src = "\uFEFFline one\r\nline two\r\nline three\r\n";
	const res = applyEdits(src, [{ oldText: "line two", newText: "LINE TWO" }]);
	assert.equal(res.ok, true);
	if (!res.ok) return;
	assert.equal(res.content, "\uFEFFline one\r\nLINE TWO\r\nline three\r\n");
});

test("applyEdits rejects overlapping hash edits", () => {
	const src = "a\nb\nc\n";
	const res = applyEdits(src, [
		{ start: `1#${lineHash("a")}`, end: `2#${lineHash("b")}`, newText: "X" },
		{ start: `2#${lineHash("b")}`, end: `3#${lineHash("c")}`, newText: "Y" },
	]);
	assert.equal(res.ok, false);
	if (res.ok) return;
	assert.match(res.error, /Overlapping edits/);
});

test("normalizeEditInput handles JSON string edits, single object edits, and top-level legacy fields", () => {
	const single = normalizeEditInput({ path: "a.ts", edits: { start: "1#22", newText: "x" } });
	assert.equal(single.edits.length, 1);
	const jsonStr = normalizeEditInput({ path: "a.ts", edits: JSON.stringify([{ oldText: "a", newText: "b" }]) });
	assert.equal(jsonStr.edits.length, 1);
	const flat = normalizeEditInput({ path: "a.ts", oldText: "a", newText: "b" });
	assert.equal(flat.edits.length, 1);
});
