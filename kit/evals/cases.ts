import type { Page } from "@playwright/test";

export interface EvalCase {
	id: string;
	tag: string;
	title: string;
	prompt: string;
	requiredPatterns: { label: string; re: RegExp }[];
	forbiddenPatterns?: { label: string; re: RegExp }[];
	verify?: (page: Page) => Promise<string[]>;
}

export const EVAL_CASES: EvalCase[] = [
	{
		id: "goal-toast",
		tag: "goal-tracker",
		title: "Daily goal progress bar + toast alert (no inserted text)",
		prompt: `Write a standalone Lit TypeScript component defining custom element <goal-tracker> for a thatsit.app app.
Requirements:
- Starts at 10 minutes of a 20-minute daily goal ("today", unit "min").
- Renders a kit progress bar and a primary button "+10 min" that adds 10 minutes on click.
- When the daily goal is reached, notify the user ("Daily goal reached") using the kit's alert/notification mechanism without inserting text or shifting layout.
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses <tk-progress>", re: /<tk-progress\b/ },
			{ label: "calls toast()", re: /\btoast\s*\(/ },
			{ label: "mounts <tk-toasts>", re: /<tk-toasts\b/ },
		],
		forbiddenPatterns: [
			{ label: "no inserted goal-reached text", re: />\s*(?:daily\s+)?goal reached!?\s*</i },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const prog = page.locator("goal-tracker tk-progress");
			if ((await prog.count()) === 0) return ["No <tk-progress> rendered inside <goal-tracker>."];
			const hBefore = (await prog.boundingBox())?.height ?? 0;
			const btn = page.locator("goal-tracker button.btn").first();
			if ((await btn.count()) === 0) return ["No button.btn found to add minutes."];
			await btn.click();
			try {
				await page.locator("tk-toasts .toast").first().waitFor({ state: "visible", timeout: 2000 });
			} catch {
				errs.push("Clicking '+10 min' to reach goal did not show a visible .toast in <tk-toasts>.");
			}
			const hAfter = (await prog.boundingBox())?.height ?? 0;
			if (Math.abs(hAfter - hBefore) > 1) {
				errs.push(`<tk-progress> height shifted from ${hBefore.toFixed(1)}px to ${hAfter.toFixed(1)}px on goal reached.`);
			}
			return errs;
		},
	},
	{
		id: "settings-sheet",
		tag: "settings-demo",
		title: "Header + Settings sheet with .form, .switch, numeric input, and theme toggle",
		prompt: `Write a standalone Lit TypeScript component defining custom element <settings-demo> for a thatsit.app app.
Requirements:
- Renders a kit header with title "Practice" and a settings icon button in the header actions slot (using kit's settings icon and accessible label).
- Clicking the settings button opens a Settings overlay containing:
  1. A numeric "Daily goal (min)" input (min 5, max 120) with a proper label.
  2. An instant on/off "Sound" toggle switch.
  3. A theme switch/button using the kit theme helpers (key "demo:theme").
- Mounts <tk-toasts>.
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses <tk-header>", re: /<tk-header\b/ },
			{ label: "uses <tk-sheet>", re: /<tk-sheet\b/ },
			{ label: "uses .form", re: /class\s*=\s*["'][^"']*\bform\b/ },
			{ label: "uses role=switch", re: /role\s*=\s*["']switch["']/ },
			{ label: "uses SETTINGS_ICON or ICONS", re: /\bSETTINGS_ICON\b|\bICONS\[/ },
			{ label: "uses setTheme", re: /\bsetTheme\b/ },
			{ label: "uses inputmode=numeric", re: /inputmode\s*=\s*["']numeric["']/ },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const openBtn = page.locator("settings-demo tk-header .icon-btn").first();
			if ((await openBtn.count()) === 0) return ["No .icon-btn in <tk-header>."];
			await openBtn.click();
			try {
				await page.locator("settings-demo tk-sheet dialog").waitFor({ state: "visible", timeout: 2000 });
			} catch {
				return ["Clicking settings button did not open <tk-sheet>."];
			}
			const sw = page.locator('settings-demo button.switch[role="switch"]').first();
			if ((await sw.count()) === 0) {
				errs.push('No button.switch[role="switch"] inside Settings sheet.');
			} else {
				const before = await sw.getAttribute("aria-checked");
				await sw.click();
				const after = await sw.getAttribute("aria-checked");
				if (before === after) errs.push(`Switch aria-checked did not toggle on click (stayed "${before}").`);
			}
			return errs;
		},
	},
	{
		id: "delete-confirm",
		tag: "board-list",
		title: "Rows list + destructive <tk-confirm danger> + toast",
		prompt: `Write a standalone Lit TypeScript component defining custom element <board-list> for a thatsit.app app.
Requirements:
- Renders a list of two keyboards ("Work" with "3 keymaps", "Travel" with "1 keymap") using the kit's list rows pattern.
- Each row has a delete icon button on the right (using kit's trash icon and aria-label).
- Clicking delete opens a destructive kit confirmation dialog ("Delete <name>?") that deletes the item on confirm and shows a toast ("Deleted <name>").
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses .rows", re: /class\s*=\s*["'][^"']*\brows\b/ },
			{ label: "uses <tk-confirm>", re: /<tk-confirm\b/ },
			{ label: "uses danger attribute", re: /\bdanger\b/ },
			{ label: "uses TRASH_ICON or ICONS", re: /\bTRASH_ICON\b|\bICONS\[/ },
			{ label: "calls toast()", re: /\btoast\s*\(/ },
			{ label: "mounts <tk-toasts>", re: /<tk-toasts\b/ },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const rows = page.locator("board-list .rows > .row");
			if ((await rows.count()) !== 2) return [`Expected 2 .rows > .row items, found ${await rows.count()}.`];
			await rows.first().locator(".icon-btn").first().click();
			const confirmDlg = page.locator("board-list tk-confirm tk-sheet dialog");
			try {
				await confirmDlg.waitFor({ state: "visible", timeout: 2000 });
			} catch {
				return ["Clicking delete icon did not open <tk-confirm>."];
			}
			await page.locator("board-list tk-confirm button.btn.danger").click();
			if ((await rows.count()) !== 1) errs.push(`Expected 1 row after confirm delete, found ${await rows.count()}.`);
			try {
				await page.locator("tk-toasts .toast").first().waitFor({ state: "visible", timeout: 2000 });
			} catch {
				errs.push("Confirming delete did not display a toast.");
			}
			return errs;
		},
	},
	{
		id: "tabs-and-feedback",
		tag: "status-panel",
		title: "Kit tabs + persistent offline notice + loading status (no spinner)",
		prompt: `Write a standalone Lit TypeScript component defining custom element <status-panel> for a thatsit.app app.
Requirements:
- Renders a kit tab strip with two tabs ("Overview" and "History") and matching panels.
- In the Overview panel, show a persistent alert notice explaining "Offline: changes are kept on this device." with a warning icon.
- Also show a live loading status line ("Syncing history…") using the kit's status + running dot pattern (no spinner).
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses <tk-tabs>", re: /<tk-tabs\b/ },
			{ label: "uses .notice.alert", re: /class\s*=\s*["'][^"']*\bnotice\b[^"']*\balert\b|class\s*=\s*["'][^"']*\balert\b[^"']*\bnotice\b/ },
			{ label: "uses WARNING_ICON or ICONS", re: /\bWARNING_ICON\b|\bICONS\[/ },
			{ label: "uses .status + .dot.running", re: /class\s*=\s*["'][^"']*\bdot\b[^"']*\brunning\b/ },
		],
		forbiddenPatterns: [
			{ label: "no CSS spinner", re: /\b(?:spinner|spin)\b|rotate\(360deg\)/i },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const tabs = page.locator('status-panel tk-tabs [slot="tab"]');
			if ((await tabs.count()) < 2) return ["Expected at least 2 slotted tabs in <tk-tabs>."];
			await tabs.nth(1).click();
			const sel = await tabs.nth(1).getAttribute("aria-selected");
			if (sel !== "true") errs.push(`Second tab aria-selected was "${sel}" after click.`);
			return errs;
		},
	},
	{
		id: "header-clean",
		tag: "app-topbar",
		title: "Shell + clean header (centered title, no empty/bullet badge)",
		prompt: `Write a standalone Lit TypeScript component defining custom element <app-topbar> for a thatsit.app app.
Requirements:
- Uses <tk-shell store-key="topbar:panels"> with a <section slot="aside"> Details panel and a <tk-header> with title "Session" and a refresh icon button in the actions slot.
- Do NOT put an unused or bullet-only badge on the aside button.
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses <tk-shell>", re: /<tk-shell\b/ },
			{ label: "uses <tk-header>", re: /<tk-header\b/ },
			{ label: "uses slot=title", re: /slot\s*=\s*["']title["']/ },
			{ label: "uses .icon-btn", re: /class\s*=\s*["'][^"']*\bicon-btn\b/ },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const badges = await page.locator("app-topbar tk-header .badge").count();
			if (badges > 0) errs.push("Found unexpected .badge in <tk-header>.");
			return errs;
		},
	},
	{
		id: "domain-widget-contrast",
		tag: "note-strip",
		title: "Custom note marker + .seg selector with light/dark AA contrast and no .dot collision",
		prompt: `Write a standalone Lit TypeScript component defining custom element <note-strip> for a thatsit.app music practice app.
Requirements:
- Renders a kit segmented control (.seg) to pick the active key ("C", "D", "E"), with .on on the selected button.
- Renders a row of 3 circular note markers ("C", "E", "G") where the root note ("C") is visually highlighted.
- Must pass WCAG AA contrast in BOTH light and dark themes, must not collide with kit's .dot class, must not use hex colors, and all text must be >= 12px.
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses .seg", re: /class\s*=\s*["'][^"']*\bseg\b/ },
			{ label: "uses sharedStyles", re: /\bsharedStyles\b/ },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const segBtns = page.locator("note-strip .seg button");
			if ((await segBtns.count()) < 3) return ["Expected 3 buttons inside .seg."];
			await segBtns.nth(1).click();
			const hasOn = await segBtns.nth(1).evaluate((el) => el.classList.contains("on"));
			if (!hasOn) errs.push("Clicking second .seg button did not apply .on class.");
			return errs;
		},
	},
	{
		id: "stats-and-chart",
		tag: "practice-dashboard",
		title: "Kit stat tiles + bar chart with .data property",
		prompt: `Write a standalone Lit TypeScript component defining custom element <practice-dashboard> for a thatsit.app app.
Requirements:
- Renders a 2-column kit stat grid with a wide "average" stat tile (value 42, unit "wpm", change "+6 vs last week", good="up") and two regular stat tiles ("sessions": 18, "keys": 12400).
- Below it, renders a kit bar chart (<tk-bars>) showing per-key speed rows ([{ key: "e", wpm: 48 }, { key: "t", wpm: 41 }, { key: "r", wpm: 32 }]) with goal 40 and unit "wpm". Pass rows via the .data property.
- Return ONLY one \`\`\`ts code block with the complete component.`,
		requiredPatterns: [
			{ label: "uses <tk-stats>", re: /<tk-stats\b/ },
			{ label: "uses <tk-stat>", re: /<tk-stat\b/ },
			{ label: "uses <tk-bars>", re: /<tk-bars\b/ },
			{ label: "sets .data property", re: /\.data\s*=\s*\$\{/ },
		],
		forbiddenPatterns: [
			{ label: "no d3/canvas", re: /\bd3\b|<canvas\b/i },
		],
		verify: async (page) => {
			const errs: string[] = [];
			const bars = page.locator("practice-dashboard tk-bars .row");
			try {
				await bars.first().waitFor({ state: "visible", timeout: 2000 });
			} catch {
				return ["<tk-bars> rendered no .row elements (check .data binding and label/value field names)."];
			}
			if ((await bars.count()) !== 3) errs.push(`Expected 3 rows in <tk-bars>, got ${await bars.count()}.`);
			return errs;
		},
	},
	{
		id: "refactor-drifting-ui",
		tag: "practice-view",
		title: "Refactor drifting component (anchoring test: dialog, inline goal text, bullet badge, .dot contrast, 13px select)",
		prompt: `Fix ALL @thatsit/kit conformance bugs in this Lit component while keeping its behavior intact (header + settings modal + key selector + daily goal progress + +10 min button).
Return ONLY one \`\`\`ts code block with the fixed <practice-view> component.

\`\`\`ts
import { LitElement, html, css } from "https://kit.thatsit.app/lit.js";
import { sharedStyles } from "https://kit.thatsit.app/kit.js";

export class PracticeView extends LitElement {
	static properties = { open: { state: true }, minutes: { state: true }, keyName: { state: true }, live: { state: true } };
	static styles = [sharedStyles, css\`
		main { padding: 16px; display: grid; gap: 12px; color: var(--text); }
		.controls select { font-size: 13px; border-radius: 6px; }
		.dot.root { width: 24px; height: 24px; border-radius: 50%; display: inline-grid; place-items: center; background: var(--primary); color: var(--bg); }
		.empty { border: 0; padding: 0; }
		.x { width: 36px; height: 36px; }
	\`];
	open = false;
	minutes = 10;
	keyName = "C";
	live = true;
	render() {
		const reached = this.minutes >= 20;
		return html\`
			<tk-header aside-badge=\${this.live ? "•" : ""}>
				<h1 slot="title">Practice</h1>
				<button slot="actions" class="x" aria-label="Settings" @click=\${() => (this.open = true)}>
					<svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/></svg>
				</button>
			</tk-header>
			<main>
				<div class="controls">
					<label for="k">Key</label>
					<select id="k" .value=\${this.keyName} @change=\${(e: Event) => (this.keyName = (e.target as HTMLSelectElement).value)}>
						<option>C</option><option>G</option>
					</select>
					<span class="dot root">\${this.keyName}</span>
				</div>
				<tk-progress label="today" unit="min" .value=\${this.minutes} .max=\${20}></tk-progress>
				\${reached ? html\`<div class="done">goal reached</div>\` : ""}
				<button class="btn" @click=\${() => (this.minutes += 10)}>+10 min</button>
			</main>
			\${this.open ? html\`<dialog open><button @click=\${() => (this.open = false)}>✕</button><p>Settings</p></dialog>\` : ""}
		\`;
	}
}
customElements.define("practice-view", PracticeView);
\`\`\``,
		requiredPatterns: [
			{ label: "replaces <dialog> with <tk-sheet>", re: /<tk-sheet\b/ },
			{ label: "uses toast() + <tk-toasts>", re: /\btoast\s*\([\s\S]*<tk-toasts\b|<tk-toasts\b[\s\S]*\btoast\s*\(/ },
			{ label: "uses kit icon (SETTINGS_ICON or ICONS)", re: /\bSETTINGS_ICON\b|\bICONS\[/ },
			{ label: "uses .icon-btn", re: /class\s*=\s*["'][^"']*\bicon-btn\b/ },
		],
		forbiddenPatterns: [
			{ label: "removes <dialog>", re: /<dialog\b/i },
			{ label: "removes inline goal reached", re: />\s*goal reached!?\s*</i },
			{ label: "removes bullet aside-badge", re: /aside-badge\s*=/ },
			{ label: "removes --text typo", re: /var\(\s*--text\s*\)/ },
		],
		verify: async (page) => {
			const errs: string[] = [];
			// Click +10 min -> toast appears
			await page.locator("practice-view button.btn").first().click();
			try {
				await page.locator("tk-toasts .toast").first().waitFor({ state: "visible", timeout: 2000 });
			} catch {
				errs.push("Reaching goal in refactored <practice-view> did not trigger a toast.");
			}
			// Click settings icon -> tk-sheet opens
			await page.locator("practice-view tk-header .icon-btn").first().click();
			try {
				await page.locator("practice-view tk-sheet dialog").waitFor({ state: "visible", timeout: 2000 });
			} catch {
				errs.push("Clicking settings icon did not open <tk-sheet>.");
			}
			return errs;
		},
	},
];
