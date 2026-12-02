import { expect, test } from "vitest";
import { ICON_ENTRIES, extractSvgBody, generateIconsModule } from "./gen-icons.ts";
import { ICONS } from "../src/icons.ts";

test("extractSvgBody strips comments and outer <svg> wrapper", () => {
	const raw = `<!-- @license lucide-static -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <circle cx="12" cy="12" r="10" />
  <path d="M12 8v4" />
</svg>`;
	expect(extractSvgBody(raw, "info")).toBe('<circle cx="12" cy="12" r="10" /><path d="M12 8v4" />');
});

test("extractSvgBody rejects nested <svg> or malformed markup", () => {
	expect(() => extractSvgBody("<svg><svg><path d='M0 0'/></svg></svg>", "bad")).toThrow(/nested <svg>/i);
	expect(() => extractSvgBody("<path d='M0 0'/>", "bare")).toThrow(/outer <svg>/i);
	expect(() => extractSvgBody("<svg></svg>", "empty")).toThrow(/empty/i);
});

test("generateIconsModule produces sorted ICONS map and exports", () => {
	const out = generateIconsModule(
		[
			{ name: "z-icon", exportName: "Z_ICON", body: '<path d="M0 0" />' },
			{ name: "a-icon", exportName: "A_ICON", body: '<circle cx="12" cy="12" r="1" />' },
		],
		"1.0.0",
	);
	expect(out).toContain("export const Z_ICON = svg(svgTag`<path d=\"M0 0\" />`);");
	expect(out.indexOf('"a-icon": A_ICON')).toBeLessThan(out.indexOf('"z-icon": Z_ICON'));
});

test("ICON_ENTRIES matches ICONS keys one-to-one", () => {
	const declared = ICON_ENTRIES.map(([name]) => name).sort();
	expect(Object.keys(ICONS).sort()).toEqual(declared);
});
