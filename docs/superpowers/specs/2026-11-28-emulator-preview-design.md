# Pebble emulator in the Preview panel

Date: 2026-11-28. Status: design, waiting for Michael's approval.

## Intent

When pi works on a Pebble app, Michael sees the emulator's screen live in
pi-web's Preview panel and can press the watch's four buttons himself, from
the desktop, the iPad or the phone. Today he only sees the screenshots pi
sends at checkpoints, and the emulator itself is invisible to him.

A throwaway spike on the spark (2026-11-28) proved the whole path and Michael
tried it: after three rounds of fixes he called it good. This design carries
the spike's findings; its two files are kept next to this document in
`2026-11-28-emulator-preview-spike/` as reference only, not as code to ship.

## What Michael decided

- The panel shows the live screen **and** clickable Back / Up / Select / Down.
- It opens **by itself the first time pi installs the app to the emulator**
  in a session, and stays live through later installs. Neither he nor pi has
  to remember anything.
- pebble-ui's `tools/tour.sh` **leaves the emulator running** when a tour
  ends, so the app stays up in the panel for him to drive. An idle emulator
  on the spark until the next tour or a manual `pebble kill` is accepted.
- The feel he approved: a tap is one press however long the finger stays
  down, the screen stays at full brightness, and animations play without
  trailing behind.

## Goals

1. A new preview kind, `emulator`, next to `dev` and `static`.
2. Auto-open on the first successful emulator install of a session.
3. Presses from the page behave like presses on a real watch: one tap is one
   click; a long touch is a hold (hold-to-repeat, long-press).
4. First frame after a press within about 100 ms on the tailnet; steady
   frame rate during animations (the spike reached 24 fps).
5. pi's own emulator commands (`pebble install`, `screenshot`, `emu-button`,
   `logs`) keep working unchanged while the panel is open.

## Non-goals

- No change to how pi verifies its work. The screenshot checkpoints in the
  `using-pebble-ui` and `pebble-watchface` skills stay as they are.
- No sensors, battery, time or other `emu-*` controls in the panel.
- No real-watch (Time 2) mirroring.
- No second emulator per session. The pebble tool keeps one emulator per
  platform per machine; two sessions on emery share it and the latest install
  wins. That limit is accepted.
- pi-web never starts or stops an emulator: that stays the pebble tool's.
  Stopping the preview never kills the emulator. (The one change to emulator
  lifetime is in pebble-ui's `tour.sh`, below.)

## Anti-goals

- A tap that registers twice, or as a hold. This was Michael's first
  complaint and the reason for the button design below.
- A panel that makes pi's own commands fail or restarts the emulator.
- Anything that needs `--vnc`. The tool's VNC mode opens ports 5901 and 6080
  on every interface without a password, allows one emulator in total, and
  its stream lags (see findings).

## How it works

### One helper process per session

The bridge starts a small helper for the session's emulator preview, bound to
`127.0.0.1` on a free port, and exposes it through `tailscale serve` on a
port in 10600–10649 exactly like a dev or static preview (same claim,
reconcile, health check, stop, `killNow` and orphan handling in
`bridge/preview.ts`). The helper serves three things from that one port:

- `/` the page: the watch screen and four buttons.
- `/frames` a Server-Sent Events stream; each event is one PNG frame,
  base64. Events are sent only when the picture changed, with a keepalive
  comment every 10 s.
- `POST /click?b=`, `/push?b=`, `/release?b=` with `b` one of `back`, `up`,
  `select`, `down`.

**My call:** the helper is a Python script shipped in `bridge/`, run with the
pebble tool's own interpreter (the one behind the `pebble` executable, which
already has `libpebble2` and Pillow). The spike ran exactly that. The builder
may port it to Node if the button packet framing is verified there, but
Python is the proven path.

### Frames: screen dumps, not VNC

The helper finds the running emulator in the pebble tool's state file
(`/tmp/pb-emulator.json`: per platform and SDK version, the QEMU pid,
monitor port and pypkjs port). It connects to the QEMU monitor port and sends
`screendump <file>` in a loop, reading the PPM from a file under `/dev/shm`.
One dump takes about 41 ms, which sets the frame rate; no extra sleep.

- It dumps only while at least one viewer is connected to `/frames`.
- A frame identical to the previous one is dropped.
- **Dim frames:** when the watch backlight goes out (about 3 s after the last
  press) the emulator multiplies every colour by 100/255. Lit channel values
  are 0, 85, 170, 255; dimmed ones are 0, 33/34, 66/67, 100. A frame whose
  channel values are all in the dimmed set is scaled back by 2.55 before
  encoding. Frames in the short fade between the two states (values in neither
  set) are held back, not shown; if such frames persist for more than 500 ms
  they are shown, so a misread screen can never freeze. (Amended 2026-11-28
  after the end-to-end check saw a grey dip about 3.5 s after each press.)
- This works in the emulator's normal mode (`-display sdl`, which runs
  headless on the spark), so pi's `pebble install --emulator emery` needs no
  flag. Verified 2026-11-28.

### Buttons: the emulator's own button channel

Presses go the way `pebble emu-button` sends them: a `QemuButton` packet with
a bitmask of held buttons, relayed through the emulator's pypkjs websocket.
The helper keeps one connection open and serialises all presses.

- **click:** press, hold **50 ms**, release.
- **push / release:** for holds. A release is applied no sooner than 100 ms
  after its push.
- Any two state changes are at least **100 ms** apart.
- The page decides which it is: a touch released within **200 ms** sends one
  `click`; a touch still down at 200 ms sends `push`, and `release` when the
  finger lifts. Presses queue in order; nothing is dropped.
- Desktop keyboard: Left = Back, Up, Right = Select, Down, with the same
  tap/hold rule. *(my call)*

The helper must connect to the pypkjs port from the state file directly. It
must not use the pebble tool's `ManagedEmulatorTransport`, which starts or
restarts an emulator as a side effect (the spike used it; that was a
shortcut).

Why these numbers: the pebble-ui PIN screen repeats a digit after a button
has been down 100 ms, and menus after 400 ms. A finger tap lasts 80–150 ms,
so passing the finger's own duration through doubles digits. At 50 ms, 54
consecutive clicks on the PIN screen all landed exactly once; at 20 ms the
emulator dropped one in four; at 100 ms it doubled some.

### tour.sh (pebble-ui repo)

`~/workspace/pebble-ui/tools/tour.sh` runs `pebble kill` at the start and at
the end. The final kill goes, by Michael's decision. The leading kill stays
(a tour wants a fresh emulator); the page shows "not running" for those
seconds and recovers. The `using-pebble-ui` skill's text about the tour is
updated where it says the emulator is gone afterwards. This is a second,
small change in a second repo and ships with or before the pi-web change.

### Two sessions, one emulator

The QEMU monitor serves one client at a time; a second connection gets no
banner (checked on the running emulator). pypkjs takes several clients, so
buttons are unaffected. *(my call)*: a helper holds the monitor only while it
has viewers and closes it when the last one leaves. A helper that gets no
banner within 1 s shows "This emulator is being shown in another session"
over a blank screen and retries every 2 s. The spike held the monitor
permanently; do not copy that.

### When the emulator is not there

The helper outlives emulator restarts. If the state file has no live emulator
for the platform, or the monitor or pypkjs connection drops, the page shows
"Emulator is not running" over the last frame, the helper retries every
second, and presses are ignored until it is back. It never starts an
emulator.

### Auto-open

pi rarely types a bare `pebble install`. Its usual loop is
`bash pebble-ui/tools/tour.sh . emery shots steps.txt`, which installs inside
the script and logs to a file; it also uses plain `pebble install` (no
platform, the tool picks the running emulator) and `pebble install --logs`
under `timeout`, which ends as an error result. So the trigger is the
emulator's existence, not the command's wording or outcome. *(my call)*

The bridge listens to pi's `tool_result` events for `bash`. When the command
runs `pebble install` (not `--phone`) or a `tour.sh` script, it reads the
pebble tool's state file after the command. (Narrowed 2026-11-28 by the final
review: any command merely containing the word, like `git log --grep pebble`,
would otherwise let an emulator left over from a tour replace an open web
preview.) If that shows a live emulator (QEMU pid alive) and this
session has not auto-opened one for that platform before, the bridge opens
the emulator preview and returns the result, error or not, with:

- `details` extended (existing bash details kept) with
  `preview: { url, label, kind: "emulator", port, platform }`;
- one line appended to the text: the emulator is now live in Michael's
  Preview panel at `<url>`; it follows later installs; no need to call
  `preview`.

With several live emulators, the platform named in the command wins,
otherwise the most recently started one.

**Once per session per platform** *(my call, from Michael's "the first time
pi installs")*: the auto-open is recorded as a session entry, so it survives
an idle reap and resume. After `preview({ stop: true })`, or after a web
preview replaced the emulator preview, later installs do not take the panel
back; `preview({ emulator })` does. This keeps a repo with both a web app and
a watch app (pi-web itself has `watch/`) from flip-flopping.

`derivePreview` in `shared/src/preview.ts` learns to read `details.preview`
from a bash result the same way it reads a `preview` tool result, so the
panel opens from the conversation and reopens correctly on reload. The bridge
also appends the `pi-web-preview` session entry, so a resumed session reopens
the emulator preview like any other.

If opening fails (no free port, tailscale error), the bash result is returned
untouched apart from one line saying the emulator preview could not be
opened. An install must never fail because of the preview.

Rules that follow from the existing design:

- One preview per session: an emulator preview replaces an open web preview,
  and the other way round.
- A later install to the same platform changes nothing; the stream just shows
  the new app. The first install to another platform (emery ↔ gabbro) opens
  the preview for that platform.
- In a subagent worker (`PI_SUBAGENT_CHILD`) nothing opens: the worker's
  results are not in the conversation Michael sees. *(my call)* For that case
  and for "show me the emulator", the `preview` tool gets one more parameter,
  `emulator: "emery" | "gabbro"`, which opens the same thing explicitly. The
  tool description and `bridge/skills/preview/SKILL.md` each get one sentence
  about it.
- `hasPreview()` in the hub already keeps the idle reaper off a session with
  an open preview; that applies unchanged.

### The page

- The screen is drawn at a whole-number scale with `image-rendering:
  pixelated`: the largest of 1×, 2×, 3× that fits the panel next to the
  buttons. Emery is 200×228; gabbro is 260×260 and gets a round mask.
  *(my call)*
- Back sits left of the screen, Up / Select / Down right of it, in the
  positions of a real Pebble. Buttons are at least 56 px tall. In a panel too
  narrow for that (under about 340 px) the four buttons move below the
  screen in one row. *(my call)*
- Dark and light follow the panel. No kit dependency: the page is one
  self-contained HTML file. *(my call)*
- Phone: unchanged from other previews, a card in the reply that opens the
  page in the in-app browser.

### The panel

For `kind: "emulator"` the Preview tab hides the fit / 390 / 768 viewport
presets (the page sizes itself) and labels the preview with the platform,
for example "emery emulator". Resize handle, snap widths and pop-out stay.
The frame-src CSP already covers the preview port range.

## Constraints

- Serve ports stay in 10600–10649; the helper's local port is any free one.
- The helper listens on 127.0.0.1 only.
- The live hub runs from the main checkout on master: build in a worktree.
- Deploying needs a hub restart and a Pages deploy (shared + app change);
  Michael says when.

## Findings from the spike worth keeping

- VNC is the wrong transport: QEMU's VNC server checks a still screen less
  and less often, so the first frame after a press came 430–770 ms late after
  5 s of stillness, and animations arrived as one or two frames. Screen dumps
  gave 66–75 ms to first frame and a steady 42 ms between frames.
- VNC keystrokes are the wrong input: four quick taps moved a menu five or
  six rows.
- `pebble screenshot` and `pebble emu-button` worked while the helper held
  its pypkjs connection open.
- Unexplained: twice, after several `pebble install` runs in a row, the
  emulator's control link stopped answering (`pebble ping` timed out) while
  the screen kept running; restarting the emulator fixed it. It happened once
  before the button helper existed, so the helper is not the known cause.
  The page's "not running" state does not cover this; if it shows up during
  the build, show "Emulator is not responding" when a press gets no
  transport error but pings fail. Left to the builder to judge.
- `pebble kill` did not stop an emulator left over from an older state file.

## Tests

- Unit: the trigger (command mentions `pebble` or `tour.sh`, state file with
  live, dead and several emulators, platform choice); `derivePreview` with bash-carried previews,
  stops and replacement; dim-frame detection and scaling; the press scheduler
  (50 ms click, 100 ms spacing, min hold) with a fake clock.
- Bridge: auto-open once per session per platform (also across resume, and
  not again after a stop or a web preview), never in a subagent child, bash result
  intact when opening fails, session entry written, reopen on resume.
- Helper: monitor released with the last viewer; busy monitor gives the
  "another session" state.
- End to end on the spark, by hand: run a `tour.sh` tour of
  ui-patterns-alloy, the panel opens during it and the app is still drivable
  after it;
  PIN entry with fast taps gives the digits tapped; hold Up repeats; leave it
  10 s, press, the screen reacts at once and is bright; `pebble screenshot`
  works meanwhile; stop the emulator, the page says so and recovers after the
  next install.

## Left to the builder

- Where the helper file lives in `bridge/` and how the pebble interpreter is
  located (the spike's path was
  `~/.local/share/uv/tools/pebble-tool/bin/python`; resolve it from the
  `pebble` executable rather than hard-coding).
- Exact page styling within the rules above.
- Whether frame PNGs need any size cap (the spike's were 1–3 kB).
- How the helper learns the platform's screen shape beyond emery and gabbro;
  other platforms may simply show the square frame.
