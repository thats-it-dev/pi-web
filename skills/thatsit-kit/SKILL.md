---
name: thatsit-kit
description: Use when creating, editing, styling, or reviewing UI in any thatsit.app app, pi-web/app, or repo using @thatsit/kit or kit.thatsit.app. Defines the exact components, classes, tokens, icons, and accessibility rules for small-model UI accuracy.
---

# @thatsit/kit UI Rules

Single source of truth for `@thatsit/kit` UI. Reference: `https://kit.thatsit.app/` (`~/workspace/pi-web/kit/demo/index.html`).

## 1. Exact Imports, Reactivity & Setup

```ts
import { LitElement, html, css } from "https://kit.thatsit.app/lit.js"; // ONLY Lit exports here; never "lit" in apps
import { sharedStyles, toast, getTheme, setTheme, watchTheme, SETTINGS_ICON } from "https://kit.thatsit.app/kit.js";
// Workspace repos (pi-web/app) import from "lit" and "@thatsit/kit".
```

- **Custom elements self-register on import**: never import `tkHeader`, `tkTabs`, `tkSheet`, `tkShell`, `tkToasts`, etc. Just use `<tk-...>` tags after importing from `kit.js`.
- **Reactive state**: declare EVERY changing field in `static properties = { open: { state: true }, minutes: { state: true } };` (plain class fields will NOT re-render on click!).
- **Styles**: always put `sharedStyles` first: `static styles = [sharedStyles, css\`main { display: grid; gap: 14px; padding: 18px; }\`]`. Always give `<main>` horizontal padding (`18px`) so `.rows` never overflows 390px phones. Never override `createRenderRoot`.
- **Toasts**: mount `<tk-toasts></tk-toasts>` once in your root component.
- **Theme API (exact argument order)**: `getTheme(key?)` → `"system" | "light" | "dark"`; `setTheme(pref, key?)` (pref FIRST, key SECOND); `watchTheme(key?)` (key string only, returns stop fn). Use `"<app>:theme"`, never `"app:theme"`.

## 2. Intent → Component Table

| When you need… | Use | Never |
| --- | --- | --- |
| Transient alert, action result, "goal reached", "copied", "saved", sync error | `toast("msg")` / `toast("msg", "warning" \| "error")` + `<tk-toasts>` | Inserted inline text, temporary banners, `window.alert()` |
| Persistent inline warning, offline/demo callout | `<div class="notice">${INFO_ICON}<p>…</p></div>` or `.notice.alert` + `WARNING_ICON` | Custom `.warn`/`.banner`/`.demo-note`, `toast()` for persistent state |
| Live status or loading state | `<span class="status" aria-live="polite"><span class="dot running"></span> Loading…</span>` | Spinners, `.empty` for loading, dot without words |
| Goal / progress bar | `<tk-progress label="…" unit="…" .value=${v} .max=${m} @tk-goal-reached=${() => toast("Goal reached")}>` | Hand-built progress bar, inserted "goal reached" text |
| Settings modal or dialog | `<tk-sheet heading="Settings" size="sm\|md\|lg" .open=${open} @tk-close=${…}>` + `.form` | Hand-built `<dialog>`, custom backdrop/close button, Save button for instant settings |
| Destructive confirmation | `<tk-confirm heading="Delete X?" action="Delete" cancel="Keep it" danger .open=${open} @tk-confirm=${…} @tk-cancel=${…}>` | `<tk-sheet>` with hand-rolled confirm buttons, `window.confirm()` |
| Tab strip / view switcher | `<tk-tabs .value=${tab} label="…" @tk-tab-change=${…}>` with `slot="tab" data-tab="…"` and `data-panel="…"` | Custom `.tabs` div with `aria-pressed` buttons |
| Top bar / page header | `<tk-header><h1 slot="title">Title</h1><button slot="actions" class="icon-btn" aria-label="…">${SETTINGS_ICON}</button></tk-header>` | Hand-built `.title-row`, raw `☰`, empty/bullet `aside-badge="•"` |
| Side navigation / details panel | `<tk-shell store-key="<app>:panels">` with `slot="nav"` / `slot="aside"` | Hand-built sidebar, drawer, scrim, or panel toggle |
| Instant on/off setting | `<label id="x">Label</label><button class="switch" role="switch" aria-checked=${String(on)} aria-labelledby="x">` | Styled checkbox, binary `off/on` `.seg`, custom `.sw` |
| List of items with actions | `<div class="rows"><div class="row"><div class="text"><span>Title</span><small>Sub</small></div><div class="actions">…</div></div></div>` | Hand-built row list or list of `.card`s |
| Single-subject block / key-values | `.card` and `<dl class="kv"><dt>Key</dt><dd>Val</dd></dl>` | Re-declaring `.card` or `.kv` CSS |
| Empty state (no items yet) | `<div class="empty">${FOLDER_ICON}<strong>No X yet</strong><span>…</span><button class="btn">Add</button></div>` | Reusing `.empty` for captions, spacers, or loading text |
| Off-tailnet gateway error | `<tk-tailnet-only @retry=${…}>` | Hand-built offline error card |
| Numbers, trends, charts | `<tk-stats><tk-stat wide label="…" value="…" unit="…"></tk-stat>…</tk-stats>`, `<tk-sparkline>`, `<tk-timeseries>`, `<tk-bars>`, `<tk-heatmap>` (`.data = rows`; `x`/`y`/`label`/`value` are row field names) | Custom `.stat-grid` wrapper around `<tk-stat>`, hand-built chart SVG/canvas, d3, custom chart colors |
| Icons & icon buttons | `SETTINGS_ICON`, `TRASH_ICON`, `PENCIL_ICON`, `PLUS_ICON`, `X_ICON`, `INFO_ICON`, `WARNING_ICON`, `REFRESH_ICON`, `ICONS[name]` in `.icon-btn` | Pasted `<svg>`/`<path d=...>`, unicode `☰`/`←`/`✕`, custom `.x` |

## 3. Reserved `sharedStyles` Classes (Never Re-declare or Collide)

`sharedStyles` already styles `<details>`/`<summary>`, `input`, `select`, `textarea`, and these classes — **never copy their CSS or reuse their names for unrelated elements**:
`.form`, `.card`, `.rows`, `.row`, `.empty`, `.notice`, `.kv`, `.btn`, `.btn.ghost`, `.btn.danger`, `.btn[aria-busy="true"]`, `.icon-btn`, `.switch`, `.seg`, `.u`, `.u.plain`, `.label`, `.badge`, `.dot`, `.status`, `.row-end`, `.sr-only`.

- Need a custom visual element (e.g. a fretboard note marker)? Use an app-specific name (`.note-marker`) — never `.dot`, `.empty`, or `.card`.
- Omit `aside-badge` on `<tk-header>` unless displaying a real count/label (e.g. `"3"`). Never pass `""` or `"•"`.

## 4. Tokens, Contrast & Accessibility

- **Only kit tokens** (zero hex colors, zero `rgb()`/`rgba()`, zero `font-family` literals, zero `border-radius: Npx`, zero `--tk-*` color tokens, zero invented `--text`/`--font`):
  - Surfaces: `--bg`, `--panel`, `--surface`, `--code-bg`, `--overlay`, `--shadow-color`
  - Text: `--text-primary`, `--text-secondary`, `--text-muted`
  - Borders/lines: `--border-color`, `--line`, `--underline-color`, `--ring`
  - Brand/status: `--primary` (amber), `--secondary`, `--accent` (red error/danger), `--success` (green done)
  - Charts: `--chart-1` .. `--chart-4`, `--tk-chart-surface` (series only; never `--accent`/`--success` for series)
  - Type/shape/layout: `--font-body`, `--font-display`, `--font-mono`, `--font-quote`, `--radius`, `--sidebar-w`, `--aside-w`, `--safe-bottom`, `--tk-toast-bottom`, `--app-top`, `--app-h`
- **Light & dark contrast**: **Never** pair `background: var(--primary)` with `color: var(--bg)` (fails light-mode AA at 1.7:1) and **never** write literal hex colors in app CSS. For high-contrast active chips/markers in both themes, use `background: var(--text-primary); color: var(--bg);` (same as `.seg button.on`) or `.btn`.
- **Targets & text sizes**: `.icon-btn` ≥ 36×36px; `input`/`select`/`textarea` stay ≥ 16px (prevents iOS zoom); all visible text ≥ 12px.
- **Accessibility**: never convey state by color alone; every input/select has a `<label for>`; numbers use `type="number" inputmode="numeric"`; never put `aria-live` on keystroke-updated text.

## 5. Complete Minimal Skeleton & Snippets

```ts
import { LitElement, html, css } from "https://kit.thatsit.app/lit.js";
import { sharedStyles, toast, SETTINGS_ICON } from "https://kit.thatsit.app/kit.js";

export class AppMain extends LitElement {
	static properties = { open: { state: true }, minutes: { state: true }, sound: { state: true } };
	static styles = [sharedStyles, css`main { display: grid; gap: 14px; padding: 18px; }`];
	open = false; minutes = 10; sound = true;

	render() {
		return html`
			<tk-header>
				<h1 slot="title">App</h1>
				<button slot="actions" class="icon-btn" aria-label="Settings" @click=${() => (this.open = true)}>${SETTINGS_ICON}</button>
			</tk-header>
			<main>
				<tk-progress label="today" unit="min" .value=${this.minutes} .max=${20}
					@tk-goal-reached=${() => toast("Daily goal reached")}></tk-progress>
				<button class="btn" @click=${() => (this.minutes += 10)}>+10 min</button>
			</main>
			<tk-sheet heading="Settings" size="sm" .open=${this.open} @tk-close=${() => (this.open = false)}>
				<div class="form">
					<label id="snd">Sound</label>
					<button class="switch" role="switch" aria-checked=${String(this.sound)} aria-labelledby="snd" @click=${() => (this.sound = !this.sound)}></button>
				</div>
			</tk-sheet>
			<tk-toasts></tk-toasts>
		`;
	}
}
customElements.define("app-main", AppMain);
```

```ts
// Destructive confirm + Tabs (no extra CSS needed)
html`
	<tk-confirm heading="Delete item?" action="Delete" cancel="Keep it" danger
		.open=${this.confirming} @tk-confirm=${this.del} @tk-cancel=${() => (this.confirming = false)}>
		<p>This cannot be undone.</p>
	</tk-confirm>
	<tk-tabs .value=${this.tab} label="Sections" @tk-tab-change=${(e: CustomEvent<{ value: string }>) => (this.tab = e.detail.value)}>
		<button slot="tab" data-tab="overview">Overview</button>
		<button slot="tab" data-tab="history">History</button>
		<div data-panel="overview">…</div>
		<div data-panel="history">…</div>
	</tk-tabs>
`;
```

## 6. Wrong → Right

- **Wrong**: `private min = 10;` without `static properties` → **Right**: `static properties = { min: { state: true } };`.
- **Wrong**: `import { tkTabs } from "…/kit.js"` or `setTheme("demo:theme", "dark")` → **Right**: `<tk-tabs>` self-registers; `setTheme("dark", "demo:theme")`.
- **Wrong**: `<p class="done">goal reached</p>` or `<dialog open>` → **Right**: `@tk-goal-reached=${() => toast("Daily goal reached")}` + `<tk-toasts>`, `<tk-sheet>` / `<tk-confirm danger>`.
- **Wrong**: `.dot.root { background: var(--primary); color: var(--bg); }` or `color: #000` → **Right**: `.note-root { background: var(--text-primary); color: var(--bg); }`.
- **Wrong**: `select { font-size: 13px; }`, `color: var(--text);`, `aside-badge="•"` → **Right**: keep 16px `<select>`, `var(--text-primary)`, omit empty/bullet `aside-badge`.
- **Wrong**: `<div class="stat-grid"><tk-stat class="stat-wide">…</tk-stat></div>` → **Right**: wrap `<tk-stat>` tiles in `<tk-stats>` and use the `wide` attribute (`<tk-stat wide …>`).
