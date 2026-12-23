---
name: thatsit-pebble
description: Use when creating, scaffolding, editing, debugging, or verifying a Pebble Alloy watchapp (Moddable JS + Piu + pebble-ui + PKJS/Clay) on emery/gabbro, or when a build hits "memory full", "fxMapArchive failed", "Slot allocation", "Chunk allocation", "stack overflow", or "No contents!".
---

# Pebble Alloy + pebble-ui App Rules

Target **emery** (Pebble Time 2, 200×228 rect) and **gabbro** (Round 2, 260×260 round) only. Widget library: `~/workspace/pebble-ui` (`watch/pebble-ui`).

## 1. Scaffold, Machine Sizes & Manifest

- **`package.json`**: `"projectType": "moddable"`, `"watchapp": { "watchface": false }`, `"targetPlatforms": ["emery"]` (or `["emery", "gabbro"]` — never `aplite`/`basalt`/`chalk`/`diorite`), `"messageKeys": [...]`, `"resources": { "media": [{ "type": "bitmap", "name": "ICON", "file": "images/icon.png" }] }`, `"@rebble/clay"` (never `pebble-clay`).
- **`src/c/mdbl.c`** (ONLY `#include <pebble.h>`, NEVER `#include <moddable.h>` or `APP_INFO`; keep `stack >= 5120`, `slot = 45056`, `chunk = 21504`):
```c
#include <pebble.h>
int main(void) {
  Window *w = window_create(); window_stack_push(w, true);
  moddable_createMachine(&(ModdableCreationRecord){ .recordSize = sizeof(ModdableCreationRecord), .stack = 5120, .slot = 45056, .chunk = 21504 });
  window_destroy(w); return 0;
}
```
- **`src/embeddedjs/manifest.json`** — ALWAYS include `"config": { "creation": { "stack": 5120, "slot": 45056, "chunk": 21504 } }`, ONLY `"$(MODDABLE)/examples/manifest_mod.json"` in `"include"` (NEVER `pebble-ui/manifest.json`), and put `"windows/*": "./windows/*"` + `"*": ["./main"]` **INSIDE `"modules"`** (map every `"pebble-ui/<name>"` to `"../../pebble-ui/modules/<name>"` — always keep `/modules/`, never `./pebble-ui/...` or `../../pebble-ui/<name>`). **Before finishing `manifest.json`, scan every JS file for EVERY `"pebble-ui/*"` string (`import`, `push`, AND `importNow`) and map BOTH the module itself AND its §2 Extra Manifest Deps** (e.g. `pebble-ui/dialogs` AND `pebble-ui/ActionBar`; `pebble-ui/lists`/`subtitles`/`cards` AND `pebble-ui/Menu`; `pebble-ui/PinWindow` AND `pebble-ui/SelectionLayer` + `pebble-ui/StatusBar`; `pebble-ui/BarList` AND `pebble-ui/ProgressLayer` + `pebble-ui/StatusBar`):
```json
{
  "include": ["$(MODDABLE)/examples/manifest_mod.json"],
  "config": { "creation": { "stack": 5120, "slot": 45056, "chunk": 21504 } },
  "modules": {
    "pebble-ui/sdk": "../../pebble-ui/modules/sdk",
    "pebble-ui/View": "../../pebble-ui/modules/View",
    "pebble-ui/WindowStack": "../../pebble-ui/modules/WindowStack",
    "windows/*": "./windows/*",
    "*": ["./main"]
  }
}
```
- **`src/embeddedjs/main.js`**:
```js
import WindowStack from "pebble-ui/WindowStack";
const App = Application.template($ => ({ behavior: new WindowStack }));
export default new App({ View: "windows/home" }, { commandListLength: 1024, displayListLength: 1024, touchCount: 0, pixels: screen.width * 4 });
```

## 2. Intent → Widget, Exports & Manifest Dependencies

Every app maps `pebble-ui/sdk`, `pebble-ui/View`, `pebble-ui/WindowStack`.

| Need | Module & Export | Push / Construct | Extra Manifest Deps |
| --- | --- | --- | --- |
| Menu / 2-line / full cards | `Menu`, `subtitles`, `cards` — default | `push("pebble-ui/subtitles", { items, onSelect })` | `Menu` (for `subtitles`/`cards`) |
| Checkboxes / radio list | `lists` — **named only**: `CheckboxList`, `RadioList` | `push(importNow("pebble-ui/lists").CheckboxList, { items, checked, onSubmit })` | `Menu` |
| Firmware action menu | `ActionMenu` — default | `push("pebble-ui/ActionMenu", { items, background, onSelect })` | *(base only)* |
| Message / choice / config | `dialogs` — **named only**: `MessageDialog`, `ChoiceDialog`, `ConfigDialog` | `push(importNow("pebble-ui/dialogs").MessageDialog, { icon, text })` | `ActionBar` |
| Big numbers / dashboard | `StatsScreen` — default (`LECO` named) | `super({ center, sub, corners, title, background, color })` | *(base only)* |
| Multi-row number adjuster | `AdjustWindow` — default | `push("pebble-ui/AdjustWindow", { title, rows, onComplete })` | `SelectionLayer` |
| PIN digit entry | `PinWindow` — default | `push("pebble-ui/PinWindow", { numCells, onComplete })` | `SelectionLayer`, `StatusBar` |
| Centered text + status | `InfoScreen` — default | `push("pebble-ui/InfoScreen", { background, lines, status })` | *(base only)* |
| Titled horizontal bars | `BarList` — default | `push("pebble-ui/BarList", { title, rows, statusBar: true })` | `ProgressLayer`, `StatusBar` |
| Bars / Long-press / Custom | `StatusBar`, `ActionBar`, `ProgressLayer`, `LongPress`, `View` | `ActionBar({ background, up, select, down })` (LAST in `contents`; import `ACTION_BAR_WIDTH` from `"pebble-ui/sdk"`, NOT `ActionBar`) | *(self / View)* |

- **Lazy loading**: push secondary screens by module name (`push("pebble-ui/ActionMenu", ...)`) or `importNow("pebble-ui/dialogs").MessageDialog` inside button/select handlers — never static-import secondary screens at top of `home.js`.
- **Subclassing `Menu`/`StatsScreen`/`InfoScreen` as home**: ALWAYS define `constructor() { super({ ...options }); }` (`WindowStack` passes `undefined` to home). These built-in views already supply their own `Template` — **never** write `Menu.template`, `Menu.Row`, or override `get Template()` when subclassing them! For `Menu`/`subtitles`/`cards`, ONLY pass `{ items: [{ title: "..." }, ...], onSelect(index, item) }` to `super(...)` (do NOT override `Menu.Behavior`). For custom button handling on `View`/`StatsScreen`/`InfoScreen`, put `onPressSelect`/`Up`/`Down`/`Back` on a **`Behavior` subclass** (`class MyBeh extends StatsScreen.Behavior { onPressSelect(c) { ...; return true; } }` + `static get Behavior() { return MyBeh }`), **NEVER** directly on the `View`/`StatsScreen` class!
- **Never** `push("pebble-ui/dialogs", ...)` or `push("pebble-ui/lists", ...)` (named exports only). **Never** `importNow(...)` inside a Piu `Template` (`No contents!`).

## 3. Piu Globals, Colors, Timers, Port & Heap Safety

- **Piu globals (NEVER import)**: `Application`, `Container`, `Column`, `Row`, `Content`, `Label`, `Text`, `Port`, `RoundRect`, `Skin`, `Style`, `Texture`, `Behavior` are built-in globals — never import them from `pebble-ui/sdk`!
- **10-color `sdk` palette**: `pebble-ui/sdk`'s `GColor` has ONLY `Clear`, `Black`, `DarkGray`, `LightGray`, `White`, `Red`, `DarkCandyAppleRed`, `Yellow`, `JaegerGreen`, `BlueMoon`. `GColor.Blue`/`Orange`/`Purple`/`Green`/`IslamicGreen` are **`undefined`** there and throw `pebble-ui: <opt> is undefined`! Use 6-digit hex (`"#AA00AA"`, `"#FF5500"`, snapped to `00/55/AA/FF`) or map `pebble-ui/colors` (2 kB). Always pass `background` to `ActionMenu` and `StatsScreen`.
- **Watch timers (`import Timer from "timer"`, `import Time from "time"`)**: Moddable XS has **no `setInterval`/`setTimeout`** on the watch! Start `this.view.timer = Timer.repeat(fn, ms)` in `onDisplaying`/`onDisplayed`, and ALWAYS clear in `onUndisplaying(c)` (`Timer.clear(this.view.timer); this.view.timer = undefined; super.onUndisplaying(c);`). `Time.ticks` is a **property** (ms), NEVER a function (`Time.ticks`, not `Time.ticks()`).
- **Vibration (`import Vibes from "pebble/vibes"`)**: Supplied directly by the Pebble platform system mod — **NEVER** map `"pebble/vibes"` in `manifest.json` `"modules"` or `"include"` (resolving the SDK's `vibes` dir pulls in `vibes.c` and fails with `### Error: mod cannot contain native code`). Use `Vibes.doublePulse()` / `shortPulse()` / `longPulse()` (avoid `Vibes.pattern([...])` — the SDK wrapper declares no parameters).
- **`View.Behavior` extensibility (`TypeError: set <prop>: not extensible`)**: Declare all mutable window state on the `View` subclass in `constructor(data)` (`this.left = ...; this.timer = undefined;`) and read/mutate via `this.view.<prop>` inside `Behavior` handlers rather than assigning new properties onto `this` (`Behavior`) at runtime.
- **No Style or Bitmap leaks**: cache `textLayerStyle(font, color, align)` in a module map (`styles[k] ??= textLayerStyle(...)`) and mutate `.string` in place — NEVER allocate `new Style`/`textLayerStyle`/`StatusBar` inside a tick/update handler. Call `bitmapSkin(id)` per window instance, NEVER at module scope.
- **Port drawing**: attach a `Behavior` (`Port($, { left, right, top, height, Behavior: MyPortBehavior })`) and draw inside `onDraw(port, x, y, w, h)` using `port.fillColor(color, x, y, w, h)` with **`port.width` and `port.height`** (never `class extends Port`, never `port.drawRect`). A `Port`'s `Behavior` has **no `this.view`** — pass draw state via `port.<prop>` (updated by `View.Behavior` before calling `port.invalidate()`).
- **Behavior signatures & Templates**: every custom `Container.template($ => ({ ... }))` takes a **single arrow function** (never `Container.template($, { ... })`) and **MUST** include `Behavior: $.constructor.Behavior` (without it, `onDisplaying` and button handlers never fire). Every `View.Behavior` handler receives **`(container)`** as its first parameter (`onDisplaying(c)`, `onPressUp(c)`, `onPressDown(c)`, `onPressSelect(c)`, `onPressBack(c)`) — access children via `c.content(i)` / `c.first` / `c.last`, never `this._content`! Return `true` to consume (`onPressBack` auto-pops unless consumed). Use `new $.Item(...)`, never `$.Item(...)`.

## 4. Watch ↔ Phone (AppMessage & PKJS)

- **Watch (`pebble/message`)**: keep `KEYS` in exact `package.json` `pebble.messageKeys` order; size buffers (`input: 1024, output: 512`); queue outbound `Map`s until `onWritable`; hold/coalesce inbound dicts during window slides (`onTransitionEnded`).
- **Phone (`src/pkjs/`)**: ES5/CommonJS (`var Clay = require("@rebble/clay"); var clay = new Clay(config);` — never `Clay.config(...)`). Watch holds **one unread dict**: send ONE `Pebble.sendAppMessage` at a time via a serialized queue waiting for ACK + ~100 ms `setTimeout` gap before next send.

## 5. Memory Budget, Emulator Preview & Checkpoints

- **Emulator code ceiling**: `build/mods/emery/mc.xsa` ≤ **42,100 B** (watch hardware maps from flash, +~40 kB). Check after every build: `bash pebble-ui/tools/sizes.sh .`. Over ceiling → stop, report size + top modules + 4 options (watch install, single-screen manifest, cut app code, split app).
- **Crashes**: `memory full` → `mdbl.c` sizes; `fxMapArchive failed` → over 42,100 B; `Slot allocation` → lazy-load screens; `Chunk allocation` → cache Styles, `Label` not `Text`; `stack overflow` → `stack >= 5120`.
- **Verify**: `pebble build` → `bash pebble-ui/tools/tour.sh . emery shots steps.txt` (keeps emulator alive for pi-web Preview panel, auto-opens on first install) → check `shots/log.txt` & `describe.py`. Wait 3 s for animated screens.
- **Checkpoints**: `show_image` per frame with 1-line caption, report changes + `sizes.sh` margin, ask `"Want me to install it on your watch over the developer connection?"` (if yes, `pebble-phone-dev-connection` skill with `timeout` + `--phone $IP`).

## 6. Canonical Minimal Pattern

```js
// src/embeddedjs/windows/home.js — custom View: cached Styles, Timer.repeat/clear, Port.fillColor, (container) handlers
import { GColor, FONT_KEY, textLayerStyle, solidSkin } from "pebble-ui/sdk";
import { StatusBar } from "pebble-ui/StatusBar";
import Timer from "timer";
import View from "pebble-ui/View";
import WindowStack from "pebble-ui/WindowStack";

const styles = {};
const st = (font, color) => (styles[font + color] ??= textLayerStyle(font, color, "center"));

class BarBehavior extends Behavior {
	onDraw(port) {
		port.fillColor(GColor.DarkGray, 0, 0, port.width, port.height);
		port.fillColor(GColor.BlueMoon, 0, 0, Math.round(port.width * (port.pct ?? 50) / 100), port.height);
	}
}

class HomeBehavior extends View.Behavior {
	onDisplaying(c) {
		this.view.sec = 60;
		this.view.timer = Timer.repeat(() => { if (this.view.sec > 0) this.view.sec -= 1; c.content(1).string = String(this.view.sec); }, 1000);
	}
	onUndisplaying(c) { if (this.view.timer !== undefined) Timer.clear(this.view.timer); this.view.timer = undefined; super.onUndisplaying(c); }
	onPressUp(c) { this.view.sec += 10; c.content(1).string = String(this.view.sec); c.content(2).pct = Math.min(100, this.view.sec); c.content(2).invalidate(); return true; }
	onPressSelect(c) {
		WindowStack.current.push("pebble-ui/ActionMenu", { items: ["Reset"], background: GColor.JaegerGreen, onSelect: () => { this.view.sec = 60; c.content(1).string = "60"; } });
		return true;
	}
}

const HomeScreen = Container.template($ => ({
	skin: solidSkin(GColor.Black), Behavior: $.constructor.Behavior,
	contents: [
		StatusBar({ color: GColor.White }),
		Label($, { left: 0, right: 0, top: 76, height: 34, style: st(FONT_KEY.GOTHIC_28_BOLD, GColor.White), string: "60" }),
		Port($, { left: 16, right: 16, top: 130, height: 12, Behavior: BarBehavior }),
	],
}));

export default class HomeView extends View { constructor(d) { super(d); this.sec = 60; this.timer = undefined; } static get Behavior() { return HomeBehavior } get Template() { return HomeScreen } }
```

## 7. Wrong → Right

- **Wrong**: `#include <moddable.h>` or `APP_INFO` in `mdbl.c` → **Right**: `#include <pebble.h>` + `moddable_createMachine` (5120/45056/21504).
- **Wrong**: `manifest.json` missing `config.creation`, `"windows/*"` outside `"modules"`, or omitting `importNow`/`push` widgets (like `dialogs` + `ActionBar`) → **Right**: include `config.creation` AND map every used `pebble-ui/*` module + its §2 deps AND `"windows/*": "./windows/*"` inside `"modules"`.
- **Wrong**: `onPressSelect()` placed directly on `class Home extends StatsScreen` → **Right**: put `onPressSelect(c)` on `class HomeBehavior extends StatsScreen.Behavior` with `static get Behavior() { return HomeBehavior }`.
- **Wrong**: `import { Port, Container } from "pebble-ui/sdk"`, `class X extends Port`, `port.drawRect(...)`, or `this._content` → **Right**: Piu classes are globals; `Port($, { Behavior })` + `port.fillColor(...)`; use `container` arg of `onPressUp(c)`.
- **Wrong**: `GColor.Purple`/`Orange`/`Blue` from `pebble-ui/sdk` → **Right**: hex `"#AA00AA"`/`"#FF5500"` or `pebble-ui/colors`.
- **Wrong**: `setInterval`, un-cleared `Timer.repeat`, or `textLayerStyle` inside tick → **Right**: `Timer.repeat` + `Timer.clear` in `onUndisplaying` + cached Styles.
- **Wrong**: `push("pebble-ui/dialogs", ...)` or `importNow` in `Template` → **Right**: `push(importNow("pebble-ui/dialogs").MessageDialog, ...)` in handler.
- **Wrong**: module-scope `bitmapSkin(1)`, `pebble-clay`, or parallel `Pebble.sendAppMessage` loop → **Right**: per-window `bitmapSkin(1)`, `@rebble/clay`, serialized PKJS queue with 100 ms post-ACK gap.
- **Wrong**: mapping `"pebble/vibes"` in `manifest.json`, `Vibes.pattern([...])`, or `Time.ticks()` → **Right**: bare `import Vibes from "pebble/vibes"` with no manifest entry + `Vibes.doublePulse()`, and `Time.ticks` (property, not function).
- **Wrong**: adding new fields onto `this` inside `View.Behavior` (`TypeError: set <prop>: not extensible`) → **Right**: pre-declare mutable fields on `View` in `constructor(data)` and mutate `this.view.<prop>`.
