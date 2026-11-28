import assert from "node:assert/strict";
import { test } from "node:test";
import piWebBridge, { EMULATOR_AUTO_ENTRY, PREVIEW_ENTRY, PREVIEW_REOPEN_MS, previewToReopen } from "../index.ts";
import type { LiveEmulator } from "../emulator-state.ts";
import type { PreviewManager } from "../preview.ts";

type Mode = "ok" | "error" | "throw";
function setup(env: NodeJS.ProcessEnv, inject = true, entries: unknown[] = [], now = () => 1_000_000, emulators: LiveEmulator[] | (() => LiveEmulator[]) = []) {
	const mode = { run: "ok" as Mode, errorText: "no helper", statusThrows: false };
	let emulatorCalls = 0;
	const tools = new Map<string, any>();
	const handlers = new Map<string, Array<(e: any, c: any) => unknown>>();
	const appended: Array<[string, unknown]> = [];
	const pi = {
		registerTool: (t: any) => tools.set(t.name, t),
		on: (n: string, h: any) => void (handlers.get(n) ?? handlers.set(n, []).get(n)!).push(h),
		appendEntry: (type: string, data: unknown) => void appended.push([type, data]),
	};
	const calls: string[] = [];
	const manager = {
		run: async (params: { stop?: boolean; emulator?: string }, cwd: string, sid: string) => {
			calls.push(JSON.stringify(["run", params, cwd, sid]));
			if (mode.run === "throw") throw new Error("boom");
			if (mode.run === "error") return { isError: true, content: [{ type: "text", text: mode.errorText }], details: { error: mode.errorText } };
			if (params.emulator) {
				const details = { url: "https://h:10601", label: `${params.emulator} emulator`, kind: "emulator", port: 10601, root: `emulator:${params.emulator}`, platform: params.emulator };
				return { content: [{ type: "text", text: "ok" }], details };
			}
			if (params.stop) return { content: [{ type: "text", text: "Preview stopped." }], details: { stopped: true } };
			return { content: [{ type: "text", text: "ok" }], details: { url: "https://h:10600", label: "x", kind: "static", port: 10600, root: "/x" } };
		},
		stop: async () => void calls.push("stop"),
		killNow: () => void calls.push("killNow"),
		statusText: () => "preview :1",
	};
	const statuses: Array<[string, string | undefined]> = [];
	const ctx = {
		cwd: "/work",
		hasUI: true,
		ui: {
			setStatus: (k: string, t: string | undefined) => {
				if (mode.statusThrows) throw new Error("no ui");
				statuses.push([k, t]);
			},
		},
		sessionManager: { getSessionId: () => "sid1", getEntries: () => entries },
	};
	piWebBridge(pi as any, { preview: inject ? (manager as unknown as PreviewManager) : undefined, env: { ...env, PI_WEB: "1" },
		now,
		emulators: () => {
			emulatorCalls++;
			return typeof emulators === "function" ? emulators() : emulators;
		},
	});
	return { tools, handlers, calls, statuses, ctx, appended, mode, emulatorCalls: () => emulatorCalls };
}
const start = (s: ReturnType<typeof setup>) => Promise.all((s.handlers.get("session_start") ?? []).map((h) => h({}, s.ctx)));
const entry = (data: unknown) => ({ type: "custom", customType: PREVIEW_ENTRY, data });

test("registers preview and forwards to the manager, then sets the status", async () => {
	const s = setup({});
	const tool = s.tools.get("preview");
	assert.ok(tool);
	await tool.execute("id", { cwd: "/app" }, undefined, undefined, s.ctx);
	assert.deepEqual(s.calls, [JSON.stringify(["run", { cwd: "/app" }, "/work", "sid1"])]);
	assert.deepEqual(s.statuses, [["preview", "preview :1"]]);
});

test("refuses in a subagent worker without touching the manager", async () => {
	const s = setup({ PI_SUBAGENT_CHILD: "1" });
	const r = await s.tools.get("preview").execute("id", {}, undefined, undefined, s.ctx);
	assert.deepEqual(r, {
		isError: true,
		content: [{ type: "text", text: "preview is not available in a subagent worker: ask the orchestrator to open the preview." }],
	});
	assert.deepEqual(s.calls, []);
	assert.deepEqual(s.statuses, []);
});

test("session_shutdown kills the servers at once, then stops the manager and clears the status", async () => {
	const s = setup({});
	await s.tools.get("preview").execute("id", {}, undefined, undefined, s.ctx);
	s.statuses.length = 0;
	s.calls.length = 0;
	for (const h of s.handlers.get("session_shutdown") ?? []) await h({ reason: "quit" }, s.ctx);
	assert.deepEqual(s.calls, ["killNow", "stop"]);
	assert.deepEqual(s.statuses, [["preview", undefined]]);
});

test("session_shutdown clears the status on the ctx it is given, else on the last tool ctx", async () => {
	const s = setup({});
	await s.tools.get("preview").execute("id", {}, undefined, undefined, s.ctx);
	s.statuses.length = 0;
	const given: Array<[string, string | undefined]> = [];
	const shutdownCtx = { ...s.ctx, ui: { setStatus: (k: string, t: string | undefined) => void given.push([k, t]) } };
	for (const h of s.handlers.get("session_shutdown") ?? []) await h({ reason: "quit" }, shutdownCtx);
	assert.deepEqual(given, [["preview", undefined]]);
	assert.deepEqual(s.statuses, []);
	for (const h of s.handlers.get("session_shutdown") ?? []) await h({ reason: "quit" }, undefined);
	assert.deepEqual(s.statuses, [["preview", undefined]]);
});

test("session_shutdown without any preview call does nothing", async () => {
	const s = setup({}, false);
	for (const h of s.handlers.get("session_shutdown") ?? []) await h({ reason: "quit" }, s.ctx);
	assert.deepEqual(s.calls, []);
});

test("an open preview is recorded in the session, a stop too", async () => {
	const s = setup({});
	const tool = s.tools.get("preview");
	await tool.execute("id", { dir: "/x" }, undefined, undefined, s.ctx);
	await tool.execute("id", { stop: true }, undefined, undefined, s.ctx);
	assert.deepEqual(s.appended, [
		[PREVIEW_ENTRY, { params: { dir: "/x" }, at: 1_000_000 }],
		[PREVIEW_ENTRY, { stopped: true }],
	]);
});

test("a resumed session reopens its last preview and sets the status; a stopped, old or absent one is left alone", async () => {
	const open = entry({ params: { cwd: "/app" }, at: 1_000_000 - 60_000 });
	const s = setup({}, true, [{ type: "message" }, open]);
	await start(s);
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(s.calls, [JSON.stringify(["run", { cwd: "/app" }, "/work", "sid1"])]);
	assert.deepEqual(s.statuses, [["preview", "preview :1"]]);
	for (const entries of [[open, entry({ stopped: true })], [entry({ params: { cwd: "/app" }, at: 1_000_000 - PREVIEW_REOPEN_MS - 1 })], []]) {
		const t = setup({}, true, entries);
		await start(t);
		assert.deepEqual(t.calls, [], JSON.stringify(entries));
	}
	const child = setup({ PI_SUBAGENT_CHILD: "1" }, true, [open]);
	await start(child);
	assert.deepEqual(child.calls, []);
	assert.deepEqual(previewToReopen([open, entry({ params: { dir: "/m" }, at: 1_000_000 })], 1_000_000), { dir: "/m" }, "the last entry wins");
});

const live = (platform: string, startedAt = 1): LiveEmulator => ({ platform, pid: 100 + startedAt, startedAt });
const INSTALL = "pebble install --emulator emery";
type ToolResultExtra = { toolName?: string; details?: unknown; isError?: boolean; parentToolCallId?: string };
async function toolResult(s: ReturnType<typeof setup>, command: string, extra: ToolResultExtra = {}): Promise<any> {
	const event = {
		type: "tool_result",
		toolName: "bash",
		toolCallId: "t1",
		input: { command },
		content: [{ type: "text", text: "installed" }],
		details: { exitCode: 0 },
		isError: false,
		...extra,
	};
	for (const h of s.handlers.get("tool_result") ?? []) {
		const r = await h(event, s.ctx);
		if (r !== undefined) return r;
	}
	return undefined;
}

test("first bash result with a live emulator opens the preview: details.preview set, bash details kept, one line appended, both entries written", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	const r = await toolResult(s, INSTALL);
	assert.equal(r.details.exitCode, 0);
	assert.equal(r.details.preview.kind, "emulator");
	assert.equal(r.details.preview.platform, "emery");
	assert.equal("isError" in r, false);
	assert.deepEqual(r.content, [
		{ type: "text", text: "installed" },
		{ type: "text", text: "The emery emulator is now live in Michael's Preview panel at https://h:10601. It follows later installs; no need to call preview." },
	]);
	assert.deepEqual(s.calls, [JSON.stringify(["run", { emulator: "emery" }, "/work", "sid1"])]);
	assert.deepEqual(s.appended, [
		[EMULATOR_AUTO_ENTRY, { platform: "emery" }],
		[PREVIEW_ENTRY, { params: { emulator: "emery" }, at: 1_000_000 }],
	]);
	assert.deepEqual(s.statuses, [["preview", "preview :1"]]);
});

test("second install on the same platform returns undefined and opens nothing", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	await toolResult(s, INSTALL);
	s.calls.length = 0;
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.deepEqual(s.calls, []);
});

test("a session whose entries already hold the auto entry for emery does not open again (resume)", async () => {
	const entries = [{ type: "custom", customType: EMULATOR_AUTO_ENTRY, data: { platform: "emery" } }];
	const s = setup({}, true, entries, () => 1_000_000, [live("emery")]);
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.deepEqual(s.calls, []);
});

test("after preview({ stop: true }) a later install does not reopen", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	await toolResult(s, INSTALL);
	await s.tools.get("preview").execute("id", { stop: true }, undefined, undefined, s.ctx);
	s.calls.length = 0;
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.deepEqual(s.calls, []);
});

test("an errored bash result (timeout --logs) still opens", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	const r = await toolResult(s, "timeout 5 pebble install --logs", { isError: true });
	assert.equal(r.details.preview.kind, "emulator");
	assert.equal("isError" in r, false);
});

test("gabbro opens once more when emery was auto-opened before", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery", 1), live("gabbro", 2)]);
	await toolResult(s, "pebble install --emulator emery");
	const r = await toolResult(s, "pebble install --emulator gabbro");
	assert.equal(r.details.preview.platform, "gabbro");
	assert.deepEqual(s.appended.filter(([t]) => t === EMULATOR_AUTO_ENTRY), [
		[EMULATOR_AUTO_ENTRY, { platform: "emery" }],
		[EMULATOR_AUTO_ENTRY, { platform: "gabbro" }],
	]);
});

test("no live emulator → undefined; a command that installs nothing → emulators() is never called", async () => {
	const s = setup({}, true, [], () => 1_000_000, []);
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.equal(s.emulatorCalls(), 1);
	assert.equal(await toolResult(s, "ls -la"), undefined);
	assert.equal(s.emulatorCalls(), 1);
	assert.deepEqual(s.calls, []);
});

test("PI_SUBAGENT_CHILD → undefined, manager untouched", async () => {
	const s = setup({ PI_SUBAGENT_CHILD: "1" }, true, [], () => 1_000_000, [live("emery")]);
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.deepEqual(s.calls, []);
});

test("non-bash tool results → undefined", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	assert.equal(await toolResult(s, INSTALL, { toolName: "read" }), undefined);
	assert.deepEqual(s.calls, []);
});

test("manager.run returning isError → content has the 'could not be opened' line, details unchanged, no entries", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	s.mode.run = "error";
	const r = await toolResult(s, INSTALL);
	assert.deepEqual(r.content[1], { type: "text", text: "(The emulator preview could not be opened: no helper.)" });
	assert.equal("details" in r, false);
	assert.equal("isError" in r, false);
	assert.deepEqual(s.appended, []);
});

test("manager.run throwing → same as isError; the handler never throws", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	s.mode.run = "throw";
	const r = await toolResult(s, INSTALL);
	assert.deepEqual(r.content[1], { type: "text", text: "(The emulator preview could not be opened: boom.)" });
	assert.equal("details" in r, false);
	assert.deepEqual(s.appended, []);
});

test("a failed open is retried by the next install", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	s.mode.run = "error";
	await toolResult(s, INSTALL);
	s.mode.run = "ok";
	const r = await toolResult(s, INSTALL);
	assert.equal(r.details.preview.kind, "emulator");
});

test("emulators() throwing → undefined", async () => {
	const s = setup({}, true, [], () => 1_000_000, () => {
		throw new Error("nope");
	});
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.deepEqual(s.calls, []);
});

test("commands that only mention pebble, and a --phone install, do not open the emulator over a web preview", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	for (const c of ["pebble install --phone 1.2.3.4", "git log --grep pebble", "rg pebble src", 'echo "pebble"', "cat watch/pebble/x.js", "pebble --version"]) {
		assert.equal(await toolResult(s, c), undefined, c);
	}
	assert.equal(s.emulatorCalls(), 0);
	assert.deepEqual(s.calls, []);
});

test("preview({ emulator: 'emery' }) forwards to the manager and writes PREVIEW_ENTRY and the auto entry; resume reopens it via previewToReopen", async () => {
	const s = setup({});
	await s.tools.get("preview").execute("id", { emulator: "emery" }, undefined, undefined, s.ctx);
	assert.deepEqual(s.calls, [JSON.stringify(["run", { emulator: "emery" }, "/work", "sid1"])]);
	assert.deepEqual(s.appended, [
		[EMULATOR_AUTO_ENTRY, { platform: "emery" }],
		[PREVIEW_ENTRY, { params: { emulator: "emery" }, at: 1_000_000 }],
	]);
	assert.deepEqual(previewToReopen([entry({ params: { emulator: "emery" }, at: 1_000_000 })], 1_000_000), { emulator: "emery" });
});

test("an explicit emulator preview, then stop: a later install does not take the panel back", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	await s.tools.get("preview").execute("id", { emulator: "emery" }, undefined, undefined, s.ctx);
	await s.tools.get("preview").execute("id", { stop: true }, undefined, undefined, s.ctx);
	s.calls.length = 0;
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.deepEqual(s.calls, []);
});

test("a failed explicit emulator preview writes no auto entry", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	s.mode.run = "error";
	await s.tools.get("preview").execute("id", { emulator: "emery" }, undefined, undefined, s.ctx);
	assert.deepEqual(s.appended, []);
	s.mode.run = "ok";
	assert.equal((await toolResult(s, INSTALL)).details.preview.platform, "emery");
});

test("auto-open gives up after two failures per platform; preview({ emulator }) still works", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery", 1), live("gabbro", 2)]);
	s.mode.run = "error";
	assert.ok(await toolResult(s, INSTALL));
	assert.ok(await toolResult(s, INSTALL));
	assert.equal(await toolResult(s, INSTALL), undefined);
	assert.equal(s.calls.length, 2);
	s.mode.run = "ok";
	assert.equal(await toolResult(s, INSTALL), undefined, "still given up after the cause is gone");
	assert.equal((await toolResult(s, "pebble install --emulator gabbro")).details.preview.platform, "gabbro", "the cap is per platform");
	s.calls.length = 0;
	await s.tools.get("preview").execute("id", { emulator: "emery" }, undefined, undefined, s.ctx);
	assert.deepEqual(s.calls, [JSON.stringify(["run", { emulator: "emery" }, "/work", "sid1"])]);
});

test("a nested bash call (parentToolCallId) → undefined, nothing opened or marked", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	assert.equal(await toolResult(s, INSTALL, { parentToolCallId: "outer" }), undefined);
	assert.deepEqual(s.calls, []);
	assert.equal(s.emulatorCalls(), 0);
	assert.equal((await toolResult(s, INSTALL)).details.preview.platform, "emery");
});

test("setStatus throwing after a successful open: the result still carries the preview and both entries are written", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	s.mode.statusThrows = true;
	const r = await toolResult(s, INSTALL);
	assert.equal(r.details.preview.platform, "emery");
	assert.ok(!JSON.stringify(r.content).includes("could not be opened"));
	assert.deepEqual(s.appended, [
		[EMULATOR_AUTO_ENTRY, { platform: "emery" }],
		[PREVIEW_ENTRY, { params: { emulator: "emery" }, at: 1_000_000 }],
	]);
});

test("a failure reason that ends with a period is not given a second one", async () => {
	const s = setup({}, true, [], () => 1_000_000, [live("emery")]);
	s.mode.run = "error";
	s.mode.errorText = "The helper did not answer.";
	const r = await toolResult(s, INSTALL);
	assert.deepEqual(r.content[1], { type: "text", text: "(The emulator preview could not be opened: The helper did not answer.)" });
});
