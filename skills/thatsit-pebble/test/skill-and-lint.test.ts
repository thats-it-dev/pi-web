import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { formatPebbleFindings, lintPebbleFiles } from "../lint/index.ts";

const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_MD = readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8");

describe("thatsit-pebble SKILL.md", () => {
	it("has valid frontmatter and stays within the small-model line budget (<= 145 lines)", () => {
		assert.match(SKILL_MD, /^---\nname:\s*thatsit-pebble\ndescription:\s*.+\n---/s);
		const lines = SKILL_MD.split("\n").length;
		assert.ok(lines <= 145, `SKILL.md has ${lines} lines (budget <= 145)`);
	});

	it("covers machine sizes, manifest, lazy loading, 10-color sdk, Timer, Style cache, PKJS queue, and 42,100 B ceiling", () => {
		assert.match(SKILL_MD, /45056/);
		assert.match(SKILL_MD, /21504/);
		assert.match(SKILL_MD, /42,100/);
		assert.match(SKILL_MD, /importNow/);
		assert.match(SKILL_MD, /Timer\.repeat/);
		assert.match(SKILL_MD, /Timer\.clear/);
		assert.match(SKILL_MD, /onUndisplaying/);
		assert.match(SKILL_MD, /textLayerStyle/);
		assert.match(SKILL_MD, /bitmapSkin/);
		assert.match(SKILL_MD, /@rebble\/clay/);
		assert.match(SKILL_MD, /show_image/);
	});
});

describe("pebble-lint", () => {
	it("flags undersized mdbl.c machine settings and passes valid 5120/45056/21504", () => {
		const bad = lintPebbleFiles([
			{
				path: "src/c/mdbl.c",
				content: `
					moddable_createMachine(&(ModdableCreationRecord){
						.stack = 2048,
						.slot = 32768,
						.chunk = 16384,
					});
				`,
			},
		]);
		assert.equal(bad.filter((f) => f.rule === "mdbl-heap-too-small").length, 3);

		const good = lintPebbleFiles([
			{
				path: "src/c/mdbl.c",
				content: `
					moddable_createMachine(&(ModdableCreationRecord){
						.stack = 5120,
						.slot = 45056,
						.chunk = 21504,
					});
				`,
			},
		]);
		assert.equal(good.length, 0);
	});

	it("flags manifest including pebble-ui/manifest.json, bad relative paths, missing creation, and missing deps", () => {
		const bad = lintPebbleFiles([
			{
				path: "src/embeddedjs/manifest.json",
				content: JSON.stringify({
					include: ["$(MODDABLE)/examples/manifest_mod.json", "../../pebble-ui/manifest.json"],
					modules: {
						"pebble-ui/Menu": "./pebble-ui/modules/Menu",
						"pebble-ui/dialogs": "../../pebble-ui/dialogs",
					},
				}),
			},
		]);
		const rules = new Set(bad.map((f) => f.rule));
		assert.ok(rules.has("manifest-includes-all-pebble-ui"));
		assert.ok(rules.has("manifest-missing-creation"));
		assert.equal(bad.filter((f) => f.rule === "manifest-bad-relative-path").length, 2);

		const missingDeps = lintPebbleFiles([
			{
				path: "src/embeddedjs/manifest.json",
				content: JSON.stringify({
					include: ["$(MODDABLE)/examples/manifest_mod.json"],
					config: { creation: { stack: 5120, slot: 45056, chunk: 21504 } },
					modules: {
						"pebble-ui/sdk": "../../pebble-ui/modules/sdk",
						"pebble-ui/View": "../../pebble-ui/modules/View",
						"pebble-ui/WindowStack": "../../pebble-ui/modules/WindowStack",
						"pebble-ui/PinWindow": "../../pebble-ui/modules/PinWindow",
					},
				}),
			},
			{
				path: "src/embeddedjs/windows/home.js",
				content: `import Menu from "pebble-ui/Menu"; export default class H extends Menu {}`,
			},
		]);
		const msgs = missingDeps.map((f) => f.message).join("\n");
		assert.match(msgs, /pebble-ui\/SelectionLayer/);
		assert.match(msgs, /pebble-ui\/StatusBar/);
		assert.match(msgs, /pebble-ui\/Menu/);
	});

	it("flags undefined GColor names from pebble-ui/sdk and allows pebble-ui/colors or hex", () => {
		const bad = lintPebbleFiles([
			{
				path: "src/embeddedjs/windows/home.js",
				content: `
					import { GColor } from "pebble-ui/sdk";
					const a = GColor.Blue;
					const b = GColor.Orange;
					const ok = GColor.JaegerGreen;
				`,
			},
		]);
		assert.equal(bad.filter((f) => f.rule === "sdk-undefined-gcolor").length, 2);

		const goodWithColors = lintPebbleFiles([
			{
				path: "src/embeddedjs/windows/home.js",
				content: `
					import { GColor } from "pebble-ui/colors";
					const a = GColor.Blue;
					const b = GColor.IslamicGreen;
				`,
			},
		]);
		assert.equal(goodWithColors.length, 0);
	});

	it("flags <moddable.h>, importing Piu globals from pebble-ui/sdk, invalid Port API, and windows/ prefix mismatch", () => {
		const bad = lintPebbleFiles([
			{
				path: "src/c/mdbl.c",
				content: `#include <pebble.h>\n#include <moddable.h>\nint main(void) { return 0; }`,
			},
			{
				path: "src/embeddedjs/manifest.json",
				content: JSON.stringify({
					include: ["$(MODDABLE)/examples/manifest_mod.json"],
					config: { creation: { stack: 5120, slot: 45056, chunk: 21504 } },
					modules: {
						"pebble-ui/sdk": "../../pebble-ui/modules/sdk",
						"pebble-ui/View": "../../pebble-ui/modules/View",
						"pebble-ui/WindowStack": "../../pebble-ui/modules/WindowStack",
						"*": ["./main", "./windows/*"],
					},
				}),
			},
			{
				path: "src/embeddedjs/main.js",
				content: `import WindowStack from "pebble-ui/WindowStack"; export default new App({ View: "windows/home" });`,
			},
			{
				path: "src/embeddedjs/windows/home.js",
				content: `
					import { GColor, Port } from "pebble-ui/sdk";
					class BadPort extends Port { onDraw(port) { port.drawRect(0, 0, 10, 10, GColor.Black); } }
					class BadHome extends StatsScreen { onPressSelect() { return true; } }
				`,
			},
		]);
		const rules = new Set(bad.map((f) => f.rule));
		assert.ok(rules.has("mdbl-bad-header"));
		assert.ok(rules.has("piu-global-imported"));
		assert.ok(rules.has("port-invalid-api"));
		assert.ok(rules.has("button-handler-on-view"));
		assert.ok(rules.has("manifest-windows-prefix-mismatch"));
	});

	it("flags pushing named-only modules, importNow inside templates, and $.Item without new", () => {
		const bad = lintPebbleFiles([
			{
				path: "src/embeddedjs/windows/home.js",
				content: `
					import WindowStack from "pebble-ui/WindowStack";
					WindowStack.current.push("pebble-ui/dialogs", { text: "hi" });
					WindowStack.current.push("pebble-ui/lists", { items: ["A"] });
					const Screen = Container.template($ => {
						const { StatusBar } = importNow("pebble-ui/StatusBar");
						return { contents: [$.Item({ item: "a" })] };
					});
				`,
			},
		]);
		assert.equal(bad.filter((f) => f.rule === "push-named-only-module").length, 2);
		assert.equal(bad.filter((f) => f.rule === "importnow-in-template").length, 1);
		assert.equal(bad.filter((f) => f.rule === "template-method-call").length, 1);
	});

	it("flags browser setInterval/setTimeout, uncleared Timer.repeat, Style alloc in tick, and module-scope bitmapSkin", () => {
		const bad = lintPebbleFiles([
			{
				path: "src/embeddedjs/windows/timer.js",
				content: `
					import { bitmapSkin, textLayerStyle, FONT_KEY, GColor } from "pebble-ui/sdk";
					import Timer from "timer";
					const ICON = bitmapSkin(1);
					class B {
						onDisplaying(c) {
							setInterval(() => {}, 1000);
							this.t = Timer.repeat(() => {
								c.first.style = textLayerStyle(FONT_KEY.GOTHIC_18_BOLD, GColor.White);
							}, 1000);
						}
					}
				`,
			},
		]);
		const rules = new Set(bad.map((f) => f.rule));
		assert.ok(rules.has("module-scope-bitmap-skin"));
		assert.ok(rules.has("browser-timer-on-watch"));
		assert.ok(rules.has("timer-not-cleared"));
		assert.ok(rules.has("style-alloc-in-update"));
	});

	it("flags legacy pebble-clay, legacy platforms, and unserialized PKJS sendAppMessage loops", () => {
		const bad = lintPebbleFiles([
			{
				path: "package.json",
				content: JSON.stringify({
					pebble: { projectType: "moddable", targetPlatforms: ["basalt", "emery"] },
					dependencies: { "pebble-clay": "1.0.4" },
				}),
			},
			{
				path: "src/pkjs/index.js",
				content: `
					var Clay = require("pebble-clay");
					function sendAll(rows) {
						for (var i = 0; i < rows.length; i++) {
							Pebble.sendAppMessage({ TEXT: rows[i] });
						}
					}
				`,
			},
		]);
		const rules = new Set(bad.map((f) => f.rule));
		assert.ok(rules.has("legacy-pebble-clay"));
		assert.ok(rules.has("unsupported-target-platform"));
		assert.ok(rules.has("pkjs-unserialized-send-loop"));
		assert.match(formatPebbleFindings(bad), /legacy-pebble-clay/);
	});

	it("passes clean canonical Pebble Alloy project with zero findings", () => {
		const clean = lintPebbleFiles([
			{
				path: "package.json",
				content: JSON.stringify({
					pebble: { projectType: "moddable", targetPlatforms: ["emery"], watchapp: { watchface: false } },
					dependencies: { "@rebble/clay": "1.1.0" },
				}),
			},
			{
				path: "src/c/mdbl.c",
				content: `moddable_createMachine(&(ModdableCreationRecord){ .stack = 5120, .slot = 45056, .chunk = 21504 });`,
			},
			{
				path: "src/embeddedjs/manifest.json",
				content: JSON.stringify({
					include: ["$(MODDABLE)/examples/manifest_mod.json"],
					config: { creation: { stack: 5120, slot: 45056, chunk: 21504 } },
					modules: {
						"pebble-ui/sdk": "../../pebble-ui/modules/sdk",
						"pebble-ui/View": "../../pebble-ui/modules/View",
						"pebble-ui/WindowStack": "../../pebble-ui/modules/WindowStack",
						"pebble-ui/StatusBar": "../../pebble-ui/modules/StatusBar",
						"pebble-ui/ActionMenu": "../../pebble-ui/modules/ActionMenu",
						"windows/*": "./windows/*",
						"*": ["./main"],
					},
				}),
			},
			{
				path: "src/embeddedjs/windows/timer.js",
				content: `
					import { GColor, FONT_KEY, textLayerStyle, solidSkin, bitmapSkin } from "pebble-ui/sdk";
					import { StatusBar } from "pebble-ui/StatusBar";
					import Timer from "timer";
					import View from "pebble-ui/View";
					import WindowStack from "pebble-ui/WindowStack";
					const styles = {};
					const st = (f, c) => (styles[f + c] ??= textLayerStyle(f, c, "center"));
					class B extends View.Behavior {
						onDisplaying(c) { this.t = Timer.repeat(() => { c.content(1).string = "1"; }, 1000); }
						onUndisplaying(c) { Timer.clear(this.t); super.onUndisplaying(c); }
						onPressSelect() {
							WindowStack.current.push("pebble-ui/ActionMenu", { items: ["Reset"], background: GColor.JaegerGreen, onSelect() {} });
							return true;
						}
					}
					const T = Container.template($ => ({
						skin: solidSkin(GColor.Black), Behavior: $.constructor.Behavior,
						contents: [StatusBar({ color: GColor.White }), Content($, { skin: bitmapSkin(1) })],
					}));
					export default class TimerView extends View { static get Behavior() { return B; } get Template() { return T; } }
				`,
			},
		]);
		assert.deepEqual(clean, []);
	});
});
