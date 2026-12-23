// pi-web bridge: a pi extension that mirrors a terminal pi session to the
// pi-web hub (spec §2.2) and runs the app's commands in this process.
// Load it with `pi -e <this file>`, or install the bridge/ folder as a pi package.

import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { VERSION, buildSessionContext } from "@earendil-works/pi-coding-agent";
import type { AgentMessage, ThinkingLevel } from "../shared/src/protocol.ts";
import { homedir } from "node:os";
import { Type } from "typebox";
import { socketPath } from "./client.ts";
import { type LiveEmulator, installsToEmulator, liveEmulators, pickEmulator } from "./emulator-state.ts";
import { BridgeSession, type CtxLike, type PiLike } from "./session.ts";
import { PreviewManager, STATUS_KEY, defaultDeps, type PreviewParams } from "./preview.ts";
import { registerSearchTool } from "./search-tool.ts";
import { type ShowImageParams, showImage } from "./show-image.ts";
import { FORWARDED_EVENTS } from "./wire.ts";

type PiApi = PiLike & {
	on(event: string, handler: (event: any, ctx: CtxLike) => void): unknown;
	appendEntry(customType: string, data?: unknown): void;
	registerTool(tool: {
		name: string;
		label: string;
		description: string;
		parameters: unknown;
		execute(id: string, params: any, signal: unknown, onUpdate: unknown, ctx: CtxLike): Promise<unknown>;
	}): void;
};

export interface BridgeOptions {
	preview?: PreviewManager;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	/** The emulators the pebble tool has running; tests inject it. */
	emulators?: () => LiveEmulator[];
}

/** The session entry that records the open preview (its tool params), or `{ stopped: true }` once it is stopped. */
export const PREVIEW_ENTRY = "pi-web-preview";
/** Marks a platform whose emulator preview the bash hook already opened in this session, so it opens once per platform. */
export const EMULATOR_AUTO_ENTRY = "pi-web-emulator-auto";
/** Failed auto-opens of one platform's emulator after which the bash hook stops trying in this process. */
export const MAX_FAILED_AUTO_OPENS = 2;
/** A preview older than this is not reopened on resume: the mockup or branch it showed has moved on. */
export const PREVIEW_REOPEN_MS = 24 * 60 * 60 * 1000;

type PreviewRecord = { params?: PreviewParams; at?: number; stopped?: boolean };

/** The preview to reopen when a session resumes: the params of the last preview entry, when it is not a stop and is
 *  younger than PREVIEW_REOPEN_MS. The hub reaps an idle pi after 20 minutes (its preview server with it) and starts a
 *  new one on the next message; without this the Preview panel's URL served nothing (website 2026-11-24). */
export function previewToReopen(entries: Iterable<unknown>, now: number): PreviewParams | undefined {
	let last: PreviewRecord | undefined;
	for (const raw of entries) {
		const e = raw as { type?: string; customType?: string; data?: PreviewRecord };
		if (e.type === "custom" && e.customType === PREVIEW_ENTRY) last = e.data;
	}
	if (!last || last.stopped || !last.params || typeof last.at !== "number" || now - last.at > PREVIEW_REOPEN_MS) return undefined;
	return last.params;
}

export default function piWebBridge(pi: PiApi, opts: BridgeOptions = {}): void {
	const env = opts.env ?? process.env;
	const now = opts.now ?? Date.now;
	const emulators = opts.emulators ?? liveEmulators;
	// Platforms opened or being opened by the hook in this process: an entry appended this turn may not be readable yet.
	const autoOpened = new Set<string>();
	// Failed auto-opens per platform: each adds a line to the result and can wait 30 s, so the hook gives up after a few.
	const failedOpens = new Map<string, number>();
	// Lazy: loading the extension must not touch tailscale or the filesystem.
	let manager: PreviewManager | undefined = opts.preview;
	let lastCtx: CtxLike | undefined;
	// Subagent children (worker, reviewer, scout) never drive the web UI, search past sessions, or open live previews;
	// skipping tool registration keeps ~500+ tokens of unused tool schemas out of every child's static prefix.
	if (!env.PI_SUBAGENT_CHILD) {
		// Registered before the PI_WEB check: the hub's own headless children need the tool too.
		pi.registerTool({
			name: "show_image",
			label: "Show image",
			description:
				"Display an image file from the working directory in the conversation (PNG, JPEG, GIF or WebP, up to 2 MB; downscale larger files first). Use it for screenshots and generated images (never for text); it is displayed in the conversation and you also see it unless see is false.",
			parameters: Type.Object({
				path: Type.String({ description: "Path to the image file, absolute or relative to the working directory" }),
				caption: Type.Optional(Type.String({ description: "Short caption shown with the image" })),
				see: Type.Optional(Type.Boolean({ description: "default true; false keeps the image out of your context" })),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				return showImage(params as ShowImageParams, ctx.cwd);
			},
		});
		registerSearchTool(pi, { env });
		pi.registerTool({
			name: "preview",
			label: "Preview",
			description:
				"Show Michael a live, clickable preview in pi-web's Preview panel (and in his phone's browser). Call it with cwd after the first visual change to an app and before any PR, then ask Michael to look (one line ending in a question) and end your turn (don't send pictures of the preview); the page live-reloads as you edit. Call it with dir or file for an HTML mockup or prototype (no arguments returns a scratch folder to write the mockup in). Call it with emulator to show the running Pebble emulator; that opens by itself after the first emulator install of a session. Tailnet only; one preview per session; it stays up while the session is open in pi-web and comes back when the session resumes.",
			parameters: Type.Object({
				cwd: Type.Optional(Type.String({ description: "A Vite app checkout (has a dev script): start its dev server and show it" })),
				dir: Type.Optional(Type.String({ description: "A folder of static files (an HTML mockup or prototype): serve it and show it" })),
				file: Type.Optional(Type.String({ description: "One HTML file: serve its folder and open that file" })),
				emulator: Type.Optional(Type.String({ description: "A Pebble platform with a running emulator (emery, gabbro): show its live screen and buttons" })),
				stop: Type.Optional(Type.Boolean({ description: "Stop this session's preview server" })),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				lastCtx = ctx;
				manager ??= new PreviewManager(defaultDeps(homedir()));
				const result = await manager.run(params, ctx.cwd, ctx.sessionManager.getSessionId());
				ctx.ui.setStatus(STATUS_KEY, manager.statusText());
				const details = (result as { details?: { url?: unknown; stopped?: unknown } }).details;
				if (details?.stopped) pi.appendEntry(PREVIEW_ENTRY, { stopped: true });
				else if (typeof details?.url === "string") {
					// An emulator opened by hand counts as opened for the hook too: after a stop, installs leave the panel alone.
					if (typeof params.emulator === "string" && !autoOpened.has(params.emulator)) {
						autoOpened.add(params.emulator);
						pi.appendEntry(EMULATOR_AUTO_ENTRY, { platform: params.emulator });
					}
					pi.appendEntry(PREVIEW_ENTRY, { params, at: now() });
				}
				return result;
			},
		});
	}
	// A resumed session reopens the preview it had: the hub starts a fresh pi for it, and the old one's server is gone.
	pi.on("session_start", (_event, ctx) => {
		if (env.PI_SUBAGENT_CHILD) return;
		const params = previewToReopen(ctx.sessionManager.getEntries(), now());
		if (!params) return;
		lastCtx = ctx;
		manager ??= new PreviewManager(defaultDeps(homedir()));
		void manager.run(params, ctx.cwd, ctx.sessionManager.getSessionId()).then(() => ctx.ui.setStatus(STATUS_KEY, manager?.statusText()));
	});
	// The first emulator install or tour of a session (per platform) opens the emulator's preview, carried in the result so the app
	// shows it. Never fails or alters the bash result beyond adding the preview: an install must not depend on it.
	pi.on("tool_result", async (event, ctx) => {
		try {
			// A nested call (a subagent tool's own bash) is not a conversation message: the app would never see its preview.
			if (env.PI_SUBAGENT_CHILD || event.toolName !== "bash" || event.parentToolCallId) return undefined;
			const command = event.input?.command;
			if (typeof command !== "string" || !installsToEmulator(command)) return undefined;
			const picked = pickEmulator(command, emulators());
			if (!picked) return undefined;
			const platform = picked.platform;
			if (autoOpened.has(platform) || (failedOpens.get(platform) ?? 0) >= MAX_FAILED_AUTO_OPENS) return undefined;
			const recorded = ctx.sessionManager.getEntries().some((raw) => {
				const e = raw as { type?: string; customType?: string; data?: { platform?: string } };
				return e.type === "custom" && e.customType === EMULATOR_AUTO_ENTRY && e.data?.platform === platform;
			});
			if (recorded) return undefined;
			autoOpened.add(platform);
			lastCtx = ctx;
			const params: PreviewParams = { emulator: platform };
			let text: string;
			let preview: unknown;
			try {
				manager ??= new PreviewManager(defaultDeps(homedir()));
				const result = (await manager.run(params, ctx.cwd, ctx.sessionManager.getSessionId())) as {
					isError?: boolean;
					content?: Array<{ text?: string }>;
					details?: { url?: unknown };
				};
				if (result.isError || typeof result.details?.url !== "string") {
					text = result.content?.[0]?.text ?? "no details";
					try {
						ctx.ui.setStatus(STATUS_KEY, manager.statusText());
					} catch {}
				} else {
					preview = result.details;
					pi.appendEntry(EMULATOR_AUTO_ENTRY, { platform });
					pi.appendEntry(PREVIEW_ENTRY, { params, at: now() });
					// The preview is open: a status failure must not turn this into a "could not be opened".
					try {
						ctx.ui.setStatus(STATUS_KEY, manager.statusText());
					} catch {}
					return {
						content: [
							...event.content,
							{
								type: "text",
								text: `The ${platform} emulator is now live in Michael's Preview panel at ${result.details.url}. It follows later installs; no need to call preview.`,
							},
						],
						details: { ...event.details, preview },
					};
				}
			} catch (err) {
				text = err instanceof Error ? err.message : String(err);
			}
			autoOpened.delete(platform); // a failed open is tried again by the next install, up to MAX_FAILED_AUTO_OPENS
			failedOpens.set(platform, (failedOpens.get(platform) ?? 0) + 1);
			return { content: [...event.content, { type: "text", text: `(The emulator preview could not be opened: ${text}${text.endsWith(".") ? "" : "."})` }] };
		} catch {
			return undefined;
		}
	});
	pi.on("session_shutdown", async (_event, ctx) => {
		if (!manager) return;
		// Kill the servers first, synchronously: pi may exit before a queued stop() (which can sit
		// behind a 30 s health wait) gets to run. stop() then removes the serve entry.
		manager.killNow();
		await manager.stop();
		(ctx?.ui ? ctx : lastCtx)?.ui.setStatus(STATUS_KEY, undefined);
	});
	if (env.PI_WEB === "1") return; // the hub's own headless children are driven over RPC already
	let session: BridgeSession | null = null;
	// No sockets in the factory: some pi invocations load extensions without a session.
	pi.on("session_start", (_event, ctx) => {
		session?.stop("reload");
		session = new BridgeSession(pi, ctx, {
			socketPath: socketPath(),
			piVersion: VERSION,
			// pi 1.0.2 puts the system prompt first as a role "system" message; the app's transcript omits it.
			buildMessages: (entries, leafId) => (buildSessionContext(entries, leafId).messages as AgentMessage[]).filter((m) => m.role !== "system"),
			thinkingLevels: (model) => (model ? getSupportedThinkingLevels(model) : ["off"]) as ThinkingLevel[],
		});
		session.start();
	});
	pi.on("session_shutdown", (event) => {
		session?.stop(event.reason);
		session = null;
	});
	for (const name of FORWARDED_EVENTS) {
		pi.on(name, (event, ctx) => {
			session?.onPiEvent(event, ctx); // observe only: returning a value could change pi's behavior
		});
	}
}
