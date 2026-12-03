import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PEBBLE_EVAL_CASES } from "../evals/cases.ts";
import { buildPebbleProject, extractFiles, gradePebbleCase, hasPebbleTool, scanEmulatorLog } from "../evals/grader.ts";

describe("pebble eval grader", () => {
	it("extracts multi-file blocks from // file:, fence info, and headings while stripping <think>", () => {
		const reply = `
<think>planning the scaffold</think>

\`\`\`c
// file: src/c/mdbl.c
#include <pebble.h>
int main(void) { return 0; }
\`\`\`

\`\`\`json src/embeddedjs/manifest.json
// file: src/embeddedjs/manifest.json
{"include": ["$(MODDABLE)/examples/manifest_mod.json"]}
\`\`\`

### src/embeddedjs/main.js
\`\`\`js
export default {};
\`\`\`
`;
		const files = extractFiles(reply, "fallback.js");
		assert.deepEqual(Object.keys(files).sort(), ["src/c/mdbl.c", "src/embeddedjs/main.js", "src/embeddedjs/manifest.json"]);
		assert.match(files["src/c/mdbl.c"], /#include <pebble\.h>/);
		assert.doesNotMatch(files["src/embeddedjs/manifest.json"], /\/\/ file:/);
		assert.equal(JSON.parse(files["src/embeddedjs/manifest.json"]).include[0], "$(MODDABLE)/examples/manifest_mod.json");
	});

	it("scans emulator logs for fatal memory and pebble-ui errors", () => {
		assert.equal(scanEmulatorLog("xsHost.c: launched ok\nQemuInboundPacket warning").length, 0);
		assert.ok(scanEmulatorLog("fxMapArchive failed").length >= 1);
		assert.ok(scanEmulatorLog("Error: pebble-ui: background is undefined").length >= 1);
		assert.ok(scanEmulatorLog("Chunk allocation: 532 bytes failed").length >= 1);
	});

	it("grades pkjs-serialized-bridge: rejects parallel send loop and passes serialized ACK+gap queue", async () => {
		const pkjsCase = PEBBLE_EVAL_CASES.find((c) => c.id === "pkjs-serialized-bridge")!;

		const badCode = `
			var Clay = require("@rebble/clay");
			new Clay([{ type: "heading", defaultValue: "Settings" }]);
			Pebble.addEventListener("ready", function() {});
			function enqueueMessages(dicts) {
				for (var i = 0; i < dicts.length; i++) {
					Pebble.sendAppMessage(dicts[i]);
				}
			}
			module.exports = { enqueueMessages: enqueueMessages };
		`;
		const badGrade = await gradePebbleCase(pkjsCase, { "src/pkjs/index.js": badCode }, { runBuild: false, runEmulator: false });
		assert.equal(badGrade.pass, false);
		assert.ok(badGrade.lintErrors.some((e) => e.includes("pkjs-unserialized-send-loop")));
		assert.ok(badGrade.pkjsErrors.some((e) => e.includes("strictly 1 in-flight")));

		const goodCode = `
			var Clay = require("@rebble/clay");
			new Clay([{ type: "heading", defaultValue: "Settings" }]);
			var queue = [];
			var sending = false;
			function pump() {
				if (sending || !queue.length) return;
				sending = true;
				var dict = queue.shift();
				Pebble.sendAppMessage(dict, function() {
					setTimeout(function() { sending = false; pump(); }, 100);
				}, function(e) {
					console.log("send failed", e);
					setTimeout(function() { sending = false; pump(); }, 100);
				});
			}
			function enqueueMessages(dicts) {
				for (var i = 0; i < dicts.length; i++) queue.push(dicts[i]);
				pump();
			}
			Pebble.addEventListener("ready", function() {});
			Pebble.addEventListener("appmessage", function() {});
			module.exports = { enqueueMessages: enqueueMessages };
		`;
		const goodGrade = await gradePebbleCase(pkjsCase, { "src/pkjs/index.js": goodCode }, { runBuild: false, runEmulator: false });
		assert.equal(goodGrade.pass, true, JSON.stringify(goodGrade, null, 2));
	});

	it("grades refactor-buggy-watchapp: rejects unfixed code and passes fixed 3-file solution", async () => {
		const refCase = PEBBLE_EVAL_CASES.find((c) => c.id === "refactor-buggy-watchapp")!;
		const goodFiles: Record<string, string> = {
			"src/c/mdbl.c": `#include <pebble.h>
int main(void) {
  Window *w = window_create();
  window_stack_push(w, true);
  moddable_createMachine(&(ModdableCreationRecord){
    .recordSize = sizeof(ModdableCreationRecord),
    .stack = 5120,
    .slot = 45056,
    .chunk = 21504,
  });
  window_destroy(w);
  return 0;
}
`,
			"src/embeddedjs/manifest.json": JSON.stringify({
				include: ["$(MODDABLE)/examples/manifest_mod.json"],
				config: { creation: { stack: 5120, slot: 45056, chunk: 21504 } },
				modules: {
					"pebble-ui/sdk": "../../pebble-ui/modules/sdk",
					"pebble-ui/View": "../../pebble-ui/modules/View",
					"pebble-ui/WindowStack": "../../pebble-ui/modules/WindowStack",
					"pebble-ui/ActionBar": "../../pebble-ui/modules/ActionBar",
					"pebble-ui/dialogs": "../../pebble-ui/modules/dialogs",
					"windows/*": "./windows/*",
					"*": ["./main"],
				},
			}),
			"src/embeddedjs/windows/home.js": `
import { GColor, FONT_KEY, textLayerStyle, solidSkin, bitmapSkin } from "pebble-ui/sdk";
import Timer from "timer";
import View from "pebble-ui/View";
import WindowStack from "pebble-ui/WindowStack";

const titleStyle = textLayerStyle(FONT_KEY.GOTHIC_28_BOLD, GColor.White, "center");

class HomeBehavior extends View.Behavior {
	onDisplaying(container) {
		this.n = 1;
		this.timer = Timer.repeat(() => {
			this.n += 1;
			container.first.string = String(this.n);
		}, 1000);
	}
	onUndisplaying(container) {
		if (this.timer !== undefined) Timer.clear(this.timer);
		this.timer = undefined;
		super.onUndisplaying(container);
	}
	onPressSelect() {
		WindowStack.current.push(importNow("pebble-ui/dialogs").MessageDialog, { icon: 1, text: "Count saved" });
		return true;
	}
}

const HomeScreen = Container.template($ => ({
	skin: solidSkin("#FF5500"),
	Behavior: $.constructor.Behavior,
	contents: [
		Label($, { left: 0, right: 0, top: 80, height: 34, style: titleStyle, string: "1" }),
		Content($, { left: 92, top: 24, skin: bitmapSkin(1) }),
	],
}));

export default class Home extends View {
	static get Behavior() { return HomeBehavior; }
	get Template() { return HomeScreen; }
}
`,
		};

		const grade = await gradePebbleCase(refCase, goodFiles, { runBuild: false, runEmulator: false });
		assert.equal(grade.pass, true, JSON.stringify(grade, null, 2));

		// If pebble SDK is installed on this machine, also verify real `pebble build` compiles cleanly under ceiling!
		if (hasPebbleTool()) {
			const build = buildPebbleProject({ ...refCase.baseFiles, ...goodFiles });
			try {
				assert.equal(build.ok, true, build.errors.join("\n"));
				assert.ok(build.xsaBytes !== null && build.xsaBytes > 0 && build.xsaBytes <= 42100, `unexpected xsaBytes: ${build.xsaBytes}`);
			} finally {
				build.cleanup();
			}
		}
	});
});
