# Pebble Emulator Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the Pebble emulator's screen live in pi-web's Preview panel with four working watch buttons, opening by itself the first time a session has a running emulator.

**Architecture:** A Python helper per session (run with the pebble tool's interpreter) serves a page, a Server-Sent Events frame stream fed by QEMU monitor screen dumps, and button endpoints that send `QemuButton` packets through pypkjs. The bridge's `PreviewManager` starts it as a third preview kind, `emulator`, behind `tailscale serve`; a `tool_result` hook on `bash` opens it automatically and carries the preview in the bash result's `details.preview`, which `derivePreview` reads.

**Tech Stack:** TypeScript (bridge, shared, app; `node --test`), Python 3 stdlib + Pillow + libpebble2 (already in the pebble tool's venv; `unittest`), plain HTML/JS page, bash (`tour.sh`).

**Spec:** `docs/superpowers/specs/2026-11-28-emulator-preview-design.md`. Reference spike (do not ship, do not copy its shortcuts): `docs/superpowers/specs/2026-11-28-emulator-preview-spike/`.

## Global Constraints

- Work in the worktree `~/workspace/pi-web/.claude/worktrees/emulator-preview` (branch `feat/emulator-preview`). The live hub runs from the main checkout: never edit or restart there. No push, no deploy, no hub restart: Michael says when.
- Never use `--vnc`. Never start, restart or kill an emulator from pi-web code. Never use `ManagedEmulatorTransport`.
- The helper listens on `127.0.0.1` only. Serve ports stay in 10600–10649.
- Pinned values: click hold **50 ms**; any two button state changes ≥ **100 ms** apart; release ≥ **100 ms** after its push; tap/hold threshold **200 ms**; dim set `{0, 33, 34, 66, 67, 100}`, un-dim factor **2.55**; monitor banner timeout **1 s**, busy retry **2 s**; not-running retry **1 s**; SSE keepalive **10 s**; state file `/tmp/pb-emulator.json`.
- An install (any bash command) must never fail or lose its output because of the preview.
- Platforms with a known shape: `emery` 200×228 rectangular, `gabbro` 260×260 round. Others show the frame as is.
- Page copy, exact: "Emulator is not running", "This emulator is being shown in another session".
- Tests: `npm run test -w shared`, `npm run test -w bridge`, `npm run test -w app`, `npm run typecheck`. Python tests run with the pebble interpreter (Task 2 adds the script).

## Review Focus

1. The state file is missing, empty, half-written JSON, or lists a dead pid (after `pebble kill`): no preview opens, nothing throws, the bash result is returned unchanged. → Task 4 tests.
2. `tour.sh` kills and restarts the emulator while the helper runs (new monitor and pypkjs ports): the helper re-reads the state file on every reconnect and recovers without a restart. → Task 3 tests.
3. A viewer drops mid-stream (tab closed, phone asleep): the viewer count goes down and the monitor is released, so another session can show the emulator. → Task 3 tests.
4. A button is pushed and its release never arrives (page closed mid-hold, lost request): the button must not stay down forever; the helper releases any button held longer than 10 s, and the page releases on `pointercancel` and `pagehide`. → Tasks 2 and 3 tests.
5. A bash command mentions `pebble` but concerns the real watch (`pebble install --phone …`) while an old emulator happens to be alive: a preview opening is acceptable; it must not open twice or block the command. → Task 6 tests.

---

## File Structure

| File | Responsibility |
|---|---|
| `shared/src/preview.ts` | `PreviewKind` gains `"emulator"`; `derivePreview` reads `details.preview` on `bash` results |
| `bridge/emulator/frames.py` | PPM → PNG, dim detection and un-dim |
| `bridge/emulator/presses.py` | Button timing rules (`PressScheduler`) |
| `bridge/emulator/state.py` | Read the pebble tool's state file for one platform |
| `bridge/emulator/server.py` | HTTP server: page, `/frames`, `/click` `/push` `/release`; monitor loop; pypkjs sender |
| `bridge/emulator/page.html`, `gesture.js` | The page; tap/hold logic as a testable module |
| `bridge/emulator/test/*.py` | Python unit tests |
| `bridge/emulator-state.ts` | TS side: live emulators from the state file, trigger test, platform choice |
| `bridge/preview.ts` | `emulator` param and kind; helper spawn |
| `bridge/index.ts` | Tool param, auto-open hook, once-per-session entry |
| `app/src/lib/preview-ui.ts`, `components/pi-preview-panel.ts`, `render/messages.ts` | Panel and card for the new kind |
| `~/workspace/pebble-ui/tools/tour.sh`, `skills/using-pebble-ui/SKILL.md` | Leave the emulator running (separate repo) |

---

### Task 1: `derivePreview` understands emulator previews

**Files:**
- Modify: `shared/src/preview.ts`
- Test: `shared/test/preview.test.ts`

**Interfaces:**
- Produces: `PreviewKind = "dev" | "static" | "pages" | "emulator"`; `BASH_TOOL = "bash"`. A `bash` tool result whose `details.preview` is `{ url: string, label: string, kind: "emulator", … }` yields the same `PreviewState` a `preview` result would, with `kind: "emulator"`.

- [ ] **Step 1: Write the failing tests** in `shared/test/preview.test.ts`. The file builds conversations with `createConversation([user(), result(id, details, extra)])`; add a `bash(id, details, extra)` builder like `result` with `toolName: "bash"`:

```ts
test("a bash result carrying details.preview opens an emulator preview", () => {
	const conv = createConversation([user(), bash("b1", { exitCode: 0, preview: { url: "https://h:10601/", label: "emery emulator", kind: "emulator", port: 10601, platform: "emery" } }, { timestamp: 5 })]);
	assert.deepEqual(derivePreview(conv), { id: "b1", url: "https://h:10601/", label: "emery emulator", kind: "emulator", at: 5 });
});
test("a bash result without details.preview changes nothing", () => { /* preview result p1 then plain bash → state is p1's */ });
test("a later preview stop closes an emulator preview; a later web preview replaces it", () => { /* two asserts */ });
test("an errored bash result with details.preview still opens it", () => { /* isError: true → state set */ });
test("a preview tool result with kind emulator keeps that kind", () => { /* from preview({ emulator }) */ });
test("a live (unfinished-in-messages) bash tool with result.details.preview is read from conv.tools", () => { /* at: 0 */ });
```

- [ ] **Step 2: Run** `npm run test -w shared` — expect the new tests to FAIL.
- [ ] **Step 3: Implement.** In `derivePreview`, accept `toolName === BASH_TOOL` in both loops and pass `details.preview` to `apply`; for bash, do not skip on `isError` (an install under `timeout --logs` ends as an error). `apply` maps `d.kind === "emulator"` to `"emulator"`. Leave `preview`-tool handling otherwise unchanged.
- [ ] **Step 4: Run** `npm run test -w shared && npm run typecheck -w shared` — PASS. (`app` typecheck may now fail on `KIND_LABEL`; Task 7 fixes it.)
- [ ] **Step 5: Commit** `shared: derivePreview reads emulator previews carried by bash results`.

---

### Task 2: Helper logic: frames, presses, state (Python)

**Files:**
- Create: `bridge/emulator/frames.py`, `bridge/emulator/presses.py`, `bridge/emulator/state.py`
- Create: `bridge/emulator/test/test_frames.py`, `test_presses.py`, `test_state.py`
- Create: `bridge/emulator/run-tests.sh`; Modify: `bridge/package.json` (`test` script appends `&& bash emulator/run-tests.sh`)

**Interfaces:**
- Produces:
  - `frames.DIM_VALUES: frozenset[int]`; `frames.is_dim(values: set[int]) -> bool` (true when non-empty beyond `{0}` and a subset of `DIM_VALUES`); `frames.ppm_to_png(raw: bytes) -> bytes` (un-dims when `is_dim`).
  - `presses.BUTTONS = {"back": 1, "up": 2, "select": 4, "down": 8}`; `presses.PressScheduler(send: Callable[[int], None], clock=time.monotonic, sleep=time.sleep)` with `click(name)`, `push(name)`, `release(name)`, `expire()`; constants `CLICK_S = 0.05`, `GAP_S = 0.10`, `MIN_HOLD_S = 0.10`, `MAX_HOLD_S = 10.0`. `send` receives the full bitmask. All methods take one lock. Unknown names raise `KeyError`.
  - `state.STATE_FILE = "/tmp/pb-emulator.json"`; `state.emulator(platform: str, path: str = STATE_FILE) -> dict | None` returning `{"monitor": int, "pypkjs": int, "pid": int}` for the first SDK version under `platform` whose `qemu.pid` is alive, else `None`. Never raises.
  - `run-tests.sh`: finds the interpreter from the shebang of `pebble` on `PATH`, runs `-m unittest discover -s emulator/test` from `bridge/`; prints `skipped: pebble tool not installed` and exits 0 when there is no `pebble`.

- [ ] **Step 1: Write the failing tests.**

```python
# test_frames.py
def test_is_dim(self):
    self.assertTrue(frames.is_dim({0, 100, 33}))
    self.assertTrue(frames.is_dim({67, 34}))
    self.assertFalse(frames.is_dim({0}))            # black screen: nothing to scale
    self.assertFalse(frames.is_dim({0, 85}))        # lit dark colour
    self.assertFalse(frames.is_dim({0, 100, 150}))  # mid-fade
def test_ppm_to_png_undims(self):
    raw = b"P6\n2 1\n255\n" + bytes([100, 0, 0, 67, 67, 33])
    px = list(Image.open(io.BytesIO(frames.ppm_to_png(raw))).convert("RGB").getdata())
    self.assertEqual(px, [(255, 0, 0), (171, 171, 84)])
def test_ppm_to_png_keeps_lit(self):  # (255,0,0),(170,170,85) comes back unchanged

# test_presses.py  — fake clock: sleep(d) advances it and records d; send records (time, mask)
def test_click_is_50ms(self):            # click("up") → sends [(0, 2), (0.05, 0)]
def test_changes_are_100ms_apart(self):  # click("up"); click("up") → second press at ≥ 0.15
def test_release_waits_min_hold(self):   # push("down") at 0, release at 0.02 → release sent at 0.10
def test_two_buttons_mask(self):         # push("up"); push("down") → masks 2 then 10; release("up") → 8
def test_push_twice_is_one_press(self):  # second push of a held button sends nothing
def test_release_unheld_is_noop(self):
def test_expire_releases_after_10s(self):# push at 0; clock 9.9 expire() → nothing; 10.1 → mask 0
def test_unknown_button(self):           # assertRaises(KeyError)

# test_state.py — write temp files; own pid as the live pid, 2**22+1 style dead pid
def test_live(self):      # returns monitor/pypkjs/pid
def test_dead_pid(self):  # None
def test_missing_file(self), test_empty_file(self), test_truncated_json(self), test_other_platform(self):  # None, no raise
```

- [ ] **Step 2: Run** `bash bridge/emulator/run-tests.sh` — FAIL (modules missing).
- [ ] **Step 3: Implement** the three modules. `ppm_to_png` uses Pillow: open, convert RGB, collect the set of values with non-zero histogram counts across bands, `point` with a 2.55 lookup clipped to 255 when dim, save PNG.
- [ ] **Step 4: Run** `npm run test -w bridge` — PASS including the Python suite.
- [ ] **Step 5: Commit** `bridge: emulator helper logic (frames, press timing, state file)`.

---

### Task 3: Helper server and page

**Files:**
- Create: `bridge/emulator/server.py`, `bridge/emulator/page.html`, `bridge/emulator/gesture.js`
- Test: `bridge/emulator/test/test_server.py`, `bridge/test/emulator-gesture.test.ts`

**Interfaces:**
- Consumes: Task 2's `frames`, `presses`, `state`.
- Produces:
  - CLI: `<pebble python> bridge/emulator/server.py --platform <name> --port <n> [--state-file <path>]`, bound to `127.0.0.1`.
  - `GET /` and `HEAD /` → `page.html` (200 whatever the emulator's state). `GET /gesture.js`.
  - `GET /frames` → `text/event-stream`. Events: `event: frame` with `data: <base64 PNG>`; `event: status` with `data: ok | not-running | busy`; comment `: keepalive` every 10 s. A new viewer gets the current status and the last frame at once.
  - `POST /click?b=`, `/push?b=`, `/release?b=` → 204; unknown button or action → 400; emulator not connected → 204 and ignored.
  - `server.make_server(platform, port, state_file, connect_buttons=None) -> ThreadingHTTPServer` for tests; `connect_buttons(pypkjs_port) -> Callable[[int], None]` defaults to the libpebble2 sender.
  - `gesture.js`: `export function createGestures({ post, setTimer = setTimeout, clearTimer = clearTimeout, tapMs = 200 })` → `{ down(name), up(name), cancelAll() }`. `post(action, name)` returns a promise; calls are chained in order.

- [ ] **Step 1: Write the failing server tests** (`test_server.py`). Fixture: a fake QEMU monitor (TCP server that sends `QEMU monitor\r\n(qemu) `, and for each `screendump <path>` line writes the next PPM from a list to `<path>` and answers `(qemu) `; it accepts one client at a time and counts connections), a temp state file pointing at it with this process's pid, and `connect_buttons` replaced by a recorder.

```python
def test_page_and_head(self):                 # GET / 200 text/html; HEAD / 200
def test_frames_stream_sends_changed_frames_only(self):
    # monitor serves A, A, B → client reads status ok, frame(A), frame(B); never two equal frames in a row
def test_no_viewers_no_monitor_connection(self):  # after startup with no /frames client, monitor saw 0 connections
def test_monitor_released_when_last_viewer_leaves(self):
    # open /frames, read one frame, close → within 1 s the fake monitor sees its client disconnect
def test_busy_when_no_banner(self):           # monitor that accepts but sends nothing → status busy within 1.5 s
def test_not_running_then_recovers(self):
    # state file with a dead pid → status not-running; rewrite it with new ports → status ok and a frame, no helper restart
def test_click_reaches_sender(self):          # POST /click?b=select → recorder got masks [4, 0]
def test_bad_button_and_action(self):         # /click?b=home → 400; /poke?b=up → 400
def test_buttons_ignored_when_not_running(self):  # 204, recorder empty
def test_held_button_expires(self):           # MAX_HOLD_S patched to 0.2: push up, no release → recorder ends with 0
```

- [ ] **Step 2: Write the failing gesture tests** (`bridge/test/emulator-gesture.test.ts`, fake timers, `post` recording `[action, name]`):

```ts
test("a touch released before 200 ms is one click", ...)        // down("up"); up("up") at 120 → [["click","up"]]
test("a touch still down at 200 ms is push, then release", ...) // → [["push","up"],["release","up"]]
test("fast taps queue in order and none is dropped", ...)       // 5 taps → 5 clicks
test("down twice without up is one gesture", ...)
test("cancelAll releases a held button and drops a pending tap timer", ...)
test("a post that rejects does not block the next gesture", ...)
```

- [ ] **Step 3: Run both** — FAIL.
- [ ] **Step 4: Implement `server.py`.** One dump thread: while viewers > 0, connect to the monitor from `state.emulator()` (banner within 1 s, else status `busy`, retry in 2 s), loop `screendump /dev/shm/pi-emulator-<pid>.ppm`, skip identical raw frames, encode with `frames.ppm_to_png`, notify viewers. Any error or `state.emulator()` returning `None` → close the socket, status `not-running`, retry in 1 s, re-reading the state file each time. When viewers reach 0, close the monitor socket. Buttons: a `PressScheduler` whose `send` uses the `connect_buttons` sender for the current pypkjs port, reconnecting once on failure; default sender is `PebbleConnection(WebsocketTransport("ws://localhost:<port>/"))` + `pebble_tool.commands.emucontrol.send_data_to_qemu` with `QemuButton(state=mask)`. A watchdog thread calls `scheduler.expire()` every second. Remove the `/dev/shm` file on exit.
- [ ] **Step 5: Implement `gesture.js` and `page.html`.** Page rules, all from the spec: one self-contained file plus `gesture.js`; `<img>` fed from `EventSource("frames")` with `image-rendering: pixelated`, drawn at the largest of 1×/2×/3× that fits beside the buttons (recompute on resize from the frame's natural size); a circular mask when the frame is 260×260; Back left, Up/Select/Down right, each ≥ 56 px tall; under 340 px wide the four buttons sit in one row below the screen; `prefers-color-scheme` light and dark; status text over the last frame with the exact copy from Global Constraints; pointer events → `createGestures` (`pointerdown` → `down`, `pointerup`/`pointerleave`/`pointercancel` → `up`, `pagehide` → `cancelAll`); keys Left/Up/Right/Down → back/up/select/down with the same rule, ignoring key auto-repeat. All URLs relative.
- [ ] **Step 6: Run** `npm run test -w bridge` — PASS.
- [ ] **Step 7: Try it by hand** on the spark: `pebble install --emulator emery ~/workspace/ui-patterns-alloy/build/ui-patterns-alloy.pbw`, start the helper on a free port, `curl -sN 127.0.0.1:<port>/frames | head -c 300` shows `event: status` / `data: ok` and a frame; `curl -X POST "127.0.0.1:<port>/click?b=down"` moves the menu (check with `pebble screenshot --no-open --emulator emery /tmp/x.png`); `pebble ping --emulator emery` still answers. Stop the helper.
- [ ] **Step 8: Commit** `bridge: emulator preview helper server and page`.

---

### Task 4: Emulator state and trigger on the TS side

**Files:**
- Create: `bridge/emulator-state.ts`
- Test: `bridge/test/emulator-state.test.ts`

**Interfaces:**
- Produces:
  - `export const STATE_FILE = "/tmp/pb-emulator.json"`
  - `export interface LiveEmulator { platform: string; pid: number; startedAt: number }`
  - `export function liveEmulators(deps?: { path?: string; isAlive?: (pid: number) => boolean; startedAt?: (pid: number) => number }): LiveEmulator[]` — never throws; `startedAt` defaults to `/proc/<pid>` ctime, 0 when unreadable.
  - `export function mentionsPebble(command: string): boolean` — true when the command has the word `pebble` as a command word or path segment, or `tour.sh`.
  - `export function pickEmulator(command: string, live: LiveEmulator[]): LiveEmulator | null` — a live platform named in the command as `--emulator <p>`, `PEBBLE_EMULATOR=<p>` or a bare word (for `tour.sh . emery …`) wins; otherwise the latest `startedAt`; null when none.

- [ ] **Step 1: Write the failing tests:**

```ts
test("liveEmulators: live, dead pid, two platforms, two SDK versions of one platform", ...)
test("liveEmulators: missing file, empty file, truncated JSON, wrong shape → []", ...)
test("mentionsPebble", () => {
	for (const c of ["pebble install --emulator emery", "cd watch && pebble build && pebble install", "bash pebble-ui/tools/tour.sh . emery shots steps.txt", "timeout 60 pebble install --logs", "PEBBLE_EMULATOR=gabbro ~/.local/bin/pebble install"]) assert.equal(mentionsPebble(c), true, c);
	for (const c of ["npm test", "git log --grep pebbles", "ls", "cat docs/pebbledash.md"]) assert.equal(mentionsPebble(c), false, c);
});
test("pickEmulator: named platform wins over a newer other one; unnamed takes the newest; named-but-dead falls back to the newest live; none → null", ...)
```

- [ ] **Step 2: Run** `npm run test -w bridge` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `bridge: read the pebble tool's emulator state, trigger and platform choice`.

---

### Task 5: `PreviewManager` runs an emulator preview

**Files:**
- Modify: `bridge/preview.ts`
- Test: `bridge/test/preview.test.ts`, `bridge/test/spawn-dev.test.ts`

**Interfaces:**
- Consumes: the helper CLI from Task 3.
- Produces:
  - `PreviewParams.emulator?: string`; `PreviewKind = "dev" | "static" | "emulator"`; `PreviewDetails.platform?: string`.
  - `PreviewDeps.spawnEmulator: (platform: string, port: number, log: string) => DevProcess | null` (null: no pebble tool).
  - `export function pebbleInterpreter(pathEnv?: string): string | null` — the interpreter in the shebang of the first `pebble` on `PATH`.
  - `export function spawnEmulator(platform, port, log): DevProcess | null` — detached, own process group, pgid file like `spawnDev` (share the spawning code: extract a private `spawnDetached(cmd, args, opts, log, port)`).
  - `manager.run({ emulator: "emery" }, …)` → details `{ url: "https://<host>:<port>/", label: "emery emulator", kind: "emulator", port, root: "emulator:emery", platform: "emery" }`.
  - Result text for this kind: `Emulator preview open at <url> (<platform> emulator, live screen and buttons). Michael sees it in pi-web's Preview panel and it follows later installs; no need to call preview again.`

- [ ] **Step 1: Write the failing tests** in `preview.test.ts` with the file's fake deps (add `spawnEmulator` to them):

```ts
test("emulator: spawns the helper on a free local port, claims a serve port, returns kind emulator", ...)
test("emulator: already open for the same platform and still listening → 'already open', no second spawn", ...)
test("emulator: another platform replaces it (old helper killed, its serve entry removed)", ...)
test("emulator: replaces an open dev preview, and a dev preview replaces it", ...)
test("emulator: no pebble tool (spawnEmulator → null) → isError 'The pebble tool is not installed, so there is no emulator to show.'", ...)
test("emulator: helper exits before it answers → error with the log tail, no serve entry left", ...)
test("emulator: killNow kills the helper and removes the serve entry synchronously", ...)
test("emulator: an unknown platform name is passed through (no allow-list)", ...)
```

and in `spawn-dev.test.ts`: `pebbleInterpreter` reads the shebang of a fake `pebble` in a temp `PATH` dir; returns null without one or when the file has no shebang.

- [ ] **Step 2: Run** `npm run test -w bridge` — FAIL.
- [ ] **Step 3: Implement** `runEmulator(platform)` beside `runDev`, through the existing `expose()` (health wait `HEALTH_TIMEOUT_MS`, same kill/onExit wiring as `runDev`); route `params.emulator` in `runNow` before `cwd`; `openText` gains the emulator wording; `statusText` unchanged; `defaultDeps` gets `spawnEmulator`.
- [ ] **Step 4: Run** `npm run test -w bridge && npm run typecheck -w bridge` — PASS.
- [ ] **Step 5: Commit** `bridge: emulator preview kind in PreviewManager`.

---

### Task 6: Tool parameter and auto-open

**Files:**
- Modify: `bridge/index.ts`, `bridge/skills/preview/SKILL.md`
- Test: `bridge/test/preview-tool.test.ts`

**Interfaces:**
- Consumes: `liveEmulators`, `mentionsPebble`, `pickEmulator` (Task 4); `manager.run({ emulator })` (Task 5).
- Produces:
  - `preview` tool parameter `emulator: Type.Optional(Type.String({ description: "A Pebble platform with a running emulator (emery, gabbro): show its live screen and buttons" }))`; tool description gains: `Call it with emulator to show the running Pebble emulator; that opens by itself after the first emulator install of a session.`
  - `export const EMULATOR_AUTO_ENTRY = "pi-web-emulator-auto"` with data `{ platform: string }`.
  - `BridgeOptions.emulators?: () => LiveEmulator[]` (tests inject it).
  - A `tool_result` handler, registered before the `PI_WEB` return, that for `toolName === "bash"` returns `{ content: [...event.content, { type: "text", text }], details: { ...event.details, preview: <PreviewDetails> } }` or `undefined`.
  - Appended text on success: `The <platform> emulator is now live in Michael's Preview panel at <url>. It follows later installs; no need to call preview.` On failure: `(The emulator preview could not be opened: <reason>.)` with `details` untouched.

- [ ] **Step 1: Write the failing tests** (extend `setup` with an `emulators` list and a `toolResult(command, extra?)` helper that runs the `tool_result` handlers and returns the first defined result):

```ts
test("first bash result with a live emulator opens the preview: details.preview set, bash details kept, one line appended, both entries written", async () => {
	// event.details = { exitCode: 0 }; expect r.details.exitCode === 0 and r.details.preview.kind === "emulator"
	// appended deep-equals [[EMULATOR_AUTO_ENTRY, { platform: "emery" }], [PREVIEW_ENTRY, { params: { emulator: "emery" }, at: 1_000_000 }]]
});
test("second install on the same platform returns undefined and opens nothing", ...)
test("a session whose entries already hold the auto entry for emery does not open again (resume)", ...)
test("after preview({ stop: true }) a later install does not reopen", ...)
test("an errored bash result (timeout --logs) still opens", ...)
test("gabbro opens once more when emery was auto-opened before", ...)
test("no live emulator → undefined; command not mentioning pebble → emulators() is never called", ...)
test("PI_SUBAGENT_CHILD → undefined, manager untouched", ...)
test("non-bash tool results → undefined", ...)
test("manager.run returning isError → content has the 'could not be opened' line, details unchanged, no entries", ...)
test("manager.run throwing → same as isError; the handler never throws", ...)
test("emulators() throwing → undefined", ...)
test("pebble install --phone with an old live emulator opens at most once", ...)
test("preview({ emulator: 'emery' }) forwards to the manager and writes PREVIEW_ENTRY; resume reopens it via previewToReopen", ...)
```

- [ ] **Step 2: Run** `npm run test -w bridge` — FAIL.
- [ ] **Step 3: Implement.** "Opened before" = an `EMULATOR_AUTO_ENTRY` for that platform in `ctx.sessionManager.getEntries()` or in an in-memory set for this process (entries appended this turn may not be readable yet). Set `ctx.ui.setStatus(STATUS_KEY, …)` after opening, as the tool does. Wrap the whole handler in try/catch returning `undefined`.
- [ ] **Step 4: Add one sentence to `bridge/skills/preview/SKILL.md`** under "How": `For a Pebble app the emulator opens in the panel by itself after the first emulator install; call preview({ emulator: "emery" }) only to bring it back after it was stopped or replaced.` Check `bridge/test/extension.test.ts` and any skill-text test still pass.
- [ ] **Step 5: Run** `npm run test -w bridge && npm run typecheck -w bridge` — PASS.
- [ ] **Step 6: Commit** `bridge: open the emulator preview on the first emulator install of a session`.

---

### Task 7: Panel and card for the emulator kind

**Files:**
- Modify: `app/src/lib/preview-ui.ts`, `app/src/components/pi-preview-panel.ts`, `app/src/render/messages.ts`
- Test: `app/src/lib/preview-ui.test.ts`, `app/src/render/messages.test.ts`

**Interfaces:**
- Consumes: `PreviewKind` with `"emulator"` (Task 1).
- Produces: `export function hasViewports(kind: PreviewKind): boolean` (false for `"emulator"`, true otherwise) in `preview-ui.ts`.

- [ ] **Step 1: Write the failing tests:** `hasViewports` for all four kinds; `renderPreviewCard({ url, label: "emery emulator", kind: "emulator" })` renders the label and an Open link like the other kinds (follow the existing card tests' assertions).
- [ ] **Step 2: Run** `npm run test -w app` — FAIL.
- [ ] **Step 3: Implement.** Panel: `KIND_LABEL.emulator = "emulator"`; the viewport group renders only when `hasViewports(p.kind)`; `renderFrame` uses `"fit"` when it does not; a bash result that only carries the preview needs no card of its own (the card type's `kind` union just gains `"emulator"` so the Preview tab's phone card renders). Health poll, reload, snap, pop-out stay as they are.
- [ ] **Step 4: Run** `npm run test -w app && npm run typecheck` (repo-wide) — PASS.
- [ ] **Step 5: CSP:** no change. `app/src/lib/csp.ts` has `frame-src https://*.ts.net:*`, which covers the emulator preview's URL.
- [ ] **Step 6: Commit** `app: Preview panel shows the emulator kind without viewport presets`.

---

### Task 8: `tour.sh` leaves the emulator running (pebble-ui repo)

**Files (in `~/workspace/pebble-ui`, on a new branch `tour-keeps-emulator`):**
- Modify: `tools/tour.sh`, `skills/using-pebble-ui/SKILL.md`

- [ ] **Step 1:** Remove the final `pebble kill` line of `tools/tour.sh`. Keep the leading one. Add to the header comment: `The emulator is left running afterwards so the app can be driven by hand (pi-web shows it in the Preview panel); the next tour or pebble kill ends it.`
- [ ] **Step 2:** In `SKILL.md`, in "Verify on the emulator" (around lines 154–200), fix any sentence that says the emulator is gone after a tour, and add: `After a tour the emulator stays up with the app on its last screen; in pi-web Michael sees it live in the Preview panel and can press the buttons himself. The screenshots at a checkpoint stay required.`
- [ ] **Step 3: Verify:** `cd ~/workspace/ui-patterns-alloy && printf 'shot home\nclick down\nshot second\n' > /tmp/steps.txt && bash pebble-ui/tools/tour.sh . emery /tmp/tour-out /tmp/steps.txt` (the submodule path; if the submodule is pinned to an older commit, run the edited script from `~/workspace/pebble-ui/tools/tour.sh` instead). Expected: two `shot` lines, and afterwards `pgrep -f qemu-pebble` prints a pid.
- [ ] **Step 4: Commit** in pebble-ui: `tour.sh: leave the emulator running after a tour`. Do not push; Michael decides.

---

### Task 9: End-to-end check on the spark

No product code. Do not start a second hub and do not touch the live one; drive the bridge pieces directly.

- [ ] **Step 1:** In the worktree, `npm test` and `npm run typecheck` — all green.
- [ ] **Step 2:** Start the helper through the manager from a short Node script in the scratchpad that imports `bridge/preview.ts`, calls `new PreviewManager(defaultDeps(homedir())).run({ emulator: "emery" }, process.cwd(), "e2e")` and prints the result; first run a `tour.sh` tour of ui-patterns-alloy so an emulator is up.
- [ ] **Step 3:** Open the printed URL in a headless Chromium (`node_modules/playwright`) and check, saving screenshots:
  - the screen shows the app at 2× or 3×, bright after 10 s without input;
  - on the PIN Entry screen, 17 fast taps on Up then Select then 13 fast taps on Up read **7** and **3**;
  - holding Up for 1 s advances the digit several times;
  - first frame change after a tap following 5 s of stillness arrives within 150 ms (measure as the spike did: timestamp of the tap vs. the next `frame` event);
  - `pebble screenshot --no-open --emulator emery /tmp/e2e.png` succeeds while the page is open;
  - `pebble kill` → the page shows "Emulator is not running"; a new `pebble install --emulator emery …` → frames return without reloading the page;
  - a second helper on another port, viewed at the same time, shows "This emulator is being shown in another session", and takes over within 3 s of the first page closing.
- [ ] **Step 4:** `run({ stop: true })`; confirm the serve entry is gone (`tailscale serve status`) and the emulator is still running.
- [ ] **Step 5:** Append the results (the measured numbers and any failure) to this plan file under a new heading `## E2E results`, and commit `docs: emulator preview e2e results`.

Deploy (Michael's call, not part of this plan): merge, pull the main checkout, restart the hub, Pages deploy for the app change, then one real pi session on a Pebble app.

## E2E results

Run on the spark, 2026-11-28, emery emulator with ui-patterns-alloy, helper started through `PreviewManager.run({ emulator: "emery" })` (real `tailscale serve` on port 10600), driven by headless Chromium over the tailnet URL.

| Check | Result |
| --- | --- |
| `npm test`, `npm run typecheck` | PASS (all workspaces 0 fail; 554 of 555 bridge tests pass, the rest skipped) |
| Screen at 2x, bright after 10 s idle | PASS (400x456 css for a 200x228 frame; one transient mid-fade frame ~3.5 s after a tap, then bright again) |
| PIN: 17 fast taps Up, Select, 13 fast taps Up | PASS (reads 7 and 3) |
| Hold Up 1 s | PASS (digit 4 became 3, nine increments) |
| Tap to first frame after 5 s still | PASS (5 runs, 114-122 ms from pointerdown, 71-81 ms from pointerup) |
| `pebble screenshot` while the page is open | PASS (0.8 s) |
| `pebble kill` | PASS ("Emulator is not running" within 2 ms of the next poll; frames back 2.0 s after `pebble install`, no reload) |
| Second helper, same emulator | PASS (shows "This emulator is being shown in another session"; takes over 2.07 s after the first page closes) |
| Helper CPU, one page watching | PASS (still screen 0.5%; Progress Bar ~24 frames/s 3.5%; Text Animation 5 frames/5 s 0.5%) |
| Layout | PASS (320 px: four buttons in one row below the 1x screen, no horizontal scroll; 900x700: 2x screen, Back left, Up/Select/Down right) |
| Emulator alive 11+ min after the tour started | PASS (QEMU and pypkjs alive and answering screenshots 11.5 min in, after the tour's 600 s `pebble install --logs` had ended) |
| `run({ stop: true })` | PASS (no 106xx serve entry left, helper gone, emulator still running) |

No failures. The control link did not wedge. The 11-minute check ran before the `pebble kill` check.
