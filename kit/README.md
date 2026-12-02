# @thatsit/kit

Shared building blocks for thatsit.app apps: `sharedStyles` (Lit), `toast()`, viewport tracking, `kit.css` (tokens and page base, imports `@thatsit/theme`) and `theme-init.js`.

`theme-init.js` reads its localStorage key from `data-key` on its script tag and defaults to `thatsit:theme`:

```html
<script src="/theme-init.js" data-key="my-app:theme"></script>
```

At runtime, use `getTheme(key?)`, `setTheme(pref, key?)`, `resolveTheme(pref, prefersDark)`, and `watchTheme(key?)` from `kit.js` to read, change, and keep `<html data-theme>` + `<meta name="theme-color">` in sync (dispatches `tk-theme-change` on `window`).

The API is additive-only: exports, CSS custom properties and published files are never removed or renamed.

## Using the kit by URL

Everything is published at https://kit.thatsit.app/ with `access-control-allow-origin: *`. A page loads the built files directly:

```html
<link rel="stylesheet" href="https://kit.thatsit.app/kit.css">
<script src="https://kit.thatsit.app/theme-init.js" data-key="my-app:theme"></script>
<script type="module">
	import 'https://kit.thatsit.app/kit.js';
</script>
```

- `kit.css` holds the tokens and page base. `theme-init.js` sets the theme before first paint; `data-key` picks its localStorage key.
- `kit.js` imports only `./lit.js`, so a page that also needs Lit should import `https://kit.thatsit.app/lit.js` too. Keep exactly one copy of Lit per page, because two copies break custom-element registration and `instanceof` checks.
- `lit.js` re-exports `lit`, `lit/directives/unsafe-html.js` and `lit/directives/guard.js` only (more directives can be added). The published API surface is exactly what `api.json` lists.
- `kit.d.ts` and `types/` hold the typings, `api.json` lists the public API.

## Shell vs. document pages

`kit.css` only locks the document (no scroll, no bounce, full height) when `<html data-shell>` is set, as pi-web's app shell does. Pages without it scroll normally.

## Side panels

`tk-shell` has two side panels next to the main area. Put content in the `nav` slot for the left panel (page list, navigation) and in the `aside` slot for the right panel (details, context for the current page). Everything else goes in the default slot.

```html
<tk-shell store-key="my-app:panels" aside-label="Details">
	<nav slot="nav">...</nav>
	<section slot="aside">...</section>
	<div>
		<tk-header aside-badge="3">
			<h1 slot="title">Inbox</h1>
		</tk-header>
		...
	</div>
</tk-shell>
```

An empty slot means no panel: no column, no landmark and no header button. Existing apps need no changes, but they look a little different:

- A shell with neither slot filled no longer draws an empty 280px column on desktops or shows a menu button that opens an empty drawer on phones.
- A shell with a nav panel gets a panel button on desktops too, left of the title, so the title moves right. The phone menu button draws a menu icon instead of the ☰ character.
- The phone nav drawer is `min(85vw, 360px)` wide instead of `min(80vw, 360px)`, and its shadow uses `--shadow-color`.

### Breakpoints

- Phone (`max-width: 899px`): both panels are drawers. A drawer slides in over the page, with a dimmed overlay behind it.
- Both panels, 900px to 1199px: navigation is a docked column and details is a drawer.
- Both panels, 1200px and up: both are docked columns.
- Only details, 900px and up: details is a docked column.
- Only navigation, 900px and up: navigation is a docked column, as before.

Docked columns are `--sidebar-w` (280px) and `--aside-w` (300px) wide. Drawers are at most 85vw or 360px wide. While sizing is engaged (`resizable`, `dock-aside`, or an `aside-size` other than `default`), the shell sets the docked aside's width itself, overriding any `--aside-w` the app sets.

### Resizing and sizes

The docked details column can be resized, snapped to a size, forced to dock, and shown as a full-width drawer. This supersedes the side-panels spec's "resizable widths" non-goal.

- `resizable` (attribute, `boolean`, property `resizable`): draws a drag handle on the docked aside's inner (left) edge. Dragging sets the width; double-clicking the handle resets it to 300px. There is no handle on drawers. Leave it off on touch-only devices if you don't want a handle there.
- `aside-size` (attribute, reflected, property `asideSize`): `"default" | "half" | "full"`, default `"default"`. `default` is the dragged width, or 300px. `half` is half the space beside the nav. `full` leaves the main area a 48px strip (override with `--main-strip`) and gives the aside the rest. Dragging sets it back to `default`. The size applies only to a docked column; drawers keep their own width. `aside-size` is the requested size: it stays `"full"` while the aside is hidden or a drawer.
- `aside-full` (attribute, reflected by the shell, `boolean`, read-only): the effective state. It is present exactly while the full size is in effect (the aside is a docked, open column at `aside-size="full"`). Style the 48px strip with `tk-shell[aside-full]`, not `tk-shell[aside-size="full"]`, or a hidden aside would leave the chat collapsed with nothing beside it.
- `dock-aside` (attribute, `boolean`, property `dockAside`): the aside docks from 900px up, even when there is a nav. If the nav, the aside at 300px and the 360px chat floor don't fit side by side, the nav un-docks (becomes a drawer) before the chat narrows.
- `aside-fullscreen` (attribute, `boolean`, property `asideFullscreen`): the details drawer is `100vw` wide instead of `min(85vw, 360px)`.
- `resetAsideWidth()`: method. Clears the dragged width and the stored value; the aside goes back to 300px and `aside-size` to `default`.
- `tk-aside-resize`: event on the shell (bubbles, composed) after a drag ends, and also after a reset (`resetAsideWidth()` or a double-click on the handle), with the default width. `detail` is `{ width: number }`.
- With `store-key` set, the dragged width is saved under `<store-key>:aside-w` (a plain integer string, e.g. `my-app:panels:aside-w`) and restored on load. It is per device.
- Limits: the aside is never narrower than 240px, and the main area always keeps 360px (the chat floor), except in `full`, where it is the 48px strip. A stored width that no longer fits (the window shrank) is clamped live, not overflowed.

### Hiding and showing

On a desktop a docked panel can be hidden with its button in `tk-header`. The header shows a left button when there is a nav panel (a panel icon while docked, a menu icon on phones) and a right button when there is an aside panel. Both set `aria-expanded`.

- `nav-hidden` and `aside-hidden` (attributes, reflected, `boolean`): the panel starts hidden. Set them in markup to make a panel default-hidden.
- `store-key` (attribute, `string`): a localStorage key. When set, the hidden state of both panels is saved there and restored on load, and it overrides `nav-hidden` and `aside-hidden`. Without it nothing is stored. On phones the hidden state has no effect, because panels are drawers there.

### Drawers

- Tapping the overlay or pressing Escape closes the open drawer.
- Opening a drawer moves focus into it. Closing it moves focus back to where it was.
- A closed drawer is inert, so it cannot be tabbed into. While a drawer is open, the rest of the page is inert too.
- The nav drawer closes when you follow a link or the hash changes. The details drawer stays open, because it belongs to the page.
- Resizing so that a drawer would dock closes it.

### Sheets over drawers

A `tk-sheet` opened while a drawer is open stays usable, even if the sheet lives inside the page or the drawer. Escape closes the sheet first and the drawer stays. A second Escape closes the drawer.

### API

`tk-shell`:

- `nav-label`: `string`, default `"Navigation"`. The label of the left landmark.
- `aside-label`: `string`, default `"Details"`. The label of the right landmark.
- `store-key`: `string | null`, default `null`. See above.
- `nav-hidden`, `aside-hidden`: `boolean`, default `false`. See above.
- `navOpen`: `boolean` property. Whether the nav drawer is open. Set it to open or close the drawer.
- `asideOpen`: `boolean` property. Whether the details drawer is open. Set it to open or close the drawer.
- Only one drawer is open at a time: opening one, by property or method, closes the other. Prefer `show`, `hide` and `toggle`, which also work on docked columns.
- `show(panel)`, `hide(panel)`, `toggle(panel)`: methods, where `panel` is `"nav"` or `"aside"`. They show, hide or toggle a docked column, or open or close a drawer. They do nothing for an empty panel.
- `tk-panel-change`: event on the shell (bubbles, composed). `detail` is `{ panel: "nav" | "aside", open: boolean, docked: boolean }`. It fires when a panel opens, closes, docks or undocks, not on first render.

- `tk-show-panel`, `tk-hide-panel`, `tk-toggle-panel`: events the shell listens for. Dispatch them from anywhere inside the shell (`bubbles: true, composed: true`) with `detail` `{ panel: "nav" | "aside" }`. They call `show`, `hide` and `toggle`. An event with a missing or unknown panel is ignored. `tk-open-nav` is accepted too and means `show("nav")`. For example, a hide button in the aside's own top row:

```html
<button onclick="this.dispatchEvent(new CustomEvent('tk-hide-panel', { detail: { panel: 'aside' }, bubbles: true, composed: true }))">Close</button>
```

`tk-header`:

- `menu-label`: `string`, default `"Open menu"`. The label of the left button.
- `aside-label`: `string`, default `"Details"`. The label of the right button.
- `aside-badge`: `string`, default empty. A short text (a count, for example) shown as a badge on the right button.
- `tucked`: `boolean`, as before.
- `panels`: `PanelsState | null` property, set by the enclosing shell. It is `null` outside a shell, where the header keeps its old phone-only menu button.
- `tk-toggle-panel`: event the header sends when a panel button is pressed (see above). `tk-open-nav` is still sent when the nav panel opens.
- `tk-header-connect`: event the header sends when it connects, so the shell can hand it the panel state. `detail` is `{ header }`.

`tk-sheet`:

- `size`: `"sm" | "md" | "lg"`, reflected, default `"md"`. Sets the sheet width (`24rem`, `32rem`, `44rem`) on wide screens.
- `tk-sheet-toggle`: event sent on open and close. `detail` is `{ open: boolean }`. The shell uses it to keep sheets usable over drawers and to give Escape to the sheet first.

`tk-confirm`:

Compact confirmation dialog built on `<tk-sheet size="sm">`:

```html
<tk-confirm heading="Delete board?" action="Delete" cancel="Keep it" danger .open=${this.confirming}
	@tk-confirm=${this.remove} @tk-cancel=${this.cancel}>
	<p>This cannot be undone.</p>
</tk-confirm>
```

- `open`, `heading`, `action` (default `"Confirm"`), `cancel` (default `"Cancel"`), `danger` (applies `.btn.danger`), `busy` (disables buttons and sets `aria-busy="true"` on the action button).
- Events: `tk-confirm` and `tk-cancel` (bubble, composed).

`tk-tabs`:

Accessible tab strip with optional slotted panels (`role="tablist"`/`"tab"`/`"tabpanel"`, roving tabindex, ArrowLeft/ArrowRight/Home/End navigation skipping disabled tabs):

```html
<tk-tabs value="overview" label="Sections" @tk-tab-change=${(e) => (this.tab = e.detail.value)}>
	<button slot="tab" data-tab="overview">Overview</button>
	<button slot="tab" data-tab="history">History</button>
	<div data-panel="overview">...</div>
	<div data-panel="history">...</div>
</tk-tabs>
```

- `value` (reflected), `label` (`aria-label` on the tablist). Event: `tk-tab-change` with `{ value }`.

`tk-tailnet-only`:

Standard card shown when a spark-gateway call rejects with `OffTailnetError`. Attributes: `heading`, `retry-label`; default slot overrides body copy. Dispatches bubbling, composed `retry` event.

### Shared classes & patterns

`sharedStyles` includes:
- Controls: `.btn`, `.btn.ghost`, `.btn.danger`, `.btn[aria-busy="true"]`, `.icon-btn` (36px square; `svg` 20px), `.btn svg` (16px), `.switch`, `.seg`, `.u` (amber link with animated underline), `.u.plain` (`--text-primary` heading/nav link with animated `--primary` underline on hover/focus, also in `kit.css` for plain HTML pages), `.label`, `.badge`, `.dot`, `.status`, `.row-end`, `.sr-only`.
- Native elements: styled `input` (text, number, search, `checkbox`, `radio`, `range`, `:disabled`), `select`, `textarea`, and `<details>` / `<summary>` (rotating chevron).
- Built-in patterns (`patternStyles`, also exported standalone): `.form`, `.card`, `.rows` / `.rows > .row`, `.empty`, `.notice` / `.notice.alert`, `.kv`.

### Stacking order

Header 5, overlay 10, drawers 20. `tk-sheet` (`<dialog>.showModal()`) and `tk-toasts` (`popover="manual"`) render in the browser top layer, so stacked sheets stack in open order above drawers or native dialogs, Escape closes only the topmost sheet, and toasts stay visible above sheets.

### Rules

Never build a panel, drawer, scrim or panel toggle yourself. Use the `nav` and `aside` slots and `tk-header`. Hand-made versions miss the breakpoints, focus handling, Escape and stacking order above.

## Charts

Five small, dependency-free chart elements for dashboards and detail panels: `tk-stat` (with `tk-stats`), `tk-sparkline`, `tk-timeseries`, `tk-bars` and `tk-heatmap`. They size themselves to their container (a 300px aside is the design target) and never overflow it. Live demo: https://kit.thatsit.app/charts.html

Data is always set as a property (`el.data = rows`), never as an attribute. The elements are registered by `kit.js`.

### Stat tiles

`tk-stats` is a two-column grid of `tk-stat` tiles. A tile with `wide` spans both columns and shows its `trend` as a sparkline.

```html
<tk-stats>
	<tk-stat wide label="average" value="34" unit="wpm" change="+5 vs previous 2 weeks" good="up"></tk-stat>
	<tk-stat label="sessions" value="42"></tk-stat>
	<tk-stat label="characters" value="18400"></tk-stat>
</tk-stats>
```

`tk-stat`:

- `label`: `string`. The small caption.
- `value`: `string | number`. Numbers (and numeric strings) are compacted: `18400` shows as `18.4K`. Other strings show as written. `tk-stat` has no `format`: pass a preformatted `value` (for example `"1h 20m"`).
- `unit`: `string`. Shown after the value.
- `change`: `string`. A line under the value, for example `"+5 vs previous 2 weeks"`.
- `good`: `"up" | "down"`. The change line is green (`--success`) or red (`--accent`) only when `change` starts with `+` or `-`/`−` and `good` says which direction is good. Without `good` the line stays neutral, because "up" is not always good.
- `trend`: `number[]` property. Used by the sparkline of a `wide` tile.
- `wide`: `boolean`, reflected. Spans both columns.
- `href`: `string`, reflected. Turns the tile into a clickable link with hover and focus states.
- `hint`: `string`. Adds a tooltip (`title` and `aria-description`) and subtle dotted underline on the label.

`tk-sparkline`:

```html
<tk-sparkline id="spark"></tk-sparkline>
<script>document.getElementById("spark").values = [30, 32, 31, 36, 40];</script>
```

- `values`: `number[]` property. Non-finite values are dropped. It draws one 2px line in `--chart-1` with an end dot, has no axes or text and is hidden from assistive tech (put the number next to it). Default size is 110 x 40; size it with CSS.
- `--tk-chart-surface`: CSS custom property. The color of the ring around the end dot. Set it to the color the chart sits on, e.g. `var(--panel)` inside a card. Default `--bg`. `tk-stat` sets it to `--panel` for its sparkline. `tk-timeseries` uses the same property for its end-dot rings and the goal label halo.

### Shared by tk-timeseries, tk-bars and tk-heatmap

These three share one base, so they behave alike.

- `data`: `object[]` property. The rows.
- `unit`: `string`. Appended to values (`34 wpm`).
- `format`: `(n: number) => string` property. Replaces the default number formatting, and the unit too: with a `format`, `unit` is not appended, so include it in what you return.
- `summary`: `string`. Replaces the generated description (`aria-label`) of the plot.
- `empty`: `string`, default `"No data yet"`. Shown as one quiet line instead of the plot when there is no data.

**Field names.** On `tk-timeseries`, `tk-bars` and `tk-heatmap`, `x`, `y`, `label` and `value` name fields of your rows; they are not display text. If rows exist but no row has the named field, the element logs a console warning (once per data change).

**Readout.** A one-line readout above the plot shows the value under the pointer, the touch point or the keyboard cursor, and a summary when nothing is active. The line has a fixed height, so the layout never jumps. Touch drag scrubs horizontally and still lets the page scroll vertically.

**Event.** `tk-readout` bubbles and is composed. `detail` is a `ReadoutDetail`: `{ index: number | null, datum: unknown }`. `index` is `null` at rest. The datum is `{ day, row }` for `tk-timeseries` (`row` is `null` on a skipped day), the row object for `tk-bars`, and the day's row (or `{ day }`) for `tk-heatmap`.

**Keyboard.** Focus the plot, then: Left and Right step one item, Home and End jump to the first and last, Escape returns to rest (only when something is active, so an enclosing `tk-sheet` can still close). On `tk-heatmap`, Left and Right move a week (columns) and Up and Down move a day (rows). Blur returns to rest.

**Accessibility.** The plot is `role="img"` with a label (your `summary`, or one generated from the data). The same data is also a visually hidden table, so nothing is hover-only or color-only. The readout is announced through an `aria-live="polite"` region, at most once every 400 ms, so scrubbing does not flood a screen reader. Marks keep system colors in forced-colors mode and transitions stop under reduced motion.

### tk-timeseries

A day-by-day line chart with up to four series, an optional band between two series and an optional goal line.

```html
<tk-timeseries id="speed" y="wpm" goal="40" unit="wpm"></tk-timeseries>
<tk-timeseries id="both" band="wpm strokeWpm" band-label="pausing" goal="40" unit="wpm"></tk-timeseries>
<script>
	speed.data = [{ day: "2026-11-08", wpm: 31 }, { day: "2026-11-09", wpm: 36 }];
	both.series = [
		{ y: "wpm", label: "with pauses" },
		{ y: "strokeWpm", label: "typing only", defined: (r) => r.strokeWpm > 0 },
	];
</script>
```

- `x`: `string`, default `"day"`. The row field with the day: a `"YYYY-MM-DD"` string, a `Date` or milliseconds, bucketed to the local day. Don't use `toISOString()` to make day keys, it shifts days in UTC. Spans longer than 3660 days keep the latest 3660 (with a console warning).
- `y`: `string`. Single-series shorthand: the row field to plot.
- `defined`: `(row) => boolean` property. Single-series shorthand for the series' `defined`.
- `series`: `{ y, label, defined? }[]` property. Up to four series; more are ignored with a console warning. When both `series` and `y` are set, `series` wins. Series 1 to 4 use `--chart-1` to `--chart-4`, and every visible series gets an end dot. With two or more series the chart shows an interactive legend (click to toggle a series on/off; the last visible series stays on) and the readout names each visible series.
- `band`: `string`, two field names separated by a space. Washes the area between those two series. The wash uses the color of the first band series.
- `band-label`: `string`. The legend name of the band.
- `goal`: `number`. Draws a goal line. An empty or non-numeric attribute means no goal.
- `goal-label`: `string`, default `"goal"`. The word before the goal value on the line.
- `height`: `number`, default `140`. The plot height in px.

Rules:

- **x is always a calendar day.** Every day between the first and the last row gets its own slot, so a skipped day is a gap in the line, not a bridge. Anything finer than a day is out of scope.
- **Missing values.** `null`, `undefined` and `NaN` are missing and break the line. `0` is a value and is plotted.
- **`defined(row)` is ANDed with "is a finite number".** It can hide points but cannot make a non-number plot. This is for the "0 means not measured" case: keeb's typing-only speed is `0` on a day where strokes were not measured, which should be a gap, not a dive to zero. Use `defined: (r) => r.strokeWpm > 0`. The default hides nothing but missing values.

### tk-bars

A list of labelled bars with an optional goal. Rows keep the data order, and every row has the goal tick at the same x.

```html
<tk-bars id="keys" label="key" value="wpm" goal="40" unit="wpm"></tk-bars>
<tk-bars id="gaps" label="key" value="ms" goal="200" lower unit="ms"></tk-bars>
```

- `label`: `string`, default `"label"`. The row field for the name.
- `value`: `string`, default `"value"`. The row field for the number.
- `goal`: `number`. An empty or non-numeric attribute means no goal. The goal; rows that reach it are `--chart-1`, rows below it are `--chart-2`. Without a goal every bar is `--chart-1`. Status is also written in words (`at goal`, `below goal`) in the readout and the table.
- `lower`: `boolean`. Lower is better (time between keys). Only applies with a `goal`.
- `sort`: `"" | "desc" | "asc"`. Optional numeric sort (missing values always stay at the end). Truncated bar names expose their full text via `title`.

A row whose value is not a finite number has no status: an empty bar, `—` in the readout and table, and it is not counted in "N of M at goal".

A longer bar always means better. With `lower` the scale flips, so the fastest key gets the longest bar, and a value equal to the goal sits exactly on the tick.

### tk-heatmap

A calendar heatmap. Weeks are columns and days are rows.

```html
<tk-heatmap id="practice" x="day" value="minutes" unit="min" weeks="12" legend></tk-heatmap>
```

- `x`: `string`, default `"day"`. The row field with the day: a `"YYYY-MM-DD"` string, a `Date` or milliseconds, bucketed to the local day. Don't use `toISOString()` to make day keys, it shifts days in UTC.
- `value`: `string`, default `"value"`. The row field with the number.
- `weeks`: `number`, default `12`. How many week columns to show at most.
- `end`: `string` (`YYYY-MM-DD`), default today. The last day shown, which is the last cell.
- `legend`: `boolean`. Shows a "less to more" legend.

Weeks start on Monday. Cells shrink to fit but never below 10px; after that the oldest weeks are dropped, so the grid never overflows. Color has five levels (empty, then four), and levels are relative to the maximum of the visible cells, so a quiet window still shows contrast. A day with no row and a day with value `0` look the same, and both read "none". If several rows share a day, the last one wins (aggregate in your app).

### Colors

Series use four tokens from `kit.css`, with light and dark values: `--chart-1` (amber), `--chart-2` (blue), `--chart-3` (teal) and `--chart-4` (plum). They are meant to be used in that order.

- The theme's red (`--accent`) and green (`--success`) are status colors. Never use them for a series, and don't use them for a bar or cell that is not a status.
- `--chart-3` (teal) and `--success` look alike, so don't put them side by side.
- Anything color-coded is also written in words or a table.

All chart text is at least 12px.

## Design system page

https://kit.thatsit.app/ is the design system: every token with its role and both values, type, shape and motion, the shell's breakpoints, buttons, forms (with the switch), feedback, overlays (the shared settings dialog on `tk-sheet` and confirms on `tk-confirm`), lists and cards, tabs (`tk-tabs`), the charts, the icons and the accessibility rules. Each example sits next to its markup; the pattern classes (`.form`, `.card`, `.rows > .row`, `.empty`, `.notice`, `.kv`) ship directly in `sharedStyles` (and standalone as `patternStyles`), so components never copy or re-declare their CSS. The source is `demo/index.html`, written by hand; `demo/charts.html` is the full chart reference.

`tk-progress` shows a single goal bar (`label`, `unit`, `.value`, `.max`). When `value >= max`, the fill turns `--success` and `aria-valuetext` appends `", goal reached"` with zero layout shift; crossing from below `max` to `>= max` dispatches a bubbling, composed `tk-goal-reached` event so apps can announce it via `toast("Goal reached")` instead of inserting text.

`sharedStyles` carries `.switch`: `<button class="switch" role="switch" aria-checked="false" aria-labelledby="…">` is an on/off control that applies at once; the component flips `aria-checked`.

## Icons

Lucide icons (ISC, generated from `lucide-static` via `npm run gen-icons -w kit`) as Lit templates, inline so they follow `currentColor` and carry `aria-hidden`. Import them by name from `kit.js`:

```ts
import { SETTINGS_ICON, TRASH_ICON, PENCIL_ICON, ICONS } from "https://kit.thatsit.app/kit.js";
html`<button class="icon-btn" aria-label="Settings">${SETTINGS_ICON}</button>`; // 20px
html`<button class="btn">${TRASH_ICON} Delete</button>`; // 16px beside the text
ICONS["circle-help"]; // every icon by its Lucide name
```

`.icon-btn svg` is 20px and `.btn svg` 16px; anywhere else set `width` and `height` on the `svg`. The gallery on the design system page lists all of them and copies the import name on tap. An icon that is missing is added here, not pasted into an app: pasted paths have been wrong.

## API policy

The API is additive-only: exports, element tags (`tk-`), events, CSS custom properties and published files are never removed or renamed. `npm run check-api -w kit` fetches `https://kit.thatsit.app/api.json` and fails if the fresh build dropped anything the live kit has. CI runs it before every deploy.

## Publishing

CI (`.github/workflows/kit.yml`) runs on pushes to `master` that touch `kit/`, `theme/` or the workflow: build, test, check-api, then

```sh
npx wrangler@4.149.0 pages deploy kit/dist --project-name thatsit-kit --branch master
```

with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the org secrets. `cf` 1.0.0-beta.14 has `cf pages deploy`, but it is a stub that only prints "Legacy Pages is not supported", so wrangler is used for the upload and nothing else. `cf` handles project creation and the domain.

### One-time setup

```sh
cf auth login
cf pages create --name thatsit-kit --production-branch master
cf pages domains create thatsit-kit --name kit.thatsit.app
```

Add a CNAME `kit` -> `thatsit-kit.pages.dev` in the thatsit.app zone if cf did not. Then create an API token with "Cloudflare Pages: Edit" and store both values as org secrets:

```sh
gh secret set CLOUDFLARE_API_TOKEN --org thats-it-dev --visibility all
gh secret set CLOUDFLARE_ACCOUNT_ID --org thats-it-dev --visibility all
```

Check: `curl -sI https://kit.thatsit.app/kit.css` returns 200 with `access-control-allow-origin: *`.
