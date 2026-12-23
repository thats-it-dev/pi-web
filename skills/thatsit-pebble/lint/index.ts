export type PebbleLintSeverity = "error" | "warn";

export type PebbleLintRule =
	| "mdbl-heap-too-small"
	| "mdbl-bad-header"
	| "manifest-includes-all-pebble-ui"
	| "manifest-bad-relative-path"
	| "manifest-missing-creation"
	| "manifest-missing-module"
	| "manifest-windows-prefix-mismatch"
	| "sdk-undefined-gcolor"
	| "piu-global-imported"
	| "port-invalid-api"
	| "button-handler-on-view"
	| "push-named-only-module"
	| "importnow-in-template"
	| "browser-timer-on-watch"
	| "timer-not-cleared"
	| "style-alloc-in-update"
	| "module-scope-bitmap-skin"
	| "template-method-call"
	| "legacy-pebble-clay"
	| "unsupported-target-platform"
	| "pkjs-unserialized-send-loop"
	| "action-menu-missing-background";

export interface PebbleLintFinding {
	file: string;
	line: number;
	rule: PebbleLintRule;
	severity: PebbleLintSeverity;
	message: string;
	fix: string;
}

export interface PebbleLintFile {
	path: string;
	content: string;
}

export const SDK_GCOLORS = new Set([
	"Clear",
	"Black",
	"DarkGray",
	"LightGray",
	"White",
	"Red",
	"DarkCandyAppleRed",
	"Yellow",
	"JaegerGreen",
	"BlueMoon",
]);

export const PEBBLE_UI_DEPS: Record<string, string[]> = {
	"pebble-ui/ActionBar": ["pebble-ui/sdk"],
	"pebble-ui/ActionMenu": ["pebble-ui/sdk", "pebble-ui/View", "pebble-ui/WindowStack"],
	"pebble-ui/AdjustWindow": ["pebble-ui/sdk", "pebble-ui/SelectionLayer", "pebble-ui/View", "pebble-ui/WindowStack"],
	"pebble-ui/BarList": ["pebble-ui/sdk", "pebble-ui/StatusBar", "pebble-ui/ProgressLayer", "pebble-ui/View"],
	"pebble-ui/cards": ["pebble-ui/sdk", "pebble-ui/Menu"],
	"pebble-ui/colors": [],
	"pebble-ui/dialogs": ["pebble-ui/sdk", "pebble-ui/ActionBar", "pebble-ui/View"],
	"pebble-ui/InfoScreen": ["pebble-ui/sdk", "pebble-ui/View"],
	"pebble-ui/lists": ["pebble-ui/sdk", "pebble-ui/Menu"],
	"pebble-ui/LongPress": ["pebble-ui/View"],
	"pebble-ui/Menu": ["pebble-ui/sdk", "pebble-ui/View"],
	"pebble-ui/PinWindow": ["pebble-ui/sdk", "pebble-ui/SelectionLayer", "pebble-ui/StatusBar", "pebble-ui/View"],
	"pebble-ui/ProgressLayer": ["pebble-ui/sdk"],
	"pebble-ui/sdk": [],
	"pebble-ui/SelectionLayer": ["pebble-ui/sdk"],
	"pebble-ui/StatsScreen": ["pebble-ui/sdk", "pebble-ui/View"],
	"pebble-ui/StatusBar": ["pebble-ui/sdk"],
	"pebble-ui/subtitles": ["pebble-ui/sdk", "pebble-ui/Menu"],
	"pebble-ui/View": ["pebble-ui/WindowStack"],
	"pebble-ui/WindowStack": [],
};

const NAMED_ONLY_MODULES = new Set(["pebble-ui/dialogs", "pebble-ui/lists", "pebble-ui/sdk", "pebble-ui/colors"]);
const PIU_GLOBALS = new Set(["Application", "Container", "Column", "Row", "Content", "Label", "Text", "Port", "RoundRect", "Skin", "Style", "Texture", "Behavior"]);
const LEGACY_PLATFORMS = new Set(["aplite", "basalt", "chalk", "diorite", "flint"]);

export const MIN_STACK = 5120;
export const MIN_SLOT = 45056;
export const MIN_CHUNK = 21504;
export const EMULATOR_XSA_CEILING = 42100;

function lineOf(text: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
	return line;
}

function stripComments(src: string): string {
	return src
		.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
		.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p1: string) => p1 + " ".repeat(m.length - p1.length));
}

function braceDepthAt(src: string, index: number): number {
	let depth = 0;
	let inStr: string | null = null;
	for (let i = 0; i < index && i < src.length; i++) {
		const ch = src[i];
		if (inStr) {
			if (ch === "\\") i++;
			else if (ch === inStr) inStr = null;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "`") inStr = ch;
		else if (ch === "{") depth++;
		else if (ch === "}") depth = Math.max(0, depth - 1);
	}
	return depth;
}

function extractBalancedBlock(src: string, openIndex: number, openChar = "{", closeChar = "}"): string {
	let depth = 0;
	let inStr: string | null = null;
	for (let i = openIndex; i < src.length; i++) {
		const ch = src[i];
		if (inStr) {
			if (ch === "\\") i++;
			else if (ch === inStr) inStr = null;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "`") inStr = ch;
		else if (ch === openChar) depth++;
		else if (ch === closeChar) {
			depth--;
			if (depth === 0) return src.slice(openIndex, i + 1);
		}
	}
	return src.slice(openIndex);
}

function isWatchJs(path: string): boolean {
	if (/(?:^|\/)(?:pkjs|dev|scripts|test|tools)\//i.test(path)) return false;
	return /(?:^|\/)embeddedjs\/.*\.m?js$/i.test(path) || /\.(?:m?js)$/i.test(path);
}

function isPkjs(path: string): boolean {
	return /(?:^|\/)pkjs\/.*\.m?js$/i.test(path);
}

function lintMdblC(file: PebbleLintFile): PebbleLintFinding[] {
	const findings: PebbleLintFinding[] = [];
	const { path, content } = file;
	const clean = stripComments(content);

	const badInclude = /#include\s*[<"]moddable\.h[">]/.exec(clean);
	if (badInclude) {
		findings.push({
			file: path,
			line: lineOf(content, badInclude.index),
			rule: "mdbl-bad-header",
			severity: "error",
			message: "<moddable.h> does not exist in Pebble SDK; moddable_createMachine is declared by <pebble.h>.",
			fix: "Use only #include <pebble.h> and call moddable_createMachine(&(ModdableCreationRecord){ .recordSize = sizeof(ModdableCreationRecord), .stack = 5120, .slot = 45056, .chunk = 21504 }).",
		});
	}

	const stackM = /\.stack\s*=\s*(\d+)/.exec(clean);
	const slotM = /\.slot\s*=\s*(\d+)/.exec(clean);
	const chunkM = /\.chunk\s*=\s*(\d+)/.exec(clean);
	const hasCreate = /\bmoddable_createMachine\b/.test(clean);

	if (!hasCreate) {
		findings.push({
			file: path,
			line: 1,
			rule: "mdbl-bad-header",
			severity: "error",
			message: "src/c/mdbl.c must call moddable_createMachine(&(ModdableCreationRecord){ ... }).",
			fix: `Use #include <pebble.h> and moddable_createMachine with .stack = ${MIN_STACK}, .slot = ${MIN_SLOT}, .chunk = ${MIN_CHUNK}.`,
		});
		return findings;
	}

	if (!stackM || !slotM || !chunkM) {
		findings.push({
			file: path,
			line: lineOf(content, clean.indexOf("moddable_createMachine")),
			rule: "mdbl-heap-too-small",
			severity: "error",
			message: "moddable_createMachine does not set explicit .stack, .slot, and .chunk sizes (32 kB default aborts with memory full).",
			fix: `Set .stack = ${MIN_STACK}, .slot = ${MIN_SLOT}, .chunk = ${MIN_CHUNK} in src/c/mdbl.c.`,
		});
		return findings;
	}

	if (stackM && Number(stackM[1]) < MIN_STACK) {
		findings.push({
			file: path,
			line: lineOf(content, stackM.index),
			rule: "mdbl-heap-too-small",
			severity: "error",
			message: `.stack = ${stackM[1]} is below ${MIN_STACK} (causes stack overflow on Piu/Menu transitions).`,
			fix: `Set .stack = ${MIN_STACK} (or 6144 for heavy menus).`,
		});
	}
	if (slotM && Number(slotM[1]) < MIN_SLOT) {
		findings.push({
			file: path,
			line: lineOf(content, slotM.index),
			rule: "mdbl-heap-too-small",
			severity: "error",
			message: `.slot = ${slotM[1]} is below ${MIN_SLOT} (causes Slot allocation failure; never shrink slot to fit code).`,
			fix: `Keep .slot = ${MIN_SLOT} and trim code/manifest modules instead.`,
		});
	}
	if (chunkM && Number(chunkM[1]) < MIN_CHUNK) {
		findings.push({
			file: path,
			line: lineOf(content, chunkM.index),
			rule: "mdbl-heap-too-small",
			severity: "error",
			message: `.chunk = ${chunkM[1]} is below ${MIN_CHUNK} (causes Chunk allocation failure; never shrink chunk to fit code).`,
			fix: `Keep .chunk = ${MIN_CHUNK} and trim code/manifest modules instead.`,
		});
	}
	return findings;
}

function lintManifest(file: PebbleLintFile): { findings: PebbleLintFinding[]; mappedModules: Set<string>; includesAll: boolean } {
	const findings: PebbleLintFinding[] = [];
	const mappedModules = new Set<string>();
	let includesAll = false;
	const { path, content } = file;

	let json: Record<string, unknown>;
	try {
		json = JSON.parse(content) as Record<string, unknown>;
	} catch {
		return { findings, mappedModules, includesAll };
	}

	const includes = Array.isArray(json.include) ? json.include : [];
	for (const inc of includes) {
		if (typeof inc === "string" && /pebble-ui\/manifest\.json$/i.test(inc)) {
			includesAll = true;
			const idx = content.indexOf(inc);
			findings.push({
				file: path,
				line: lineOf(content, Math.max(0, idx)),
				rule: "manifest-includes-all-pebble-ui",
				severity: "error",
				message: "Including pebble-ui/manifest.json compiles all 20 library modules and overruns the 42,100 B emulator ceiling.",
				fix: 'Include only "$(MODDABLE)/examples/manifest_mod.json" and map only the pebble-ui/* modules you use.',
			});
		}
	}

	const creation = (json.config as { creation?: Record<string, unknown> } | undefined)?.creation;
	if (
		!creation ||
		typeof creation.stack !== "number" ||
		typeof creation.slot !== "number" ||
		typeof creation.chunk !== "number" ||
		creation.stack < MIN_STACK ||
		creation.slot < MIN_SLOT ||
		creation.chunk < MIN_CHUNK
	) {
		findings.push({
			file: path,
			line: 1,
			rule: "manifest-missing-creation",
			severity: "error",
			message: `manifest.json config.creation must mirror mdbl.c with stack >= ${MIN_STACK}, slot >= ${MIN_SLOT}, chunk >= ${MIN_CHUNK}.`,
			fix: `Add "config": { "creation": { "stack": ${MIN_STACK}, "slot": ${MIN_SLOT}, "chunk": ${MIN_CHUNK} } }.`,
		});
	}

	const mods = (json.modules && typeof json.modules === "object" ? json.modules : {}) as Record<string, unknown>;
	for (const [key, val] of Object.entries(mods)) {
		mappedModules.add(key);
		if (key.startsWith("pebble-ui/") && typeof val === "string") {
			if (!val.startsWith("../") && !val.startsWith("$(")) {
				const idx = content.indexOf(val);
				findings.push({
					file: path,
					line: lineOf(content, Math.max(0, idx)),
					rule: "manifest-bad-relative-path",
					severity: "error",
					message: `Manifest path "${val}" for "${key}" is not relative to src/embeddedjs/.`,
					fix: 'Paths in src/embeddedjs/manifest.json are relative to src/embeddedjs/ (e.g. "../../pebble-ui/modules/Menu").',
				});
			} else if (/pebble-ui\/(?!modules\/)/.test(val)) {
				const idx = content.indexOf(val);
				findings.push({
					file: path,
					line: lineOf(content, Math.max(0, idx)),
					rule: "manifest-bad-relative-path",
					severity: "error",
					message: `Manifest path "${val}" for "${key}" is missing the "/modules/" segment.`,
					fix: `Map "${key}" to "../../pebble-ui/modules/${key.slice("pebble-ui/".length)}".`,
				});
			}
		}
	}

	// Check transitive deps of mapped pebble-ui modules
	if (!includesAll) {
		for (const key of mappedModules) {
			const deps = PEBBLE_UI_DEPS[key];
			if (!deps) continue;
			for (const dep of deps) {
				if (!mappedModules.has(dep)) {
					const idx = content.indexOf(`"${key}"`);
					findings.push({
						file: path,
						line: lineOf(content, Math.max(0, idx)),
						rule: "manifest-missing-module",
						severity: "error",
						message: `Mapped module "${key}" requires "${dep}", which is missing from manifest.json.`,
						fix: `Add "${dep}" to manifest.json modules.`,
					});
				}
			}
		}
	}

	return { findings, mappedModules, includesAll };
}

function lintPackageJson(file: PebbleLintFile): PebbleLintFinding[] {
	const findings: PebbleLintFinding[] = [];
	const { path, content } = file;
	let json: Record<string, unknown>;
	try {
		json = JSON.parse(content) as Record<string, unknown>;
	} catch {
		return findings;
	}

	const deps = {
		...((json.dependencies as Record<string, unknown> | undefined) ?? {}),
		...((json.devDependencies as Record<string, unknown> | undefined) ?? {}),
	};
	if ("pebble-clay" in deps) {
		const idx = content.indexOf('"pebble-clay"');
		findings.push({
			file: path,
			line: lineOf(content, Math.max(0, idx)),
			rule: "legacy-pebble-clay",
			severity: "error",
			message: 'Legacy "pebble-clay" does not support emery/gabbro platforms and breaks the build.',
			fix: 'Use "@rebble/clay" instead of "pebble-clay".',
		});
	}

	const pebble = json.pebble as { projectType?: string; targetPlatforms?: unknown } | undefined;
	if (pebble?.projectType === "moddable" && Array.isArray(pebble.targetPlatforms)) {
		const bad = pebble.targetPlatforms.filter((p): p is string => typeof p === "string" && LEGACY_PLATFORMS.has(p));
		if (bad.length > 0) {
			const idx = content.indexOf("targetPlatforms");
			findings.push({
				file: path,
				line: lineOf(content, Math.max(0, idx)),
				rule: "unsupported-target-platform",
				severity: "error",
				message: `Alloy/pebble-ui targets emery and gabbro only; unsupported platform(s): ${bad.join(", ")}.`,
				fix: 'Set "targetPlatforms": ["emery"] (or ["emery", "gabbro"]).',
			});
		}
	}
	return findings;
}

function lintWatchJs(file: PebbleLintFile, referencedPebbleUi: Map<string, { file: string; line: number }>): PebbleLintFinding[] {
	const findings: PebbleLintFinding[] = [];
	const { path, content } = file;
	const clean = stripComments(content);

	const push = (rule: PebbleLintRule, severity: PebbleLintSeverity, index: number, message: string, fix: string) => {
		findings.push({ file: path, line: lineOf(content, index), rule, severity, message, fix });
	};

	// Record pebble-ui/* module references for cross-file manifest verification
	for (const m of clean.matchAll(/["'](pebble-ui\/[A-Za-z0-9_-]+)["']/g)) {
		const mod = m[1];
		if (!referencedPebbleUi.has(mod)) {
			referencedPebbleUi.set(mod, { file: path, line: lineOf(content, m.index ?? 0) });
		}
	}

	// 0. Importing built-in Piu globals from pebble-ui/sdk (throws SyntaxError at runtime)
	for (const m of clean.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']pebble-ui\/sdk["']/g)) {
		const names = m[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
		for (const name of names) {
			if (PIU_GLOBALS.has(name)) {
				push(
					"piu-global-imported",
					"error",
					m.index ?? 0,
					`"${name}" is a built-in Piu global and is NOT exported by pebble-ui/sdk (throws SyntaxError at runtime).`,
					`Remove "${name}" from the pebble-ui/sdk import and use it directly as a global.`,
				);
			}
		}
	}

	// 0b. Invalid Port subclassing or port.drawRect()
	const extendsPort = /\bextends\s+Port\b/.exec(clean);
	if (extendsPort) {
		push(
			"port-invalid-api",
			"error",
			extendsPort.index,
			"Do not subclass Piu Port directly; attach a Behavior subclass via Port($, { ..., Behavior: MyBehavior }).",
			"Define `class MyBehavior extends Behavior { onDraw(port) { port.fillColor(...); } }` and render `Port($, { ..., Behavior: MyBehavior })`.",
		);
	}
	const drawRect = /\bport\.drawRect\s*\(/.exec(clean);
	if (drawRect) {
		push(
			"port-invalid-api",
			"error",
			drawRect.index,
			"Piu Port has no drawRect() method.",
			"Use port.fillColor(color, x, y, w, h) with port.width / port.height.",
		);
	}

	// 0c. Button handler placed directly on a View/StatsScreen/Menu/InfoScreen subclass instead of a Behavior subclass
	for (const m of clean.matchAll(/\bclass\s+\w+\s+extends\s+(?:View|StatsScreen|InfoScreen|Menu|BarList|CardMenu|SubtitleMenu)\s*\{/g)) {
		const openIdx = (m.index ?? 0) + m[0].length - 1;
		const body = extractBalancedBlock(clean, openIdx, "{", "}");
		const btn = /\b(onPress(?:Up|Down|Select|Back)|onRelease(?:Up|Down|Select|Back))\s*\(/.exec(body);
		if (btn) {
			push(
				"button-handler-on-view",
				"error",
				openIdx + btn.index,
				`${btn[1]}() is defined on the View subclass instead of a Behavior subclass (Piu never delivers button events to View instances).`,
				"Define a Behavior subclass (`class MyBehavior extends StatsScreen.Behavior { onPressSelect(c) { ...; return true; } }`) and return it from `static get Behavior()`.",
			);
		}
	}

	// 1. GColor.<Name> not in sdk's 10-color palette when GColor is imported from pebble-ui/sdk (not pebble-ui/colors)
	const importsSdkGColor = /import\s*\{[^}]*\bGColor\b[^}]*\}\s*from\s*["']pebble-ui\/sdk["']/.test(clean);
	const importsFullColors = /import\s*\{[^}]*\bGColor\b[^}]*\}\s*from\s*["']pebble-ui\/colors["']/.test(clean);
	if (importsSdkGColor && !importsFullColors) {
		for (const m of clean.matchAll(/\bGColor\.([A-Za-z0-9_]+)\b/g)) {
			const name = m[1];
			if (!SDK_GCOLORS.has(name)) {
				push(
					"sdk-undefined-gcolor",
					"error",
					m.index ?? 0,
					`GColor.${name} is undefined in pebble-ui/sdk (throws "pebble-ui: <opt> is undefined" at runtime).`,
					`Use one of the 10 sdk colors, a 6-digit hex string (e.g. "#00AA00"), or map and import GColor from "pebble-ui/colors".`,
				);
			}
		}
	}

	// 2. Pushing a named-only module by string name (no default export)
	for (const m of clean.matchAll(/\.push\s*\(\s*["'](pebble-ui\/[A-Za-z0-9_-]+)["']/g)) {
		const mod = m[1];
		if (NAMED_ONLY_MODULES.has(mod)) {
			push(
				"push-named-only-module",
				"error",
				m.index ?? 0,
				`"${mod}" has no default export; WindowStack.current.push("${mod}", ...) crashes at runtime.`,
				`Push the named export via importNow inside the handler: push(importNow("${mod}").MessageDialog, data) or .CheckboxList.`,
			);
		}
	}

	// 3. importNow(...) inside a Piu .template(...)
	for (const m of clean.matchAll(/\.template\s*\(/g)) {
		const openIdx = (m.index ?? 0) + m[0].length - 1;
		const body = extractBalancedBlock(clean, openIdx, "(", ")");
		const imp = /\bimportNow\s*\(/.exec(body);
		if (imp) {
			// Ignore importNow inside an inline arrow/function callback (e.g. onSelect handler inside a template)
			const beforeImp = body.slice(0, imp.index);
			const insideHandler = /\b(?:onSelect|onUp|onDown|onComplete|onSubmit|onPress\w+)\s*(?::\s*(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>|\([^)]*\)\s*\{)/.test(beforeImp);
			if (!insideHandler) {
				push(
					"importnow-in-template",
					"error",
					openIdx + imp.index,
					'Calling importNow(...) inside a Piu template throws "No contents!".',
					"Move importNow(...) into a button/select handler, or use a top-level static import for always-needed widgets.",
				);
			}
		}
	}

	// 4. Browser setInterval / setTimeout on watch JS
	for (const m of clean.matchAll(/\b(setInterval|setTimeout)\s*\(/g)) {
		push(
			"browser-timer-on-watch",
			"error",
			m.index ?? 0,
			`${m[1]}() is not available on Moddable XS watch JS.`,
			'Import Timer from "timer" and use Timer.repeat(fn, ms) / Timer.set(fn, ms) / Timer.clear(id).',
		);
	}

	// 5. Timer.repeat without Timer.clear in onUndisplaying
	const repeatMatch = /\bTimer\.repeat\s*\(/.exec(clean);
	if (repeatMatch) {
		const hasClear = /\bTimer\.clear\s*\(/.test(clean);
		const hasUndisplaying = /\bonUndisplaying\s*\(/.test(clean);
		if (!hasClear || !hasUndisplaying) {
			push(
				"timer-not-cleared",
				"error",
				repeatMatch.index,
				"Timer.repeat() started without clearing it via Timer.clear() inside onUndisplaying().",
				"Store the timer id (this.timer = Timer.repeat(...)) and clear it in onUndisplaying(container) before super.onUndisplaying(container).",
			);
		}
	}

	// 6. Allocating Style / textLayerStyle inside Timer.repeat callback or update/tick/onModel methods
	for (const m of clean.matchAll(/\bTimer\.repeat\s*\(/g)) {
		const openIdx = (m.index ?? 0) + m[0].length - 1;
		const body = extractBalancedBlock(clean, openIdx, "(", ")");
		const alloc = /\b(?:new\s+Style|textLayerStyle)\s*\(/.exec(body);
		if (alloc) {
			push(
				"style-alloc-in-update",
				"error",
				openIdx + alloc.index,
				"Allocating Style/textLayerStyle inside Timer.repeat leaks chunk heap until the next window slide.",
				"Cache styles in a module-level map (styles[key] ??= textLayerStyle(...)) and mutate .string in place.",
			);
		}
	}
	for (const m of clean.matchAll(/\b(?:update|onTick|tick|refresh|onModel)\s*\([^)]*\)\s*\{/g)) {
		const openIdx = (m.index ?? 0) + m[0].length - 1;
		const body = extractBalancedBlock(clean, openIdx, "{", "}");
		const alloc = /\b(?:new\s+Style|textLayerStyle)\s*\(/.exec(body);
		if (alloc) {
			push(
				"style-alloc-in-update",
				"error",
				openIdx + alloc.index,
				"Allocating Style/textLayerStyle inside a repeated update handler leaks chunk heap until window slide.",
				"Cache styles in a module-level map and update .string or delegate in place.",
			);
		}
	}

	// 7. bitmapSkin() at module top-level scope (brace depth 0)
	for (const m of clean.matchAll(/\bbitmapSkin\s*\(/g)) {
		const idx = m.index ?? 0;
		// Skip function definition itself
		if (/function\s+$/.test(clean.slice(Math.max(0, idx - 20), idx))) continue;
		if (braceDepthAt(clean, idx) === 0) {
			push(
				"module-scope-bitmap-skin",
				"error",
				idx,
				"Calling bitmapSkin() at module scope pins the GBitmap in the app heap for the entire app lifetime.",
				"Call bitmapSkin(id) inside the window's Template or constructor so it frees when the window closes.",
			);
		}
	}

	// 8. Calling template through a property without `new`: $.Item(...)
	for (const m of clean.matchAll(/\$\.Item\s*\(/g)) {
		const idx = m.index ?? 0;
		const before = clean.slice(Math.max(0, idx - 12), idx);
		if (!/\bnew\s+$/.test(before)) {
			push(
				"template-method-call",
				"error",
				idx,
				"Calling $.Item(...) as a method passes $ as `this` instead of instantiating the template.",
				"Use `new $.Item(...)`.",
			);
		}
	}

	// 9. ActionMenu pushed without explicit background color
	for (const m of clean.matchAll(/\.push\s*\(\s*(?:["']pebble-ui\/ActionMenu["']|ActionMenu)\s*,\s*\{/g)) {
		const openIdx = (m.index ?? 0) + m[0].length - 1;
		const obj = extractBalancedBlock(clean, openIdx, "{", "}");
		if (!/\bbackground\s*:/.test(obj)) {
			push(
				"action-menu-missing-background",
				"warn",
				m.index ?? 0,
				"ActionMenu pushed without explicit `background` color for the rail.",
				'Pass `background: GColor.JaegerGreen` (or a hex color like "#00AA55").',
			);
		}
	}

	return findings;
}

function lintPkjs(file: PebbleLintFile): PebbleLintFinding[] {
	const findings: PebbleLintFinding[] = [];
	const { path, content } = file;
	const clean = stripComments(content);

	// 1. Legacy pebble-clay require
	for (const m of clean.matchAll(/require\s*\(\s*["']pebble-clay["']\s*\)/g)) {
		findings.push({
			file: path,
			line: lineOf(content, m.index ?? 0),
			rule: "legacy-pebble-clay",
			severity: "error",
			message: 'Requiring legacy "pebble-clay" breaks emery/gabbro builds.',
			fix: 'Use require("@rebble/clay").',
		});
	}

	// 2. Unserialized Pebble.sendAppMessage inside a loop
	for (const m of clean.matchAll(/\b(?:for|while)\s*\([^)]*\)\s*\{|\.forEach\s*\([^)]*=>\s*\{|\.forEach\s*\(\s*function\s*\([^)]*\)\s*\{/g)) {
		const openIdx = (m.index ?? 0) + m[0].length - 1;
		const body = extractBalancedBlock(clean, openIdx, "{", "}");
		const send = /\bPebble\.sendAppMessage\s*\(/.exec(body);
		if (send) {
			findings.push({
				file: path,
				line: lineOf(content, openIdx + send.index),
				rule: "pkjs-unserialized-send-loop",
				severity: "error",
				message: "Calling Pebble.sendAppMessage() directly inside a loop overwrites/drops unread dicts on the watch.",
				fix: "Push dicts to a queue and send one at a time, advancing on ACK after a ~100 ms gap.",
			});
		}
	}
	return findings;
}

export function lintPebbleFiles(files: PebbleLintFile[]): PebbleLintFinding[] {
	const findings: PebbleLintFinding[] = [];
	const referencedPebbleUi = new Map<string, { file: string; line: number }>();
	let manifestFile: PebbleLintFile | undefined;
	let mappedModules: Set<string> | undefined;
	let includesAll = false;

	for (const file of files) {
		const p = file.path.replace(/\\/g, "/");
		if (/(?:^|\/)mdbl\.c$/i.test(p)) {
			findings.push(...lintMdblC(file));
		} else if (/(?:^|\/)manifest\.json$/i.test(p)) {
			manifestFile = file;
			const res = lintManifest(file);
			findings.push(...res.findings);
			mappedModules = res.mappedModules;
			includesAll = res.includesAll;
		} else if (/(?:^|\/)package\.json$/i.test(p)) {
			findings.push(...lintPackageJson(file));
		} else if (isPkjs(p)) {
			findings.push(...lintPkjs(file));
		} else if (isWatchJs(p)) {
			findings.push(...lintWatchJs(file, referencedPebbleUi));
		}
	}

	// Cross-file check: every referenced pebble-ui/* module must be mapped in manifest.json
	if (manifestFile && mappedModules && !includesAll) {
		for (const [mod, ref] of referencedPebbleUi.entries()) {
			if (!mappedModules.has(mod)) {
				findings.push({
					file: manifestFile.path,
					line: 1,
					rule: "manifest-missing-module",
					severity: "error",
					message: `"${mod}" is used in ${ref.file}:${ref.line} but missing from manifest.json.`,
					fix: `Map "${mod}" (and its dependencies) in ${manifestFile.path}.`,
				});
			}
		}
	}

	// Cross-file check: watch code referencing "windows/<name>" requires "windows/*" or "windows/<name>" in manifest.json
	if (manifestFile && mappedModules) {
		const usesWindowsPrefix = files.some(
			(f) => isWatchJs(f.path.replace(/\\/g, "/")) && /["']windows\/[A-Za-z0-9_-]+["']/.test(stripComments(f.content)),
		);
		const mapsWindowsPrefix = [...mappedModules].some((k) => k === "windows/*" || k.startsWith("windows/"));
		if (usesWindowsPrefix && !mapsWindowsPrefix) {
			findings.push({
				file: manifestFile.path,
				line: 1,
				rule: "manifest-windows-prefix-mismatch",
				severity: "error",
				message: 'Watch code references "windows/..." but manifest.json does not map "windows/*": "./windows/*" (mapping "./windows/*" under "*" registers bare names without the "windows/" prefix).',
				fix: 'Add `"windows/*": "./windows/*"` and `"*": ["./main"]` to manifest.json modules.',
			});
		}
	}

	const seen = new Set<string>();
	return findings.filter((f) => {
		const k = `${f.file}:${f.line}:${f.rule}:${f.message}`;
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

export function formatPebbleFindings(findings: PebbleLintFinding[]): string {
	return findings.map((f) => `${f.file}:${f.line} [${f.rule}] (${f.severity}) ${f.message} Fix: ${f.fix}`).join("\n");
}
