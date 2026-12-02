import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type LintSeverity = "error" | "warn";

export type LintRule =
	| "unknown-token"
	| "raw-dialog"
	| "pasted-svg"
	| "unicode-ui-icon"
	| "hardcoded-color"
	| "hardcoded-font-family"
	| "hardcoded-radius"
	| "kit-class-redeclared"
	| "input-font-zoom"
	| "primary-bg-contrast"
	| "bad-aside-badge"
	| "window-alert-confirm"
	| "hand-rolled-tabs"
	| "lit-from-npm"
	| "missing-shared-styles"
	| "toast-without-host"
	| "starter-theme-key"
	| "inline-goal-reached";

export interface LintFinding {
	file: string;
	line: number;
	rule: LintRule;
	severity: LintSeverity;
	message: string;
	fix: string;
}

export interface LintFile {
	path: string;
	content: string;
}

export interface LintOptions {
	/** Set of valid CSS custom property names without leading `--`. Defaults to kit/dist/kit.css + api.json. */
	tokens?: Set<string>;
	/** True for thatsit.app apps that import Lit/kit from https://kit.thatsit.app/ instead of workspace npm. */
	cdnMode?: boolean;
	/** App name; when set and not "app-template", flags starter `app:theme` keys. */
	appName?: string;
	/** Skip multi-file project checks (e.g. when linting a single partial edit hunk). */
	partial?: boolean;
}

const RESERVED_KIT_CLASSES = [
	"form",
	"card",
	"rows",
	"empty",
	"notice",
	"kv",
	"icon-btn",
	"switch",
	"seg",
	"dot",
	"badge",
	"status",
];

const RESERVED_RE = new RegExp(
	`(?:^|[}\\n;])\\s*\\.(${RESERVED_KIT_CLASSES.join("|")})(?:\\.[a-z0-9_-]+|\\[[^\\]]+\\])?\\s*\\{`,
	"gi",
);

let defaultTokenCache: Set<string> | null = null;

/** Loads the kit's defined CSS custom properties from `kit/dist/kit.css` + `kit/dist/api.json`. */
export function loadKitTokens(): Set<string> {
	if (defaultTokenCache) return defaultTokenCache;
	const kitRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
	const set = new Set<string>(["app-top", "app-h", "safe-bottom", "tk-chart-surface", "tk-toast-bottom"]);
	try {
		const css = readFileSync(join(kitRoot, "dist", "kit.css"), "utf8");
		for (const m of css.matchAll(/--([A-Za-z][\w-]*)\s*:/g)) set.add(m[1]);
	} catch {
		// fallback to src + theme if dist not built yet
		for (const p of [join(kitRoot, "src", "kit.css"), join(kitRoot, "..", "theme", "theme.css")]) {
			try {
				const css = readFileSync(p, "utf8");
				for (const m of css.matchAll(/--([A-Za-z][\w-]*)\s*:/g)) set.add(m[1]);
			} catch {}
		}
	}
	try {
		const api = JSON.parse(readFileSync(join(kitRoot, "dist", "api.json"), "utf8")) as { cssProps?: string[] };
		for (const p of api.cssProps ?? []) set.add(p.replace(/^--/, ""));
	} catch {}
	defaultTokenCache = set;
	return set;
}

function lineOf(text: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < text.length; i++) {
		if (text.charCodeAt(i) === 10) line++;
	}
	return line;
}

/** Extracts CSS regions (whole `.css` file, `<style>...</style>` blocks, and `css\`...\`` tagged templates) with their character offsets. */
function extractCssBlocks(path: string, content: string): { text: string; offset: number }[] {
	if (/\.css$/i.test(path)) return [{ text: content, offset: 0 }];
	const blocks: { text: string; offset: number }[] = [];
	if (/\.html?$/i.test(path)) {
		for (const m of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
			blocks.push({ text: m[1], offset: (m.index ?? 0) + m[0].indexOf(m[1]) });
		}
	} else {
		for (const m of content.matchAll(/\bcss`([\s\S]*?)`/g)) {
			blocks.push({ text: m[1], offset: (m.index ?? 0) + 4 });
		}
	}
	return blocks;
}

function stripCssComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function stripTsComments(src: string): string {
	return src
		.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
		.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p1: string) => p1 + " ".repeat(m.length - p1.length));
}

function lintSingleFile(file: LintFile, tokens: Set<string>, opts: LintOptions): LintFinding[] {
	const findings: LintFinding[] = [];
	const { path, content } = file;
	const isHtml = /\.html?$/i.test(path);
	const isCss = /\.css$/i.test(path);
	const isCode = /\.(?:ts|tsx|js|jsx|mjs)$/i.test(path);
	const clean = isCode ? stripTsComments(content) : content;

	const push = (rule: LintRule, severity: LintSeverity, index: number, message: string, fix: string) => {
		findings.push({ file: path, line: lineOf(content, index), rule, severity, message, fix });
	};

	// 1. Unknown CSS custom properties
	const ownVars = new Set([...content.matchAll(/--([A-Za-z][\w-]*)\s*:/g)].map((m) => m[1]));
	for (const m of clean.matchAll(/var\(\s*--([A-Za-z][\w-]*)/g)) {
		if (!tokens.has(m[1]) && !ownVars.has(m[1])) {
			push(
				"unknown-token",
				"error",
				m.index ?? 0,
				`Unknown CSS token "--${m[1]}" (not defined by kit or this file).`,
				"Use an exact kit token such as var(--text-primary), var(--bg), var(--panel), var(--primary), var(--accent), var(--line), var(--radius).",
			);
		}
	}

	// 2. Hand-rolled <dialog>
	for (const m of clean.matchAll(/<dialog\b/gi)) {
		push(
			"raw-dialog",
			"error",
			m.index ?? 0,
			"Hand-built <dialog> element.",
			'Use <tk-sheet heading="..." .open=${...} @tk-close=${...}> for dialogs/settings or <tk-confirm> for confirmations.',
		);
	}

	// 3. Pasted SVG paths
	for (const m of clean.matchAll(/<path\s[^>]*\bd=/gi)) {
		push(
			"pasted-svg",
			"error",
			m.index ?? 0,
			"Pasted raw SVG <path> icon.",
			"Import a kit icon (SETTINGS_ICON, TRASH_ICON, PENCIL_ICON, PLUS_ICON, X_ICON, ..., or ICONS[name]) from kit.",
		);
	}

	// 4. Raw unicode hamburger icon
	for (const m of clean.matchAll(/>\s*☰\s*</g)) {
		push(
			"unicode-ui-icon",
			"error",
			m.index ?? 0,
			'Raw unicode "☰" menu icon.',
			"Use <tk-header> inside <tk-shell> (it renders MENU_ICON) or import MENU_ICON from kit.",
		);
	}

	// 5. Inline "goal reached" text
	for (const m of clean.matchAll(/>\s*goal reached!?\s*</gi)) {
		push(
			"inline-goal-reached",
			"error",
			m.index ?? 0,
			'Inserted inline "goal reached" text.',
			'Listen to @tk-goal-reached on <tk-progress> and call toast("Goal reached") with <tk-toasts>.',
		);
	}

	// 6. Bad aside-badge (empty or bare punctuation like "•")
	for (const m of clean.matchAll(/\baside-badge\s*=\s*(?:""|''|\$\{[^}]*["'][•·.*\-–—]["'][^}]*\}|["'][•·.*\-–—]["'])/g)) {
		push(
			"bad-aside-badge",
			"error",
			m.index ?? 0,
			"Empty or punctuation-only aside-badge on <tk-header>.",
			'Omit aside-badge unless displaying a real count or short label (e.g. "3").',
		);
	}

	// 7. Hand-rolled tabs
	if (/\brole\s*=\s*["']tablist["']/i.test(clean) || (/class\s*=\s*["'][^"']*\btabs\b/i.test(clean) && /\baria-pressed\s*=/i.test(clean))) {
		const idx = clean.search(/\brole\s*=\s*["']tablist["']|class\s*=\s*["'][^"']*\btabs\b/i);
		push(
			"hand-rolled-tabs",
			"error",
			Math.max(0, idx),
			"Hand-built tab strip.",
			'Use <tk-tabs .value=${tab} label="Sections" @tk-tab-change=${...}> with <button slot="tab" data-tab="...">.',
		);
	}

	// 8. Browser alert() / confirm() (skip local function/method definitions)
	if (isCode) {
		for (const m of clean.matchAll(/(?:window\.|globalThis\.|(?<![.\w$]))(alert|confirm)\s*\(/g)) {
			const idx = m.index ?? 0;
			const before = clean.slice(Math.max(0, idx - 24), idx);
			if (/\b(?:function|async|export)\s+$/.test(before)) continue;
			const fn = m[1];
			// Allow local helper calls like `confirm(state)` when a local `function confirm` or `const confirm` exists.
			if (!/^(?:window|globalThis)\./.test(m[0]) && new RegExp(`\\b(?:function|const|let|var)\\s+${fn}\\b`).test(clean)) continue;
			push(
				"window-alert-confirm",
				"error",
				idx,
				`Browser ${fn}() dialog used in UI code.`,
				fn === "confirm" ? "Use <tk-confirm> for confirmations." : "Use toast(...) with <tk-toasts> for transient alerts.",
			);
		}
	}

	// 9. Lit imported from npm in CDN app mode
	if (isCode && opts.cdnMode) {
		for (const m of clean.matchAll(/\bfrom\s+["']lit(?:\/[^"']*)?["']/g)) {
			push(
				"lit-from-npm",
				"error",
				m.index ?? 0,
				'Importing Lit from "lit" instead of the kit CDN creates two Lit copies.',
				'Import from "https://kit.thatsit.app/lit.js" and "https://kit.thatsit.app/kit.js".',
			);
		}
	}

	// 10. LitElement component with inline static styles missing sharedStyles
	if (isCode && /\bextends\s+LitElement\b/.test(clean) && /\bstatic\s+styles\s*=\s*(?:\[[\s\S]*?)?\bcss`/.test(clean) && !/\bsharedStyles\b/.test(clean)) {
		const idx = clean.search(/\bstatic\s+styles\b/);
		push(
			"missing-shared-styles",
			"error",
			Math.max(0, idx),
			"LitElement defines static styles without sharedStyles.",
			"Import sharedStyles from kit and place it first: static styles = [sharedStyles, css`...`].",
		);
	}

	// 11. Starter theme key left in a real app
	if (opts.appName && opts.appName !== "app-template") {
		for (const m of clean.matchAll(/data-key\s*=\s*["']app:theme["']|watchTheme\(\s*["']app:theme["']\s*\)/g)) {
			push(
				"starter-theme-key",
				"warn",
				m.index ?? 0,
				'Starter theme key "app:theme" left unchanged.',
				`Use "${opts.appName}:theme" in both index.html data-key and watchTheme("${opts.appName}:theme").`,
			);
		}
	}

	// CSS-specific checks
	const cssBlocks = extractCssBlocks(path, content);
	for (const block of cssBlocks) {
		const cssText = stripCssComments(block.text);

		// 12. Hardcoded hex or rgb/rgba color values
		for (const m of cssText.matchAll(/:\s*(#[0-9a-f]{3,8}\b|rgba?\s*\([^)]*\))/gi)) {
			// Allow #000/#fff inside kit itself? No, this linter is for kit consumers!
			push(
				"hardcoded-color",
				"error",
				block.offset + (m.index ?? 0),
				`Hardcoded color value "${m[1]}" in CSS.`,
				"Use kit tokens (--bg, --panel, --text-primary, --primary, --accent, --overlay, --shadow-color, etc.).",
			);
		}

		// 13. Hardcoded font-family
		for (const m of cssText.matchAll(/\bfont-family\s*:\s*([^;}\n]+)/gi)) {
			const val = m[1].trim();
			if (!/^(?:var\(--font-[\w-]+\)|inherit|initial|unset)$/i.test(val)) {
				push(
					"hardcoded-font-family",
					"error",
					block.offset + (m.index ?? 0),
					`Hardcoded font-family "${val}".`,
					"Omit font-family or use var(--font-body), var(--font-display), or var(--font-mono).",
				);
			}
		}

		// 14. Hardcoded border-radius
		for (const m of cssText.matchAll(/\bborder-radius\s*:\s*([^;}\n]+)/gi)) {
			const val = m[1].trim();
			if (/^(?:0|0px|50%|999px|9999px|var\(--radius\)|inherit)$/i.test(val)) continue;
			if (/\d/.test(val)) {
				push(
					"hardcoded-radius",
					"error",
					block.offset + (m.index ?? 0),
					`Hardcoded border-radius "${val}".`,
					"Use var(--radius) (or 50%/999px only for circles/pills).",
				);
			}
		}

		// 15. Re-declaring or colliding with reserved sharedStyles classes
		for (const m of cssText.matchAll(RESERVED_RE)) {
			const cls = m[1];
			push(
				"kit-class-redeclared",
				"error",
				block.offset + (m.index ?? 0),
				`Re-declared or collided with sharedStyles class ".${cls}".`,
				`sharedStyles already ships ".${cls}". Remove the duplicate CSS, or rename your custom class (e.g. ".app-${cls}") if it is a different concept.`,
			);
		}

		// 16. Parse individual CSS rules for input font-size zoom & primary/bg contrast
		for (const ruleMatch of cssText.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
			const selector = ruleMatch[1].trim();
			const body = ruleMatch[2];
			const ruleOffset = block.offset + (ruleMatch.index ?? 0);

			if (/\b(?:input|select|textarea)\b/i.test(selector) && !/checkbox|radio|range|file/i.test(selector)) {
				const fs = /\bfont-size\s*:\s*(\d+(?:\.\d+)?)(px|rem|em)\b/i.exec(body);
				if (fs) {
					const num = Number.parseFloat(fs[1]);
					const unit = fs[2].toLowerCase();
					const px = unit === "px" ? num : num * 16;
					if (px < 16) {
						push(
							"input-font-zoom",
							"error",
							ruleOffset,
							`Form control "${selector}" sets font-size: ${fs[1]}${unit} (< 16px triggers iOS Safari zoom).`,
							"Keep sharedStyles 16px font-size on inputs, selects, and textareas.",
						);
					}
				}
			}

			if (/\bbackground(?:-color)?\s*:\s*var\(\s*--primary\s*\)/i.test(body) && /\bcolor\s*:\s*var\(\s*--bg\s*\)/i.test(body)) {
				push(
					"primary-bg-contrast",
					"error",
					ruleOffset,
					`Selector "${selector}" pairs background: var(--primary) with color: var(--bg) (~1.7:1 contrast in light mode).`,
					"Use .btn for primary fills or .seg button.on (var(--bg) on var(--text-primary)) for active chips.",
				);
			}
		}
	}

	// Silence unused-var warnings if HTML/CSS had nothing else
	void isHtml;
	void isCss;
	const seen = new Set<string>();
	return findings.filter((f) => {
		const key = `${f.file}:${f.line}:${f.rule}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** Lints one or more UI files against `@thatsit/kit` rules. */
export function lintKitFiles(files: LintFile[], opts: LintOptions = {}): LintFinding[] {
	const tokens = opts.tokens ?? loadKitTokens();
	const findings: LintFinding[] = [];
	for (const file of files) {
		findings.push(...lintSingleFile(file, tokens, opts));
	}

	// Multi-file project invariant: calling toast(...) requires <tk-toasts> mounted somewhere.
	if (!opts.partial && files.length > 0) {
		const toastCaller = files.find((f) => /\btoast\s*\(/.test(stripTsComments(f.content)));
		const hasToastHost = files.some((f) => /<tk-toasts\b/i.test(f.content));
		if (toastCaller && !hasToastHost) {
			const idx = stripTsComments(toastCaller.content).search(/\btoast\s*\(/);
			findings.push({
				file: toastCaller.path,
				line: lineOf(toastCaller.content, Math.max(0, idx)),
				rule: "toast-without-host",
				severity: "error",
				message: "toast() is called, but no file renders <tk-toasts></tk-toasts>.",
				fix: "Mount <tk-toasts></tk-toasts> once in your root component.",
			});
		}
	}

	return findings;
}

/** Formats lint findings as compact, actionable lines for terminals, guardrails, and small models. */
export function formatFindings(findings: LintFinding[]): string {
	return findings.map((f) => `${f.file}:${f.line} [${f.rule}] ${f.message} Fix: ${f.fix}`).join("\n");
}
