import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import hashline, { type PiLike } from "../index.ts";
import { lineHash } from "../hashline.ts";

function setup() {
	const tools = new Map<string, Parameters<PiLike["registerTool"]>[0]>();
	hashline({
		registerTool(t) {
			tools.set(t.name, t);
		},
	});
	return tools;
}

test("read and edit tools round-trip hash-anchored edits and pass images through", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-hashline-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "sample.ts");
	writeFileSync(file, "export const a = 1;\nexport const b = 2;\n");

	const tools = setup();
	const read = tools.get("read")!;
	const edit = tools.get("edit")!;
	assert.ok(read && edit);

	const r = await read.execute("1", { path: "sample.ts" }, undefined, undefined, { cwd: dir });
	assert.equal(r.isError, undefined);
	const text = (r.content[0] as { text: string }).text;
	const anchor2 = `2#${lineHash("export const b = 2;")}`;
	assert.ok(text.includes(`${anchor2}|export const b = 2;`));

	const e = await edit.execute("2", { path: "sample.ts", edits: [{ start: anchor2, newText: "export const b = 20;" }] }, undefined, undefined, { cwd: dir });
	assert.equal(e.isError, undefined);
	assert.equal(readFileSync(file, "utf8"), "export const a = 1;\nexport const b = 20;\n");

	// Stale anchor fails with zero writes
	const bad = await edit.execute("3", { path: "sample.ts", edits: [{ start: anchor2, newText: "nope" }] }, undefined, undefined, { cwd: dir });
	assert.equal(bad.isError, true);
	assert.equal(readFileSync(file, "utf8"), "export const a = 1;\nexport const b = 20;\n");

	// Image file returns an image block
	const png = join(dir, "dot.png");
	writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
	const img = await read.execute("4", { path: "dot.png" }, undefined, undefined, { cwd: dir });
	assert.equal(img.content.length, 2);
	assert.equal(img.content[1].type, "image");
});
