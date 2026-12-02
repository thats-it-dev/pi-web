import { expect, test } from "vitest";
import { ICONS } from "./icons.ts";

// ICONS[name] is the wrapper html template; its first value is the inner svg template carrying the path markup.
const PATHS: Record<string, string> = {
	"code": "m16 18 6-6-6-6",
	"message-circle": "M2.992 16.342",
	"square-pen": "M18.375 2.625",
	"settings": "M9.671 4.136",
	"trash-2": "M10 11v6",
};

test.each(Object.entries(PATHS))("ICONS has %s with its path data", (name, path) => {
	expect(Object.keys(ICONS)).toContain(name);
	const icon = ICONS[name as keyof typeof ICONS];
	expect(icon.strings.join("")).toContain('viewBox="0 0 24 24"');
	const inner = icon.values[0] as { strings: readonly string[] };
	expect(inner.strings.join("")).toContain(path);
});

test("every icon in ICONS has one outer <svg> and no nested <svg> tag", () => {
	expect(Object.keys(ICONS).length).toBeGreaterThanOrEqual(60);
	for (const [name, icon] of Object.entries(ICONS)) {
		const outer = icon.strings.join("");
		expect(outer, `${name} outer`).toContain('viewBox="0 0 24 24"');
		const inner = (icon.values[0] as { strings: readonly string[] }).strings.join("");
		expect(inner, `${name} must not nest <svg>`).not.toMatch(/<svg\b/i);
		expect(inner, `${name} must have SVG primitives`).toMatch(/<(?:path|circle|rect|line|polyline|polygon|ellipse)\b/);
	}
});
