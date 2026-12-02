---
name: thatsit-app
description: Use when Michael asks to build, deploy or change a small web app or PWA on thatsit.app or at <name>.thatsit.app ("build me an app that...", "make a little tool for...", "change X in the <name> app"). Creates the repo from the template, ships the first version, and turns later changes into a PR with a preview link.
---

# thatsit.app apps

Every app is a public repo `thats-it-dev/<name>` made from the app template, checked out at `~/workspace/apps/<name>`,
served at `https://<name>.thatsit.app`. All GitHub and Cloudflare work goes through one CLI; never run `gh repo create`, `cf` or `wrangler` yourself.

The CLI prints progress, then `RESULT {...json...}`. Exit 0: done; 1: failed (reason on stderr and in `RESULT`); 2: usage error. `pr` and `gateway-pr` push and return in seconds. `pr-wait`, `gateway-pr-wait` and `ship` wait for CI
(20 minutes or more): run them only with the `bg_bash` tool (`command` = the whole line), then end your turn.
When it exits, a `bg-bash-done` message arrives: first line `bg_bash job <id> exited <code>`, then `RESULT`.
No bash timeout on any of these (the guard blocks timeouts, `git push`, CI polling and merges; a block says what to run instead). Copy URLs from `RESULT` exactly; never guess a URL. Each bash call starts in the session folder, so a `cd` does not carry over:
start every app command with `cd ~/workspace/apps/<name> &&` and edit files by full path.
Mockups and prototypes before code: write the HTML in the folder `preview({})` returns, then `preview({ dir })`; Michael sees it in pi-web.

## New app

1. **Name.** Pick a short name: lowercase letters, digits and `-`, starting with a letter, not
   ending with `-`, at most 30 characters. Never use `pi`, `kit`, `www`, `app`, `api`, `mail`
   or `app-template`. Ask Michael in one line, then stop and wait for his answer:
   `I'll call it <name>, at https://<name>.thatsit.app. OK?`
2. **Check.** Run `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts check <name>`.
   If exit 1 says `invalid name`, `reserved name` or `... exists`, pick another name, back to step 1.
   Any other exit 1 (for example `gh ... failed` or `cf ... failed`): stop and tell Michael, quoting stderr.
3. **Create.** Run:
   `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts new <name> --title "<Title>" --description "<one sentence>"`
   Add `--color "#RRGGBB"` only if Michael asked for an icon color (the only allowed hex color). On success `RESULT` has `dir` and `url`. On exit 1, see "When something fails".
4. **Write the app** in `~/workspace/apps/<name>`. First read its `AGENTS.md` and follow it. Then:
   - Replace `docs/spec.md` with the spec from Michael's request, before any code (AGENTS.md says how).
   - Remove `data-shell` from the `<html>` tag in `~/workspace/apps/<name>/index.html` (only an app with several pages and a menu keeps it and the shell).
   - Replace all of `~/workspace/apps/<name>/src/app-main.ts` (start from the skeleton below). Extra modules go in new files under `src/`; unit tests for plain logic go in `test/`.
   - Run `cd ~/workspace/apps/<name> && rm e2e/starter.spec.ts`. Keep `e2e/app.spec.ts`.
   - Add `~/workspace/apps/<name>/e2e/<name>.spec.ts` that tests the app's main behavior (example below).
5. **Test.** Run `cd ~/workspace/apps/<name> && npm run verify`; fix and rerun until it passes.
   Then **look**: run `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts screenshot ~/workspace/apps/<name>` in bash (phone size, dark; `--scheme light`, `--path /route` for another screen, `--click '<css selector>'` to open the dialog, menu or tab the change lives in before the picture is taken, `--upload <file>` to load a file Michael's request names through the app's file input (`--into '<selector>'` when it is not `input[type=file]`; `--click` first if the input lives in a dialog, which is closed again before the picture), `--show '<css selector>'` to scroll a section that sits below the fold of a dialog or a long page into the picture). The picture comes back in the result with `docs/spec.md` and the pictures Michael sent: compare them and write down what differs (elements missing or extra, order and side, colours by role, labels and numbers; colours and borders present, nothing overlapping or shifted, every control there). A difference goes back to the worker; verify, look again. The guard blocks `ship` and `pr` until the current screen was looked at. Then let Michael look: call `preview({ cwd: "~/workspace/apps/<name>" })`, ask him in one line whether it looks right, and end your turn. Edits live-reload in it; fix what he asks, verify, look again. Go on to Commit when he says it's good or waves it off.
6. **Commit.** `cd ~/workspace/apps/<name> && git add -A && git commit -m "First version of <name>"`
7. **Ship.** Run `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts ship ~/workspace/apps/<name>` with `bg_bash`. Tell Michael it is deploying, then end your turn.
8. **Reply.** When `bg-bash-done` arrives: `exited 0` means give Michael the `url` from `RESULT`; anything else, see "When something fails". If `"pending":true`, it is a pages.dev link: say
   `https://<name>.thatsit.app` will work once the custom domain finishes validating.

If `ship` says `is already shipped`, use **Change**. Spark data: see **Needs spark data**.

## Change an existing app

1. `cd ~/workspace/apps/<name> && git switch main && git pull`, then read `AGENTS.md` there if it exists and follow it.
2. `cd ~/workspace/apps/<name> && git switch -c <short-branch>` (e.g. `dark-mode-toggle`). Create the branch (step 2) before editing any file.
3. Edit by full path. Behaviour changes go in `docs/spec.md` too; add or update e2e tests. Run
   `cd ~/workspace/apps/<name> && npm run verify` until green (no `verify` script: `npm run typecheck && npm test && npm run e2e`).
4. **Look, show, then review.** Once verify is green and the change touches `src/` or `index.html`, run the `screenshot` command (New app, step 5) and compare the picture with the spec and Michael's pictures before anything else; a change inside a dialog or menu is pictured with `--click`, and one below the fold with `--show`, never passed as "not visible" or "below the fold"; a change that reads a file Michael named is pictured with that file loaded (`--upload`), never with the shipped content. A difference goes back to the worker, not to the reviewer. Then open the live preview for Michael (`preview({ cwd: "~/workspace/apps/<name>" })`), ask him in one line whether it looks right, and end your turn; continue with the review once he has looked or waved it off. Then call `subagent` with agent `reviewer` and a task naming the request,
   `docs/spec.md` and `~/workspace/apps/<name>` (plus a file of sampled output, first, middle and last stage, if the app generates content or changes with progress). Don't write a diff: the guard writes it, covering only what changed since the last review, and sets the reviewer's scope and budget. Fix what you confirm, rerun verify, commit (`git add -A && git commit -m "<what changed>"`).
5. Only after Michael has seen the live preview (or said to skip it). Run `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts pr ~/workspace/apps/<name> --title "<short title>" --body "<what and why; spec changes; review findings fixed and rejected>"` in bash (no timeout).
6. Run `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts pr-wait ~/workspace/apps/<name>` with `bg_bash`. Then end your turn with a reply: the `pr` link from `RESULT`, CI is still running, the preview link follows.
7. When `bg-bash-done` arrives: `exited 0` means mark every to-do completed or deleted and reply with the `pr` and `preview` URLs from `RESULT` (and `gatewayPreview` if present); anything else means fix the cause, commit, rerun the same `pr` command (same `--title`, `--body`, `--gateway-pr`; add `--force true` only if you rebased or amended the branch after it was pushed), then `pr-wait` with `bg_bash`. Michael merges.

## Bring an app up to the template

On a branch (Change steps 1-2): `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts sync-template ~/workspace/apps/<name>`.
It copies AGENTS.md, guardrail test, CI, scripts and knip; never copy or reflow those yourself. Commit. On
`"guardrails":"fail"` fix what stderr lists, rerunning `npm run guardrails` (seconds), then Change steps 3-7.

## Needs spark data

Only for an app that reads the spark (models, GPU, pi sessions) or keeps data there (tailnet only). Read "Spark gateway" in `~/.pi/agent/skills/thatsit-app/README.md` first.
- App: set `"gateway": true` in `app.config.json`, use `kv` / `system` from `src/gateway.ts`,
  render `<tk-tailnet-only>` on `OffTailnetError`, stub the gateway in e2e with `page.route`.
- Gateway checkout `~/workspace/apps/spark-gateway`, before the app's `ship` or `pr`:
  `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts gateway-checkout`
  `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts gateway-register <name>` (if not in `apps.json`; makes a branch)
  Only if `/system/models|gpu|sessions` and the store are not enough: on a branch, write `apps/<name>/routes.ts` + `routes.test.ts` per that repo's `apps/README.md`, commit. Then:
  `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts gateway-pr ~/workspace/apps/spark-gateway --title "..." --body "..."` (bash, no timeout; prints `number`)
  `node ~/.pi/agent/skills/thatsit-app/scripts/thatsit-app.ts gateway-pr-wait ~/workspace/apps/spark-gateway` with `bg_bash`, end your turn; on `exited 0` continue with the app's `pr`.
  If you committed nothing in the gateway checkout (app already registered, no custom routes), skip gateway-pr and --gateway-pr.
- For an app change, add `--gateway-pr <N>` (`number` from `gateway-pr`) to the app's `pr`, then `pr-wait` as in Change. Reply
  with every `pr` and `preview` URL from the `RESULT`s and tell Michael to merge the gateway PR before
  the app PR. Never edit the gateway's `src/`, never merge, never touch `~/.local/share/spark-gateway`.

## Skeleton: single-page `src/app-main.ts`

```ts
import { LitElement, html, css } from "https://kit.thatsit.app/lit.js";
import { sharedStyles, toast } from "https://kit.thatsit.app/kit.js";

export class AppMain extends LitElement {
	static properties = { count: { state: true } };
	// Layout only here: no colors, fonts or border-radius. Never override createRenderRoot.
	static styles = [sharedStyles, css`
		main { display: grid; gap: 14px; padding: 18px; max-width: 40rem; margin: 0 auto; }
	`];
	count = 0;
	render() {
		return html`
			<main>
				<h1>${__APP_TITLE__}</h1>
				<p><span class="label">count</span> ${this.count}</p>
				<button class="btn" @click=${() => this.count++}>Add one</button>
				<button class="btn ghost" @click=${() => { this.count = 0; toast("Reset"); }}>Reset</button>
			</main>
			<tk-toasts></tk-toasts>
		`;
	}
}
customElements.define("app-main", AppMain);
```

## Example `e2e/<name>.spec.ts`

```ts
import { expect, test } from "./csp.ts";

test("add one increases the count", async ({ page }) => {
	await page.goto("/");
	await page.locator(".btn", { hasText: "Add one" }).click();
	await expect(page.locator("main")).toContainText("count 1");
});
```

## Style rules

- Import Lit only from `https://kit.thatsit.app/lit.js` and the kit only from `https://kit.thatsit.app/kit.js`. Never `from "lit"`.
  The design system is https://kit.thatsit.app/ (local copy at `~/workspace/pi-web/kit/demo/index.html`): pi-guard automatically hands over matching kit patterns when you edit a UI file — no web fetch needed; read the local file only if you need another pattern.
- Use only kit components: `tk-sheet` (`heading`, `.open`, `@tk-close`; settings dialogs and confirms are a sheet with the page's `.form` pattern), `tk-toasts` (shows
  `toast("msg")`), `tk-shell` + `tk-header` for nav apps (`nav` and `aside` slots are the side panels, never hand-built; kit README "Side panels"), `tk-progress` for a goal bar, plus the template's `tk-tailnet-only` (`src/tailnet-only.ts`) for gateway apps. Numbers and charts: `tk-stats`/`tk-stat`, `tk-sparkline`, `tk-timeseries`, `tk-bars`, `tk-heatmap` (kit README "Charts"; rows go in `.data`, and `x`/`y`/`label`/`value` on charts name row fields, not text). Never hand-build chart SVG, canvas or progress bars, never use d3, never pick chart colors.
- Use only `sharedStyles` classes: `.btn`, `.btn.ghost`, `.icon-btn` (36px, with `aria-label`), `.switch` (`<button class="switch" role="switch" aria-checked>`), `.seg` (button group, `.on` for the
  selected one), `.u` (underlined link, `.on`), `.label`, `.dot`, `.badge`, `.status`, `.row-end`, `.sr-only`, and plain `input`, `textarea`, `select`. Icons come from the kit (`SETTINGS_ICON`, `TRASH_ICON`, `PENCIL_ICON`, `PLUS_ICON`, `X_ICON`, …, `ICONS[name]`), never pasted SVG.
- Colors and fonts come only from kit tokens (the page lists all of them; there is no `--tk-*` colour): `var(--bg)`, `var(--panel)`, `var(--text-primary)`, `var(--text-muted)`,
  `var(--primary)`, `var(--accent)`, `var(--border-color)`, `var(--line)`, `var(--radius)`. No hex colors, `font-family` or `border-radius` values in app code.

## When something fails

- `new --resume` failed (any error): keep the name, fix the cause, rerun with `--resume`.
- `new` failed (without `--resume`): if the error starts with `invalid name`, `reserved name`, `color must`,
  `GitHub repo exists`, `Pages project exists`, `DNS record exists`, `gh repo view`, `cf pages get`,
  `cf dns records list`, `gh repo create` or `could not read the GitHub account identity`, or ends in
  `already exists`, nothing was created: fix it and rerun without `--resume` (a name problem means a new
  name, back to step 1). Any other error came after the repo was made: from then on use `--resume` with
  the same name and never pick a new one. Fix the cause and rerun with `--resume`; twice failed: tell Michael.
- `deploy run ... failed in` / `test run ... failed in` / `spark preview ... failed`: the error ends
  with the last lines of the failing tests. Fix that, commit, and rerun the same `ship` command, or rerun the same `pr` command then `pr-wait`
  (the same `gateway-pr` command then `gateway-pr-wait`), with `bg_bash` for the waits. A rerun of `pr` or `gateway-pr` updates the same PR and its preview comment.
- `deploy step was skipped`: the org secrets or `app.config.json` need Michael. Stop and tell him; do not rerun.
- `did not finish within`, `did not report a preview` or `No preview`: give Michael the error's URL; stop.
- `there are uncommitted changes`: run `cd ~/workspace/apps/<name> && git add -A && git commit -m "..."`, then rerun.
- `pr will not run on main` / `gateway-pr will not run on main` / `sync-template ... uncommitted`: see Change steps 2 and 4.
- `ship only works on the main branch`: run `cd ~/workspace/apps/<name> && git switch main`, then rerun.
- `is not using gateway preview #N`: run the `cd ... && git commit --allow-empty ...` from the error, rerun the same `pr` command.
- `predates gateway support`: run `sync-template` (see **Bring an app up to the template**), commit, rerun.
- Stop and tell Michael (quote the reason from `RESULT`) when the same command fails with exit 1
  twice and you can't fix it, or when the error mentions login, permissions, secrets or a token.
- Never print, ask for, or write tokens or secrets. The CLI uses the existing `gh` and `cf` logins.
