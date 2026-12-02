import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const md = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
const api = JSON.parse(readFileSync(new URL("../../../kit/dist/api.json", import.meta.url), "utf8")) as {
	exports: string[];
	elements: string[];
	cssProps: string[];
	events: string[];
};
const m = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);

test("SKILL.md frontmatter names thatsit-kit and states when to use it", () => {
	assert.ok(m, "frontmatter missing");
	const fm = Object.fromEntries(m[1].split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
	assert.equal(fm.name, "thatsit-kit");
	assert.match(fm.description, /^Use when /);
	assert.match(fm.description, /kit/i);
});

test("SKILL.md stays short enough for small open-weight models", () => {
	assert.ok(m);
	const lines = m[2].replace(/\n$/, "").split("\n").length;
	assert.ok(lines <= 145, `body is ${lines} lines (max 145)`);
});

test("SKILL.md covers every custom element published in kit/dist/api.json", () => {
	assert.ok(m);
	for (const el of api.elements) {
		assert.ok(md.includes(el), `SKILL.md does not mention kit element <${el}>`);
	}
});

test("SKILL.md covers core feedback, overlay, theme, and trap rules", () => {
	assert.ok(m);
	for (const needle of [
		"toast(",
		"tk-goal-reached",
		"tk-confirm",
		"tk-tabs",
		"tk-sheet",
		"tk-header",
		"tk-shell",
		"tk-toasts",
		"watchTheme",
		"sharedStyles",
		"aside-badge",
		"aria-live",
		"16px",
	]) {
		assert.ok(md.includes(needle), `SKILL.md is missing "${needle}"`);
	}
});

test("SKILL.md never tells agents to copy pattern CSS", () => {
	assert.doesNotMatch(md, /copy.*pattern css into/i);
	assert.doesNotMatch(md, /```css\n\.form\s*\{/);
});
