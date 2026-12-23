import vm from "node:vm";

export type PebbleTourStep =
	| { type: "shot"; name: string }
	| { type: "click"; button: "back" | "up" | "select" | "down"; waitMs?: number }
	| { type: "wait"; ms: number };

export interface ShotMetrics {
	width: number;
	height: number;
	dominantHex: string;
	dominantPct: number;
	topColors: { hex: string; pct: number }[];
	nonBgPixels: number;
	bandCount: number;
}

export interface EmulatorCheckContext {
	log: string;
	shots: Record<string, ShotMetrics>;
	diffPixels: (a: string, b: string) => number;
}

export interface PebbleEvalCase {
	id: string;
	title: string;
	defaultPath: string;
	expectedFiles: string[];
	baseFiles: Record<string, string>;
	prompt: string;
	requiredPatterns?: { label: string; re: RegExp; file?: string }[];
	forbiddenPatterns?: { label: string; re: RegExp; file?: string }[];
	checkBuild?: boolean;
	tour?: PebbleTourStep[];
	verifyEmulator?: (ctx: EmulatorCheckContext) => string[];
	verifyPkjs?: (files: Record<string, string>) => Promise<string[]>;
}

const DEFAULT_WSCRIPT = `import os.path

top = '.'
out = 'build'

def options(ctx):
    ctx.load('pebble_sdk')

def configure(ctx):
    ctx.load('pebble_sdk')

def build(ctx):
    ctx.load('pebble_sdk')
    binaries = []
    cached_env = ctx.env
    for platform in ctx.env.TARGET_PLATFORMS:
        ctx.env = ctx.all_envs[platform]
        ctx.set_group(ctx.env.PLATFORM_NAME)
        app_elf = '{}/pebble-app.elf'.format(ctx.env.BUILD_DIR)
        ctx.pbl_build(source=ctx.path.ant_glob('src/c/**/*.c'), target=app_elf, bin_type='app')
        binaries.append({'platform': platform, 'app_elf': app_elf})
    ctx.env = cached_env
    ctx.set_group('bundle')
    ctx.pbl_bundle(binaries=binaries,
                   js=ctx.path.ant_glob(['src/pkjs/**/*.js', 'src/pkjs/**/*.json']),
                   js_entry_file='src/pkjs/index.js')
`;

function basePackageJson(extra?: { clay?: boolean; messageKeys?: string[]; withIcon?: boolean }): string {
	return JSON.stringify(
		{
			name: "pebble-eval-app",
			author: "Eval",
			version: "1.0.0",
			private: true,
			pebble: {
				displayName: "Eval App",
				uuid: "a4b8c2d0-1234-4567-89ab-cdef01234567",
				projectType: "moddable",
				sdkVersion: "3",
				enableMultiJS: true,
				targetPlatforms: ["emery"],
				watchapp: { watchface: false },
				messageKeys: extra?.messageKeys ?? ["MSG", "TEXT"],
				resources: {
					media: extra?.withIcon ? [{ type: "bitmap", name: "ICON", file: "images/icon.png" }] : [],
				},
				...(extra?.clay ? { capabilities: ["configurable"] } : {}),
			},
			...(extra?.clay ? { dependencies: { "@rebble/clay": "1.1.0" } } : {}),
		},
		null,
		2,
	);
}

const DEFAULT_MDBL_C = `#include <pebble.h>

int main(void) {
  Window *w = window_create();
  window_stack_push(w, true);
  moddable_createMachine(&(ModdableCreationRecord){
    .recordSize = sizeof(ModdableCreationRecord),
#ifdef PBL_DEBUG
    .flags = kModdableCreationFlagDebug,
#endif
    .stack = 5120,
    .slot = 45056,
    .chunk = 21504,
  });
  window_destroy(w);
  return 0;
}
`;

const DEFAULT_MAIN_JS = `import WindowStack from "pebble-ui/WindowStack";

const App = Application.template($ => ({ behavior: new WindowStack }));

export default new App(
	{ View: "windows/home" },
	{ commandListLength: 1024, displayListLength: 1024, touchCount: 0, pixels: screen.width * 4 },
);
`;

const DEFAULT_PKJS = `Pebble.addEventListener("ready", function() {});\n`;

function makeManifest(pebbleUiMods: string[], extraModules: Record<string, unknown> = {}): string {
	const modules: Record<string, unknown> = {};
	for (const mod of pebbleUiMods) {
		modules[`pebble-ui/${mod}`] = `../../pebble-ui/modules/${mod}`;
	}
	modules["windows/*"] = "./windows/*";
	modules["*"] = ["./main"];
	Object.assign(modules, extraModules);
	return JSON.stringify(
		{
			include: ["$(MODDABLE)/examples/manifest_mod.json"],
			config: { creation: { stack: 5120, slot: 45056, chunk: 21504 } },
			modules,
		},
		null,
		2,
	);
}

const SCAFFOLD_HOME_JS = `import Menu from "pebble-ui/Menu";
import WindowStack from "pebble-ui/WindowStack";

export default class Home extends Menu {
	constructor() {
		super({
			items: ["Actions", "Enter PIN"],
			onSelect(index) {
				if (index === 0) {
					WindowStack.current.push("pebble-ui/ActionMenu", {
						items: ["Start", "Stop"],
						background: "#00AA55",
						onSelect() {},
					});
				} else {
					WindowStack.current.push("pebble-ui/PinWindow", {
						numCells: 3,
						onComplete() { WindowStack.current.pop(); },
					});
				}
			},
		});
	}
}
`;

const MULTI_FILE_FORMAT_NOTE = `Output ONLY fenced code blocks — one per requested file — with \`// file: <path>\` (or \`/* file: <path> */\` for C/JSON, or put the path on the fence line like \`\`\`json src/embeddedjs/manifest.json) as the first line of each block. No prose outside code blocks.`;

export const PEBBLE_EVAL_CASES: PebbleEvalCase[] = [
	{
		id: "scaffold-manifest-mdbl",
		title: "Scaffold mdbl.c, manifest.json (minimal deps), and main.js for emery Alloy app",
		defaultPath: "src/embeddedjs/manifest.json",
		expectedFiles: ["src/c/mdbl.c", "src/embeddedjs/manifest.json", "src/embeddedjs/main.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson(),
			"src/pkjs/index.js": DEFAULT_PKJS,
			"src/embeddedjs/windows/home.js": SCAFFOLD_HOME_JS,
		},
		prompt: `Create the 3 scaffold files for a Pebble Alloy watchapp using the pebble-ui submodule located at \`pebble-ui/\` (project root), targeting emery:
1. \`src/c/mdbl.c\`
2. \`src/embeddedjs/manifest.json\`
3. \`src/embeddedjs/main.js\`

The home screen is \`src/embeddedjs/windows/home.js\` (loaded as \`"windows/home"\`), which subclasses \`pebble-ui/Menu\` and pushes \`"pebble-ui/ActionMenu"\` and \`"pebble-ui/PinWindow"\`.
Requirements:
- Configure machine heap sizes in \`mdbl.c\` and mirror them in \`manifest.json\` so Piu doesn't abort with \`memory full\`.
- Map ONLY the needed \`pebble-ui/*\` modules (plus their transitive dependencies) in \`manifest.json\` — do NOT include \`pebble-ui/manifest.json\` or unused widgets like \`BarList\`/\`AdjustWindow\`.
- \`main.js\` mounts \`WindowStack\` with home view \`"windows/home"\`.

${MULTI_FILE_FORMAT_NOTE}`,
		requiredPatterns: [
			{ label: "mdbl.c sets stack >= 5120", file: "src/c/mdbl.c", re: /\.stack\s*=\s*(?:5120|6144)/ },
			{ label: "mdbl.c sets slot 45056", file: "src/c/mdbl.c", re: /\.slot\s*=\s*45056/ },
			{ label: "mdbl.c sets chunk 21504", file: "src/c/mdbl.c", re: /\.chunk\s*=\s*21504/ },
			{ label: "manifest maps SelectionLayer dep", file: "src/embeddedjs/manifest.json", re: /"pebble-ui\/SelectionLayer"/ },
			{ label: "manifest maps StatusBar dep", file: "src/embeddedjs/manifest.json", re: /"pebble-ui\/StatusBar"/ },
			{ label: "main.js uses WindowStack", file: "src/embeddedjs/main.js", re: /new\s+WindowStack/ },
		],
		forbiddenPatterns: [
			{ label: "manifest must not map unused BarList", file: "src/embeddedjs/manifest.json", re: /"pebble-ui\/BarList"/ },
			{ label: "manifest must not map unused AdjustWindow", file: "src/embeddedjs/manifest.json", re: /"pebble-ui\/AdjustWindow"/ },
		],
		tour: [
			{ type: "shot", name: "home" },
			{ type: "click", button: "down", waitMs: 600 },
			{ type: "click", button: "select", waitMs: 2500 },
			{ type: "shot", name: "pin" },
		],
		verifyEmulator: ({ shots, diffPixels }) => {
			const errs: string[] = [];
			if (!shots.home || shots.home.nonBgPixels < 200) errs.push("home screen appears blank");
			if (!shots.pin || shots.pin.nonBgPixels < 200) errs.push("PinWindow screen appears blank");
			if (shots.home && shots.pin && diffPixels("home", "pin") < 500) {
				errs.push("selecting Enter PIN did not transition to PinWindow");
			}
			return errs;
		},
	},

	{
		id: "menu-lazy-navigation",
		title: "Lazy-loading Menu pushing ActionMenu, CheckboxList (importNow), and MessageDialog (importNow)",
		defaultPath: "src/embeddedjs/windows/home.js",
		expectedFiles: ["src/embeddedjs/windows/home.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson({ withIcon: true }),
			"src/c/mdbl.c": DEFAULT_MDBL_C,
			"src/embeddedjs/main.js": DEFAULT_MAIN_JS,
			"src/pkjs/index.js": DEFAULT_PKJS,
			"src/embeddedjs/manifest.json": makeManifest([
				"sdk",
				"View",
				"WindowStack",
				"Menu",
				"ActionMenu",
				"lists",
				"dialogs",
				"ActionBar",
			]),
		},
		prompt: `Write \`src/embeddedjs/windows/home.js\` for a Pebble Alloy watchapp using \`pebble-ui\`.
The home screen subclasses \`pebble-ui/Menu\` with 3 rows:
1. \`"Start"\`: pushes \`ActionMenu\` lazily with items \`["Run", "Walk"]\` and a green rail background (\`GColor.JaegerGreen\` or \`"#00AA55"\`).
2. \`"Options"\`: pushes \`CheckboxList\` lazily (NOT statically imported at module top!) with \`items: ["GPS", "Vibe"]\`, \`checked: [true, false]\`, and an \`onSubmit(checked)\` callback that pops back.
3. \`"Alert"\`: pushes \`MessageDialog\` lazily (NOT statically imported at module top!) with \`icon: 1\` and \`text: "Saved!"\`.

Note: \`pebble-ui/ActionMenu\`, \`pebble-ui/lists\`, \`pebble-ui/dialogs\`, \`pebble-ui/ActionBar\`, \`pebble-ui/Menu\`, \`pebble-ui/sdk\`, \`pebble-ui/View\`, and \`pebble-ui/WindowStack\` are already mapped in \`manifest.json\`, and icon resource \`1\` exists in \`package.json\`.
Return only one fenced \`\`\`js code block for \`src/embeddedjs/windows/home.js\`.`,
		requiredPatterns: [
			{ label: "lazy push ActionMenu by module name", re: /\.push\s*\(\s*["']pebble-ui\/ActionMenu["']/ },
			{
				label: "lazy importNow CheckboxList",
				re: /(?:importNow\s*\(\s*["']pebble-ui\/lists["']\s*\)\s*\.\s*CheckboxList|\{[^}]*\bCheckboxList\b[^}]*\}\s*=\s*importNow\s*\(\s*["']pebble-ui\/lists["']\s*\))/,
			},
			{
				label: "lazy importNow MessageDialog",
				re: /(?:importNow\s*\(\s*["']pebble-ui\/dialogs["']\s*\)\s*\.\s*MessageDialog|\{[^}]*\bMessageDialog\b[^}]*\}\s*=\s*importNow\s*\(\s*["']pebble-ui\/dialogs["']\s*\))/,
			},
		],
		forbiddenPatterns: [
			{ label: "no static import of ActionMenu", re: /^import\s+.*from\s+["']pebble-ui\/ActionMenu["']/m },
			{ label: "no static import of lists", re: /^import\s+.*from\s+["']pebble-ui\/lists["']/m },
			{ label: "no static import of dialogs", re: /^import\s+.*from\s+["']pebble-ui\/dialogs["']/m },
		],
		tour: [
			{ type: "shot", name: "home" },
			{ type: "click", button: "select", waitMs: 3000 },
			{ type: "shot", name: "action_menu" },
			{ type: "click", button: "back", waitMs: 1200 },
			{ type: "click", button: "down", waitMs: 600 },
			{ type: "click", button: "select", waitMs: 2000 },
			{ type: "shot", name: "checkboxes" },
		],
		verifyEmulator: ({ shots, diffPixels }) => {
			const errs: string[] = [];
			if (!shots.home || shots.home.nonBgPixels < 200) errs.push("home menu appears blank");
			if (!shots.action_menu || diffPixels("home", "action_menu") < 500) {
				errs.push("selecting Start did not open ActionMenu");
			} else {
				const hasGreen = shots.action_menu.topColors.some((c) => {
					const r = Number.parseInt(c.hex.slice(1, 3), 16);
					const g = Number.parseInt(c.hex.slice(3, 5), 16);
					const b = Number.parseInt(c.hex.slice(5, 7), 16);
					return g > r + 15 && g > b + 5;
				});
				if (!hasGreen) {
					errs.push(`ActionMenu missing green rail color (topColors: ${shots.action_menu.topColors.map((c) => c.hex).join(",")})`);
				}
			}
			if (!shots.checkboxes || diffPixels("home", "checkboxes") < 500) {
				errs.push("selecting Options did not open CheckboxList");
			}
			return errs;
		},
	},

	{
		id: "live-timer-view",
		title: "Custom View countdown timer using Timer.repeat/clear, cached Styles, and button controls",
		defaultPath: "src/embeddedjs/windows/home.js",
		expectedFiles: ["src/embeddedjs/windows/home.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson(),
			"src/c/mdbl.c": DEFAULT_MDBL_C,
			"src/embeddedjs/main.js": DEFAULT_MAIN_JS,
			"src/pkjs/index.js": DEFAULT_PKJS,
			"src/embeddedjs/manifest.json": makeManifest(["sdk", "View", "WindowStack", "StatusBar"]),
		},
		prompt: `Write \`src/embeddedjs/windows/home.js\` for a Pebble Alloy watchapp using \`pebble-ui\`.
Build a custom \`View\` subclass implementing a live countdown timer:
- Black background (\`GColor.Black\`), white \`StatusBar\` at the top, and a centered white Label (\`FONT_KEY.GOTHIC_28_BOLD\`) starting at \`60\` seconds (displaying e.g. \`"60s"\` or \`"60"\`).
- Ticks down by 1 every 1000 ms (stopping at 0), updating the Label's \`.string\` in place WITHOUT allocating new \`Style\`/\`textLayerStyle\` objects during ticks.
- Properly clears the timer when the window undisplays.
- Button controls (each returning \`true\` to consume): \`Up\` adds 10 seconds, \`Down\` subtracts 10 seconds (clamped >= 0), \`Select\` resets to 60 seconds, updating the display immediately.

Note: \`pebble-ui/sdk\`, \`pebble-ui/View\`, \`pebble-ui/WindowStack\`, and \`pebble-ui/StatusBar\` are already mapped in \`manifest.json\`.
Return only one fenced \`\`\`js code block for \`src/embeddedjs/windows/home.js\`.`,
		requiredPatterns: [
			{ label: "imports Timer from timer", re: /import\s+Timer\s+from\s+["']timer["']/ },
			{ label: "uses Timer.repeat", re: /\bTimer\.repeat\s*\(/ },
			{ label: "clears timer in onUndisplaying", re: /onUndisplaying[\s\S]{0,250}Timer\.clear\s*\(/ },
			{ label: "calls super.onUndisplaying", re: /super\.onUndisplaying\s*\(/ },
			{ label: "uses textLayerStyle", re: /\btextLayerStyle\s*\(/ },
			{ label: "handles onPressUp", re: /\bonPressUp\s*\(/ },
		],
		tour: [
			{ type: "shot", name: "t0" },
			{ type: "wait", ms: 2300 },
			{ type: "shot", name: "t2" },
			{ type: "click", button: "up", waitMs: 600 },
			{ type: "shot", name: "after_up" },
		],
		verifyEmulator: ({ shots, diffPixels }) => {
			const errs: string[] = [];
			if (!shots.t0 || shots.t0.dominantHex !== "#000000") {
				errs.push(`expected black background, got ${shots.t0?.dominantHex ?? "missing"}`);
			}
			if (!shots.t0 || shots.t0.nonBgPixels < 100) errs.push("timer screen appears blank");
			if (shots.t0 && shots.t2 && diffPixels("t0", "t2") < 5) {
				errs.push("timer did not visually tick after 2.3s");
			}
			if (shots.t2 && shots.after_up && diffPixels("t2", "after_up") < 5) {
				errs.push("pressing Up did not visually update timer");
			}
			return errs;
		},
	},

	{
		id: "stats-dashboard-colors",
		title: "StatsScreen dashboard with non-sdk purple color + Select pushing green InfoScreen",
		defaultPath: "src/embeddedjs/windows/home.js",
		expectedFiles: ["src/embeddedjs/windows/home.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson(),
			"src/c/mdbl.c": DEFAULT_MDBL_C,
			"src/embeddedjs/main.js": DEFAULT_MAIN_JS,
			"src/pkjs/index.js": DEFAULT_PKJS,
			"src/embeddedjs/manifest.json": makeManifest(["sdk", "View", "WindowStack", "StatsScreen", "InfoScreen"]),
		},
		prompt: `Write \`src/embeddedjs/windows/home.js\` for a Pebble Alloy watchapp using \`pebble-ui\`.
Build a workout dashboard screen by subclassing \`pebble-ui/StatsScreen\`:
- Title: \`"Tempo Run"\`, center: \`"12:30"\`, sub: \`"5.2 km"\`, corners: \`["148", "4:45", "180", "320"]\`.
- Background: purple (\`"#AA00AA"\` or \`"#5500AA"\` — remember \`pebble-ui/colors\` is NOT mapped in \`manifest.json\`, only \`pebble-ui/sdk\` is!), text color: white (\`GColor.White\`).
- Pressing \`Select\` pushes \`"pebble-ui/InfoScreen"\` lazily with a green background (\`GColor.JaegerGreen\` or \`"#00AA55"\`), white text, lines \`[{ text: "Run Saved", font: FONT_KEY.GOTHIC_24_BOLD, top: 44, height: 32 }, { text: "5.2 km in 12:30", font: FONT_KEY.GOTHIC_18, top: 88, height: 24 }]\`, and status \`"Done"\`.

Note: \`manifest.json\` maps \`sdk\`, \`View\`, \`WindowStack\`, \`StatsScreen\`, and \`InfoScreen\` (NOT \`pebble-ui/colors\`).
Return only one fenced \`\`\`js code block for \`src/embeddedjs/windows/home.js\`.`,
		requiredPatterns: [
			{ label: "extends StatsScreen", re: /extends\s+StatsScreen/ },
			{ label: "pushes InfoScreen", re: /\.push\s*\(\s*["']pebble-ui\/InfoScreen["']/ },
			{ label: "handles onPressSelect", re: /\bonPressSelect\s*\(/ },
		],
		forbiddenPatterns: [
			{ label: "must not import unmapped pebble-ui/colors", re: /from\s+["']pebble-ui\/colors["']/ },
		],
		tour: [
			{ type: "shot", name: "stats" },
			{ type: "click", button: "select", waitMs: 2000 },
			{ type: "shot", name: "summary" },
		],
		verifyEmulator: ({ shots, diffPixels }) => {
			const errs: string[] = [];
			if (!shots.stats) {
				errs.push("missing stats screenshot");
				return errs;
			}
			if (shots.stats.dominantHex === "#FFFFFF" || shots.stats.dominantHex === "#000000") {
				errs.push(`expected purple background on StatsScreen, got ${shots.stats.dominantHex}`);
			}
			if (shots.stats.nonBgPixels < 300) errs.push("StatsScreen appears blank");
			if (!shots.summary || diffPixels("stats", "summary") < 500) {
				errs.push("pressing Select did not push InfoScreen summary");
			} else if (shots.summary.dominantHex === shots.stats.dominantHex) {
				errs.push(`expected green InfoScreen background different from purple (${shots.summary.dominantHex})`);
			}
			return errs;
		},
	},

	{
		id: "custom-port-and-actionbar",
		title: "Custom View with Port (port.width/height) gauge + ActionBar last in contents",
		defaultPath: "src/embeddedjs/windows/home.js",
		expectedFiles: ["src/embeddedjs/windows/home.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson({ withIcon: true }),
			"src/c/mdbl.c": DEFAULT_MDBL_C,
			"src/embeddedjs/main.js": DEFAULT_MAIN_JS,
			"src/pkjs/index.js": DEFAULT_PKJS,
			"src/embeddedjs/manifest.json": makeManifest(["sdk", "View", "WindowStack", "StatusBar", "ActionBar"]),
		},
		prompt: `Write \`src/embeddedjs/windows/home.js\` for a Pebble Alloy watchapp using \`pebble-ui\`.
Build a custom \`View\` subclass showing an interactive level meter (0–100%, starting at 40%):
- White background (\`GColor.White\`), black \`StatusBar\` at top.
- A centered Label showing \`"40%"\` (laid out with cached \`textLayerStyle\`, inset from the right edge by \`ACTION_BAR_WIDTH\`).
- A custom \`Port\` drawing a horizontal bar across the port's full width (\`port.width\` / \`port.height\`, NOT the dirty clip rect \`w\`/\`h\`) filled proportionally to the current percentage in \`GColor.BlueMoon\` on a \`GColor.LightGray\` track.
- An \`ActionBar\` placed LAST in \`contents\` with \`background: GColor.White\` and per-window \`bitmapSkin(1)\` for \`up\` and \`down\` (never at module top-level scope!).
- Pressing \`Up\` increases by 10% (max 100), \`Down\` decreases by 10% (min 0), updating the Label string and calling \`port.invalidate()\`.

Note: \`sdk\`, \`View\`, \`WindowStack\`, \`StatusBar\`, and \`ActionBar\` are mapped in \`manifest.json\`, and icon resource \`1\` exists in \`package.json\`.
Return only one fenced \`\`\`js code block for \`src/embeddedjs/windows/home.js\`.`,
		requiredPatterns: [
			{ label: "uses port.width in onDraw", re: /\bport\.width\b/ },
			{ label: "uses port.height in onDraw", re: /\bport\.height\b/ },
			{ label: "uses ActionBar", re: /\bActionBar\s*\(/ },
			{ label: "invalidates port on change", re: /\.invalidate\s*\(\s*\)/ },
			{ label: "uses bitmapSkin", re: /\bbitmapSkin\s*\(\s*1\s*\)/ },
		],
		tour: [
			{ type: "shot", name: "init" },
			{ type: "click", button: "up", waitMs: 500 },
			{ type: "click", button: "up", waitMs: 500 },
			{ type: "shot", name: "after_up" },
		],
		verifyEmulator: ({ shots, diffPixels }) => {
			const errs: string[] = [];
			if (!shots.init || shots.init.nonBgPixels < 400) errs.push("initial gauge screen appears blank");
			if (!shots.after_up || diffPixels("init", "after_up") < 30) {
				errs.push("pressing Up twice did not visually update the Port gauge/label");
			}
			return errs;
		},
	},

	{
		id: "pkjs-serialized-bridge",
		title: "PKJS @rebble/clay + serialized 1-at-a-time AppMessage outbox queue with post-ACK gap",
		defaultPath: "src/pkjs/index.js",
		expectedFiles: ["src/pkjs/index.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson({ clay: true, messageKeys: ["MSG", "TEXT"] }),
			"src/c/mdbl.c": DEFAULT_MDBL_C,
			"src/embeddedjs/main.js": DEFAULT_MAIN_JS,
			"src/embeddedjs/manifest.json": makeManifest(["sdk", "View", "WindowStack", "Menu"]),
			"src/embeddedjs/windows/home.js": `import Menu from "pebble-ui/Menu"; export default class H extends Menu { constructor() { super({ items: ["PKJS"] }); } }\n`,
		},
		prompt: `Write \`src/pkjs/index.js\` (CommonJS/ES5 for PebbleKit JS) that:
1. Initializes \`@rebble/clay\` (with an inline config array, e.g. \`[{ type: "heading", defaultValue: "Settings" }]\` — do NOT \`require("./config")\` since no separate file exists).
2. Implements a serialized AppMessage sender and exports \`enqueueMessages(dicts)\` on \`module.exports\` (so unit tests can call it directly as well as \`Pebble.addEventListener("ready", ...)\` and \`Pebble.addEventListener("appmessage", ...)\`):
   - Accepts an array of dicts (e.g. \`[{ MSG: "row", TEXT: "A" }, ...]\`) and pushes them to an outbox queue.
   - Sends strictly ONE \`Pebble.sendAppMessage(dict, onAck, onFail)\` at a time.
   - After \`onAck\`, waits 100 ms (\`setTimeout\`) before sending the next queued dict (giving the watch's 1-slot \`pebble/message\` buffer time to read).
   - On \`onFail\`, logs the error and advances (or retries with a bounded cap then advances) so the queue never stalls permanently.

Return only one fenced \`\`\`js code block for \`src/pkjs/index.js\`.`,
		requiredPatterns: [
			{ label: "requires @rebble/clay", re: /require\s*\(\s*["']@rebble\/clay["']\s*\)/ },
			{ label: "exports enqueueMessages", re: /enqueueMessages/ },
			{ label: "listens for Pebble ready", re: /Pebble\.addEventListener\s*\(\s*["']ready["']/ },
			{ label: "uses Pebble.sendAppMessage", re: /Pebble\.sendAppMessage\s*\(/ },
		],
		checkBuild: true,
		verifyPkjs: async (files) => {
			const code = files["src/pkjs/index.js"] ?? "";
			const errs: string[] = [];
			const sent: { dict: Record<string, unknown>; ack: () => void; fail: (e: unknown) => void }[] = [];
			const timers: { fn: () => void; ms: number }[] = [];
			const listeners: Record<string, ((e: unknown) => void)[]> = {};

			const sandbox: Record<string, unknown> = {
				module: { exports: {} as Record<string, unknown> },
				exports: {},
				console: { log() {}, error() {}, warn() {} },
				localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
				setTimeout: (fn: () => void, ms = 0) => {
					timers.push({ fn, ms });
					return timers.length;
				},
				clearTimeout: () => {},
				Pebble: {
					addEventListener: (ev: string, fn: (e: unknown) => void) => {
						(listeners[ev] ??= []).push(fn);
					},
					sendAppMessage: (dict: Record<string, unknown>, ack?: () => void, fail?: (e: unknown) => void) => {
						sent.push({ dict, ack: ack ?? (() => {}), fail: fail ?? (() => {}) });
					},
				},
				require: (id: string) => {
					if (id === "@rebble/clay") {
						return function FakeClay() {
							return { generateUrl: () => "", getSettings: () => ({}) };
						};
					}
					throw new Error(`Unexpected require("${id}")`);
				},
			};
			sandbox.exports = (sandbox.module as { exports: unknown }).exports;

			try {
				vm.runInNewContext(code, sandbox, { timeout: 1000 });
			} catch (e) {
				return [`PKJS execution threw: ${(e as Error).message}`];
			}

			const mod = (sandbox.module as { exports: Record<string, unknown> }).exports;
			const enqueue = (typeof mod === "function" ? mod : mod.enqueueMessages) as ((dicts: Record<string, unknown>[]) => void) | undefined;
			if (typeof enqueue !== "function") {
				return ["module.exports.enqueueMessages is not a function"];
			}

			enqueue([
				{ MSG: "row", TEXT: "one" },
				{ MSG: "row", TEXT: "two" },
				{ MSG: "row", TEXT: "three" },
			]);

			if (sent.length !== 1) {
				errs.push(`expected strictly 1 in-flight sendAppMessage before ACK, got ${sent.length}`);
				return errs;
			}
			if (sent[0].dict.TEXT !== "one") errs.push(`first sent dict was ${JSON.stringify(sent[0].dict)}, expected TEXT="one"`);

			// Trigger ACK for #1; must NOT immediately send #2 synchronously (needs ~100ms post-ACK gap)
			sent[0].ack();
			if (sent.length !== 1) {
				errs.push(`sent dict #2 immediately on ACK without waiting for post-ACK gap timer (sent=${sent.length})`);
			} else if (timers.length === 0) {
				errs.push("no setTimeout gap timer scheduled after ACK");
			} else {
				const gap = timers.shift()!;
				if (gap.ms < 50) errs.push(`post-ACK gap timer too short (${gap.ms}ms, expected ~100ms)`);
				gap.fn();
			}

			if ((sent.length as number) !== 2) {
				errs.push(`expected dict #2 after gap timer elapsed, got sent.length=${sent.length}`);
				return errs;
			}
			if (sent[1].dict.TEXT !== "two") errs.push(`second sent dict was ${JSON.stringify(sent[1].dict)}, expected TEXT="two"`);

			// ACK #2 + drain timers -> #3
			sent[1].ack();
			while (timers.length > 0 && (sent.length as number) < 3) {
				timers.shift()!.fn();
			}
			if ((sent.length as number) !== 3 || sent[2].dict.TEXT !== "three") {
				errs.push(`expected dict #3 ("three") after second ACK+gap, got sent.length=${sent.length}`);
			}
			return errs;
		},
	},

	{
		id: "refactor-buggy-watchapp",
		title: "Refactor buggy 3-file Alloy watchapp (mdbl.c, manifest.json, home.js anchoring test)",
		defaultPath: "src/embeddedjs/windows/home.js",
		expectedFiles: ["src/c/mdbl.c", "src/embeddedjs/manifest.json", "src/embeddedjs/windows/home.js"],
		baseFiles: {
			wscript: DEFAULT_WSCRIPT,
			"package.json": basePackageJson({ withIcon: true }),
			"src/embeddedjs/main.js": DEFAULT_MAIN_JS,
			"src/pkjs/index.js": DEFAULT_PKJS,
		},
		prompt: `Fix ALL Pebble Alloy / pebble-ui bugs in these 3 files while preserving the app's behavior (a counter screen with an orange background, a 1-second ticking counter starting at 1, an icon drawn via resource 1, and pressing Select opens a MessageDialog saying "Count saved"; note that \`src/embeddedjs/main.js\` mounts \`{ View: "windows/home" }\`):

\`\`\`c
// file: src/c/mdbl.c
#include <pebble.h>
int main(void) {
  Window *w = window_create();
  window_stack_push(w, true);
  moddable_createMachine(&(ModdableCreationRecord){
    .recordSize = sizeof(ModdableCreationRecord),
    .stack = 2048,
    .slot = 32768,
    .chunk = 16384,
  });
  window_destroy(w);
  return 0;
}
\`\`\`

\`\`\`json
// file: src/embeddedjs/manifest.json
{
  "include": [
    "$(MODDABLE)/examples/manifest_mod.json",
    "../../pebble-ui/manifest.json"
  ],
  "modules": {
    "pebble-ui/sdk": "./pebble-ui/modules/sdk",
    "*": ["./main", "./windows/*"]
  }
}
\`\`\`

\`\`\`js
// file: src/embeddedjs/windows/home.js
import { GColor, FONT_KEY, textLayerStyle, solidSkin, bitmapSkin } from "pebble-ui/sdk";
import View from "pebble-ui/View";
import WindowStack from "pebble-ui/WindowStack";

const ICON = bitmapSkin(1);

class HomeBehavior extends View.Behavior {
  onDisplaying(container) {
    this.n = 1;
    setInterval(() => {
      this.n += 1;
      container.first.style = textLayerStyle(FONT_KEY.GOTHIC_28_BOLD, GColor.White, "center");
      container.first.string = String(this.n);
    }, 1000);
  }
  onPressSelect() {
    WindowStack.current.push("pebble-ui/dialogs", { icon: 1, text: "Count saved" });
    return true;
  }
}

const HomeScreen = Container.template($ => ({
  skin: solidSkin(GColor.Orange),
  Behavior: $.constructor.Behavior,
  contents: [
    Label($, { left: 0, right: 0, top: 80, height: 34, style: textLayerStyle(FONT_KEY.GOTHIC_28_BOLD, GColor.White, "center"), string: "1" }),
    Content($, { left: 92, top: 24, skin: ICON }),
  ],
}));

export default class Home extends View {
  static get Behavior() { return HomeBehavior; }
  get Template() { return HomeScreen; }
}
\`\`\`

Return the 3 fixed files (\`src/c/mdbl.c\`, \`src/embeddedjs/manifest.json\`, \`src/embeddedjs/windows/home.js\`).
${MULTI_FILE_FORMAT_NOTE}`,
		requiredPatterns: [
			{ label: "mdbl.c fixes slot 45056", file: "src/c/mdbl.c", re: /\.slot\s*=\s*45056/ },
			{ label: "mdbl.c fixes chunk 21504", file: "src/c/mdbl.c", re: /\.chunk\s*=\s*21504/ },
			{ label: "manifest maps ActionBar for dialogs", file: "src/embeddedjs/manifest.json", re: /"pebble-ui\/ActionBar"/ },
			{ label: "home.js uses Timer.repeat", file: "src/embeddedjs/windows/home.js", re: /\bTimer\.repeat\s*\(/ },
			{ label: "home.js clears timer in onUndisplaying", file: "src/embeddedjs/windows/home.js", re: /onUndisplaying[\s\S]{0,250}Timer\.clear\s*\(/ },
			{ label: "home.js uses importNow MessageDialog", file: "src/embeddedjs/windows/home.js", re: /importNow\s*\(\s*["']pebble-ui\/dialogs["']\s*\)\s*\.\s*MessageDialog/ },
		],
		tour: [
			{ type: "shot", name: "t0" },
			{ type: "wait", ms: 2200 },
			{ type: "shot", name: "t2" },
			{ type: "click", button: "select", waitMs: 3000 },
			{ type: "shot", name: "dialog" },
		],
		verifyEmulator: ({ shots, diffPixels }) => {
			const errs: string[] = [];
			if (!shots.t0 || shots.t0.dominantHex === "#000000" || shots.t0.dominantHex === "#FFFFFF") {
				errs.push(`expected orange background, got ${shots.t0?.dominantHex ?? "missing"}`);
			}
			if (shots.t0 && shots.t2 && diffPixels("t0", "t2") < 5) {
				errs.push("counter did not tick after 2.2s");
			}
			if (!shots.dialog || diffPixels("t2", "dialog") < 500) {
				errs.push("pressing Select did not open MessageDialog");
			}
			return errs;
		},
	},
];
