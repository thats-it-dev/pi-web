import { LitElement, type PropertyValues, css, html, nothing } from "lit";
import { sharedStyles, toast } from "@thatsit/kit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { AppCommand, Capabilities, CommandResult, FileInput, ForkPoint, ImageInput, PromptMode, SessionType, Snapshot, StreamMessage } from "../../../shared/src/protocol.ts";
import { MESSAGE_SWALLOWED, swallowed } from "../lib/prompt-result.ts";
import { type PreviewState, derivePreview } from "../../../shared/src/preview.ts";
import { contentText } from "../../../shared/src/reducer.ts";
import { stripTldr } from "../../../shared/src/tldr.ts";
import type { HubApi } from "../lib/api.ts";
import { superpowersCommand, takeHandoff } from "../lib/draft.ts";
import { DropTarget, dragHasFiles } from "../lib/drop.ts";
import { abbreviateCwd, sessionTitle } from "../lib/format.ts";
import type { ImageLoader } from "../lib/image-loader.ts";
import type { ListStore } from "../lib/list-store.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { ProgressStore } from "../lib/progress-store.ts";
import { sessionImageLoader } from "../lib/session-images.ts";
import { matchesSnippet, nextJump, shouldJumpByOrdinal } from "../lib/jump.ts";
import { hrefFor } from "../lib/route.ts";
import { SessionStore } from "../lib/session-store.ts";
import { COMPACT_EVENT, getCompactMode, setCompactMode } from "../lib/settings.ts";
import { matchModel, parseInput, slashItems } from "../lib/slash.ts";
import { openStream } from "../lib/stream.ts";
import { nextTucked } from "../lib/mobile.ts";
import { hasProgress } from "../render/progress.ts";
import { markdownStyles, washJump } from "../render/messages.ts";
import { type MenuStep, chatMenu, chatMenuStyles } from "../render/chat-menu.ts";
import { parseDialogTitle } from "../lib/dialog-title.ts";
import { type DialogAnswer, UNAVAILABLE_IN_TERMINAL, dialogCard, dialogSheet, forkSheet, modelSheet, settingsSheet, sheetStyles, statsSheet } from "../render/sheets.ts";
import type { FileSearch, PiComposer, SubmitDetail } from "./pi-composer.ts";
import "./pi-composer.ts";
import "./pi-header.ts";
import "./pi-messages.ts";
import "./pi-child-thread.ts";

type Sheet = "model" | "stats" | "fork" | "menu" | "plan";
const SHEET_TITLES: Record<Sheet, string> = { model: "model", stats: "session", fork: "fork from…", menu: "this chat", plan: "plan" };
const EDGE = 24; // a swipe from this close to the right edge opens the progress drawer
const SWIPE = 60;
const DRAG_DISMISS_PX = 10; // a finger moving the chat this far puts the keyboard away
const FOCUSABLE = "input, textarea, select, button, [href], [tabindex]:not([tabindex='-1'])";

export class PiSession extends LitElement {
	static properties = {
		api: { attribute: false },
		list: { attribute: false },
		sessionId: { attribute: false },
		childKey: { attribute: false },
		home: { attribute: false },
		at: { attribute: false },
		version: { state: true },
		sheet: { state: true },
		openDialogId: { state: true },
		menuStep: { state: true },
		forkPoints: { state: true },
		tucked: { state: true },
		dragOver: { state: true },
		compact: { state: true },
	};
	declare api: HubApi;
	declare list: ListStore | null;
	declare sessionId: string;
	declare childKey: string | null; // set: the chat area shows that subagent's transcript, read-only
	declare home: string;
	declare at: number | null; // open at this message ordinal (from #/s/<id>/at/<n>)
	declare version: number;
	declare sheet: Sheet | null;
	declare openDialogId: string | null; // dialog currently expanded in <tk-sheet>; null keeps it collapsed to its card
	declare menuStep: MenuStep;
	declare forkPoints: ForkPoint[];
	declare tucked: boolean;
	declare dragOver: boolean; // a file drag is over the view: show the drop overlay
	declare compact: boolean;

	store: SessionStore | null = null;
	progress: ProgressStore | null = null;
	private loader: ImageLoader | null = null; // one per session view: blob URLs live and die with it
	private stream: { close(): void } | null = null;
	private streamId: string | null = null;
	private atBottom = true;
	private jumped: number | null = null;
	private jumpedSession: string | null = null;
	private lastScrollTop = 0;
	private autoScrollTop = -1; // where the last stick-to-bottom left the chat
	private dragFromY: number | null = null;
	private ticker: ReturnType<typeof setInterval> | undefined;
	private pendingPrompt: { text: string; images: ImageInput[]; files: FileInput[] } | null = null; // accepted but not yet answered by pi
	private openSheetKey: string | null = null; // what the open sheet shows, for focus handling
	private swipeFrom: { x: number; y: number } | null = null;
	private attaching = false; // the sheet closed for the file picker: leave the keyboard down
	private announced: ProgressStore | null = null; // last store sent with pi-progress
	private announcedPreview: PreviewState | null = null; // last preview sent with pi-preview

	static styles = [
		sharedStyles,
		sheetStyles,
		chatMenuStyles,
		markdownStyles,
		css`
			:host { display: flex; min-height: 0; height: 100%; position: relative; }
			.drop { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; pointer-events: none; border: 2px dashed var(--primary); border-radius: var(--radius); background: color-mix(in srgb, var(--primary), transparent 88%); font-family: var(--font-display); letter-spacing: 0.06em; color: var(--primary); }
			.chat > [hidden] { display: none !important; }
			.chat { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
			.plan-doc { font-size: 0.9rem; }
			.scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
			details.tray, details.tray:last-of-type { border-top: 1px solid var(--line); border-bottom: 0; padding: 4px 14px; font-size: 0.75rem; }
			details.tray summary { cursor: pointer; font-weight: 400; min-height: 0; }
			.tray pre { font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-secondary); white-space: pre-wrap; margin: 4px 0; max-height: 30vh; overflow: auto; }
			.dialog-dock { border-top: 1px solid var(--line); background: var(--bg); padding: 8px 14px; }
		`,
	];

	constructor() {
		super();
		this.list = null;
		this.sessionId = "";
		this.childKey = null;
		this.home = "";
		this.version = 0;
		this.sheet = null;
		this.openDialogId = null;
		this.menuStep = "root";
		this.forkPoints = [];
		this.tucked = false;
		this.dragOver = false;
		this.compact = getCompactMode();
	}

	private onCompactChange = () => {
		this.compact = getCompactMode();
	};

	connectedCallback(): void {
		super.connectedCallback();
		window.addEventListener(COMPACT_EVENT, this.onCompactChange);
		this.addEventListener("touchstart", this.onTouchStart, { passive: true });
		this.addEventListener("touchend", this.onTouchEnd, { passive: true });
		this.addEventListener("touchcancel", this.onTouchCancel, { passive: true });
		this.listenForDrops();
		this.syncTicker();
	}

	willUpdate(changed: PropertyValues<this>): void {
		if (changed.has("sessionId") && this.sessionId && this.sessionId !== this.store?.id) this.open(this.sessionId);
	}

	disconnectedCallback(): void {
		window.removeEventListener(COMPACT_EVENT, this.onCompactChange);
		this.teardown();
		this.list?.setViewing(null);
		this.stopTicker();
		this.removeEventListener("touchstart", this.onTouchStart);
		this.removeEventListener("touchend", this.onTouchEnd);
		this.removeEventListener("touchcancel", this.onTouchCancel);
		this.stopListeningForDrops();
		super.disconnectedCallback();
	}

	// ---- dropping files ---------------------------------------------------------

	private dropTarget = new DropTarget();
	private onDragEnter = (e: DragEvent) => {
		this.dropTarget.enter(e);
		this.dragOver = this.dropTarget.over;
	};
	private onDragOver = (e: DragEvent) => {
		if (dragHasFiles(e)) e.preventDefault(); // or the browser opens the file; a text drag keeps its default drop into the textarea
	};
	private onDragLeave = () => {
		this.dropTarget.leave();
		this.dragOver = this.dropTarget.over;
	};
	private onDrop = (e: DragEvent) => {
		if (!dragHasFiles(e)) return;
		e.preventDefault();
		const files = this.dropTarget.drop(e);
		this.dragOver = false;
		if (files.length) void this.composer?.addFiles(files);
	};
	private listenForDrops(): void {
		this.addEventListener("dragenter", this.onDragEnter);
		this.addEventListener("dragover", this.onDragOver);
		this.addEventListener("dragleave", this.onDragLeave);
		this.addEventListener("drop", this.onDrop);
	}
	private stopListeningForDrops(): void {
		this.removeEventListener("dragenter", this.onDragEnter);
		this.removeEventListener("dragover", this.onDragOver);
		this.removeEventListener("dragleave", this.onDragLeave);
		this.removeEventListener("drop", this.onDrop);
	}


	// ---- lifecycle ------------------------------------------------------------

	private open(id: string): void {
		this.teardown();
		const store = new SessionStore(id);
		this.store = store;
		this.list?.setViewing(id);
		this.loader = sessionImageLoader(this.api, store);
		this.sheet = null;
		this.openDialogId = null;
		this.atBottom = true;
		this.tucked = false;
		this.dragOver = false;
		const progress = new ProgressStore(this.api, store);
		this.progress = progress;
		progress.addEventListener("change", this.onStoreChange);
		progress.start();
		this.announceProgress();
		store.addEventListener("change", this.onStoreChange);
		store.addEventListener("notice", this.onNotice);
		store.addEventListener("snapshot", this.onSnapshot);
		store.addEventListener("offline", this.onOffline);
		this.loadHistory(store);
		this.connectStream(id);
	}

	private loadHistory(store: SessionStore, initial = true): void {
		this.api
			.history(store.id)
			.then((h) => store === this.store && store.setHistory(h))
			.catch((e: Error) => {
				if (store !== this.store || !initial) return; // a failed refetch keeps what's on screen
				toast(e.message, "error");
				store.setHistory({ messages: [], live: false, cwd: "" });
			});
	}

	// The process went away mid-session: the file on disk is now the truth.
	private onOffline = () => {
		if (this.store) this.loadHistory(this.store, false);
	};

	private connectStream(id: string): void {
		this.stream?.close();
		const store = this.store;
		if (!store) return;
		this.streamId = id;
		this.stream = openStream<StreamMessage>(
			this.api.streamUrl(id),
			(m) => store.apply(m),
			(s) => store.setStreamStatus(s),
		);
	}

	private teardown(): void {
		this.stream?.close();
		this.stream = null;
		this.streamId = null;
		this.loader?.dispose();
		this.loader = null;
		this.progress?.removeEventListener("change", this.onStoreChange);
		this.progress?.stop();
		this.progress = null;
		this.announceProgress();
		this.announcePreview(null);
		const s = this.store;
		if (!s) return;
		s.removeEventListener("change", this.onStoreChange);
		s.removeEventListener("notice", this.onNotice);
		s.removeEventListener("snapshot", this.onSnapshot);
		s.removeEventListener("offline", this.onOffline);
	}

	private onStoreChange = () => {
		if (this.openDialogId && !this.store?.dialogs.some((d) => d.id === this.openDialogId)) this.openDialogId = null;
		this.version++;
		this.syncTicker();
		this.announceProgress();
		if (this.store) this.announcePreview(derivePreview(this.store.conv));
	};

	// Tell the app which preview the conversation has open (null: none, or stopped), when that changes.
	private announcePreview(preview: PreviewState | null): void {
		const was = this.announcedPreview;
		if (was === preview || (was && preview && was.id === preview.id && was.url === preview.url && was.at === preview.at && was.kind === preview.kind)) return;
		this.announcedPreview = preview;
		this.dispatchEvent(new CustomEvent("pi-preview", { detail: { preview }, bubbles: true, composed: true }));
	}

	// Tell the app which progress store to show in the shell's aside panel: none while there is nothing to show.
	private announceProgress(): void {
		const p = this.progress;
		const store = p && !p.view.empty ? p : null;
		if (store === this.announced) return;
		this.announced = store;
		this.dispatchEvent(new CustomEvent("pi-progress", { detail: { store }, bubbles: true, composed: true }));
	}

	// Re-render once a second while a dialog with a timeout shows its countdown.
	private syncTicker(): void {
		const counting = Boolean(this.store?.dialogs[0]?.timeout);
		if (counting && !this.ticker) this.ticker = setInterval(() => this.requestUpdate(), 1000);
		if (!counting) this.stopTicker();
	}

	private stopTicker(): void {
		clearInterval(this.ticker);
		this.ticker = undefined;
	}

	private onNotice = (e: Event) => {
		const m = (e as CustomEvent<StreamMessage>).detail;
		if (m.type === "notify") toast(m.message, m.level);
		else if (m.type === "command_error") {
			toast(m.error, "error");
			const p = this.pendingPrompt;
			if (m.command === "prompt" && p) {
				this.pendingPrompt = null;
				this.composer?.restore(p.text, p.images, p.files); // a no-op if the composer has new text
			}
		}
		else if (m.type === "error") toast(m.message, "error");
		else if (m.type === "editor_text") this.composer?.setText(m.text);
	};

	// Fork, clone and new move this pi process to another session id. The hub
	// only follows the new id within one connection, so reopen under it.
	private onSnapshot = () => {
		void this.sendHandoff();
		const id = this.store?.id;
		if (!id || id === this.streamId) return;
		history.replaceState(null, "", hrefFor({ name: "session", id }));
		this.connectStream(id);
		this.dispatchEvent(new CustomEvent("pi-route-replaced", { detail: { name: "session", id }, bubbles: true, composed: true }));
	};

	// ---- commands -------------------------------------------------------------

	private get composer(): PiComposer | null {
		return this.renderRoot.querySelector("pi-composer");
	}

	private async run(cmd: AppCommand): Promise<CommandResult | null> {
		const s = this.store;
		if (!s) return null;
		s.markStarting();
		try {
			const r = await this.api.command(s.id, cmd);
			if (!r.result.ok) {
				if (r.result.error) toast(r.result.error, "error");
				s.cancelStarting();
			}
			return r.result;
		} catch (e) {
			toast((e as Error).message, "error");
			s.cancelStarting();
			return null;
		}
	}

	private async ok(cmd: AppCommand): Promise<boolean> {
		return Boolean((await this.run(cmd))?.ok);
	}

	// Toasts and returns true when the terminal-owned session can't do this.
	private unavailable(cap: Exclude<keyof Capabilities, "dialogs">): boolean {
		const caps = this.store?.snapshot?.capabilities;
		if (!caps || caps[cap]) return false;
		toast(UNAVAILABLE_IN_TERMINAL, "warning");
		return true;
	}

	// The first message of a chat started from the new-chat page, sent once pi is up.
	private async sendHandoff(): Promise<void> {
		const s = this.store;
		const msg = s?.snapshot ? takeHandoff(s.id) : null;
		if (!s?.snapshot || !msg) return;
		if (msg.approval && msg.approval !== s.snapshot.approvalMode) await this.run({ type: "set_approval", mode: msg.approval });
		const status = s.snapshot.statuses?.superpowers;
		const on = superpowersCommand(msg.superpowers, status === undefined ? undefined : superpowersOn(s.snapshot), msg.type);
		if (on !== null) await this.run({ type: "set_superpowers", on });
		await this.send(msg.text, msg.images, msg.files, "send");
	}

	private onSubmit = (e: Event) => {
		const { text, images, files, mode } = (e as CustomEvent<SubmitDetail>).detail;
		void this.send(text, images, files, mode);
	};

	// Failures put the text, images and files back in the composer.
	private async send(text: string, images: ImageInput[], files: FileInput[], mode: PromptMode): Promise<void> {
		this.atBottom = true;
		const parsed = parseInput(text);
		let ok: boolean;
		if (parsed.kind !== "prompt" && files.length) {
			toast("Files can only go with a message to pi.", "warning"); // bash lines and builtins never reach pi's prompt
			ok = false;
		} else if (parsed.kind === "bash") ok = !this.unavailable("bash") && (await this.ok({ type: "bash", command: parsed.command, excludeFromContext: parsed.excludeFromContext }));
		else if (parsed.kind === "builtin") ok = await this.runBuiltin(parsed.name, parsed.args);
		else {
			const streaming = this.store?.conv.streaming ?? false;
			this.pendingPrompt = null;
			const r = await this.run({ type: "prompt", text: parsed.text, images: images.length ? images : undefined, files: files.length ? files : undefined, mode: streaming ? mode : "send" });
			ok = Boolean(r?.ok);
			if (r?.pending) this.pendingPrompt = { text, images, files }; // may still fail later as a command_error
			// A message pi "handled" without a run reached nobody: back to the composer with a warning, not gone.
			if (swallowed(parsed.text, r)) {
				toast(MESSAGE_SWALLOWED, "warning");
				ok = false;
			}
		}
		if (!ok) this.composer?.restore(text, images, files);
	}

	private onAbort = () => void this.run({ type: "abort" });

	private searchFiles: FileSearch = async (q, signal) => {
		const s = this.store;
		return s ? (await this.api.files(s.id, q, signal)).files : [];
	};

	private async runBuiltin(name: string, args: string): Promise<boolean> {
		const snap = this.store?.snapshot ?? null;
		switch (name) {
			case "model": {
				const m = args && snap ? matchModel(snap.models, args) : null;
				if (m) return this.ok({ type: "set_model", provider: m.provider, modelId: m.id });
				if (args && snap) toast(`No single model matches “${args}”. Pick one from the list.`, "warning");
				this.openSheet("model");
				return true;
			}
			case "thinking": {
				const level = snap?.thinkingLevels.find((l) => l === args);
				if (level) return this.ok({ type: "set_thinking", level });
				this.openSheet("model");
				return true;
			}
			case "compact":
				return this.ok({ type: "compact", instructions: args || undefined });
			case "name":
				if (args) return this.ok({ type: "rename", name: args });
				toast(snap?.state.sessionName ? `This session is named “${snap.state.sessionName}”.` : "This session has no name yet. Type /name and a name to set one.");
				return true;
			case "session":
				this.openSheet("stats");
				return true;
			case "new":
				location.hash = hrefFor({ name: "new" });
				return true;
			case "resume":
				this.dispatchEvent(new CustomEvent("tk-open-nav", { bubbles: true, composed: true }));
				return true;
			case "copy":
				await this.copyLastReply();
				return true;
			case "fork": {
				if (this.unavailable("fork")) return false;
				const r = await this.run({ type: "get_fork_points" });
				if (!r?.ok) return false;
				this.forkPoints = (r.data as { messages: ForkPoint[] }).messages;
				this.openSheet("fork");
				return true;
			}
			case "clone":
				return !this.unavailable("clone") && this.ok({ type: "clone" });
			case "export": {
				if (this.unavailable("export")) return false;
				const r = await this.run({ type: "export" });
				const file = (r?.data as { name?: string } | undefined)?.name;
				if (!file) return false;
				await this.api.downloadExport(file).catch((e: Error) => toast(e.message, "error"));
				return true;
			}
		}
		return false;
	}

	private async copyLastReply(): Promise<void> {
		const last = this.store?.conv.messages.findLast((m) => m.role === "assistant");
		const text = last ? stripTldr(contentText(last.content)).trim() : ""; // without the TL;DR line
		if (!text) {
			toast("There's no reply to copy yet.");
			return;
		}
		try {
			await navigator.clipboard.writeText(text);
			toast("Copied the last reply.");
		} catch {
			toast("The browser blocked clipboard access.", "error");
		}
	}

	private openSheet(sheet: Sheet): void {
		this.openDialogId = null;
		this.sheet = sheet;
		this.menuStep = "root";
		if (!this.store?.snapshot) void this.run({ type: "attach" }); // models and stats need a running pi
	}

	private openDialog(id: string): void {
		this.sheet = null;
		this.openDialogId = id;
	}

	private answer(id: string, a: DialogAnswer): void {
		const s = this.store;
		if (!s) return;
		s.dialogs = s.dialogs.filter((d) => d.id !== id);
		if (this.openDialogId === id) this.openDialogId = null;
		this.version++;
		this.syncTicker();
		void this.run({ type: "dialog_response", id, ...a });
	}

	// ---- progress panel -------------------------------------------------------

	// A swipe that starts at the right edge and travels left opens the progress drawer.
	private onTouchStart = (e: TouchEvent) => {
		const t = e.touches[0];
		this.swipeFrom = e.touches.length === 1 && t && window.innerWidth - t.clientX <= EDGE ? { x: t.clientX, y: t.clientY } : null;
	};

	private onTouchCancel = () => {
		this.swipeFrom = null;
	};

	private onTouchEnd = (e: TouchEvent) => {
		const from = this.swipeFrom;
		this.swipeFrom = null;
		const t = e.changedTouches[0];
		if (!from || !t || !this.progress || !hasProgress(this.progress.view)) return;
		const dx = t.clientX - from.x;
		if (dx <= -SWIPE && Math.abs(t.clientY - from.y) < Math.abs(dx))
			this.dispatchEvent(new CustomEvent("tk-show-panel", { detail: { panel: "aside" }, bubbles: true, composed: true }));
	};

	// A session has one plan (the store tracks the latest plan path), so the text comes from the store.
	openPlan(): void {
		if (this.progress?.planText != null) {
			this.openDialogId = null;
			this.sheet = "plan";
		}
	}

	// Show a subagent's thread on a history entry of its own.
	openChild(key: string): void {
		location.hash = hrefFor({ name: "subagent", id: this.sessionId, key });
	}

	// ---- scrolling and focus --------------------------------------------------

	private onScroll = (e: Event) => {
		const el = e.target as HTMLElement;
		this.atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
		const delta = el.scrollTop - this.lastScrollTop;
		this.lastScrollTop = el.scrollTop;
		if (el.scrollTop === this.autoScrollTop) return; // our own stick-to-bottom, not the person scrolling
		this.tucked = nextTucked(this.tucked, { top: el.scrollTop, delta });
	};

	// Dragging the chat puts the on-screen keyboard away, as in Messages.
	private onDragStart = {
		handleEvent: (e: TouchEvent) => {
			this.dragFromY = e.touches.length === 1 ? (e.touches[0]?.clientY ?? null) : null;
		},
		passive: true,
	};

	private onDragMove = {
		handleEvent: (e: TouchEvent) => {
			const y = e.touches[0]?.clientY;
			if (this.dragFromY === null || y === undefined || Math.abs(y - this.dragFromY) < DRAG_DISMISS_PX) return;
			this.dragFromY = null;
			if (!document.documentElement.hasAttribute("data-keyboard")) return;
			const ta = this.composer?.renderRoot.querySelector("textarea");
			if (ta && this.composer?.shadowRoot?.activeElement === ta) ta.blur();
		},
		passive: true,
	};

	updated(changed: PropertyValues<this>): void {
		this.jumpToAt();
		if (this.atBottom) {
			const messages = this.renderRoot.querySelector<LitElement>("pi-messages");
			void messages?.updateComplete.then(() => {
				const el = this.renderRoot.querySelector<HTMLElement>(".scroll");
				if (el && this.atBottom) {
					el.scrollTop = el.scrollHeight;
					this.autoScrollTop = el.scrollTop;
				}
			});
		}
		this.syncFocus();
	}

	// Scroll to the message the route asked for and wash it amber, once per (session, at).
	private jumpToAt(): void {
		const n = nextJump({ at: this.at ?? null, jumped: this.jumped, sessionId: this.sessionId, jumpedSession: this.jumpedSession, messages: this.store?.conv.messages.length ?? 0 });
		if (n === null) {
			// The route dropped /at/: forget the jump so the same hit clicked again is a real jump.
			if (this.at == null) {
				this.jumped = null;
				this.jumpedSession = null;
			}
			return;
		}
		this.jumped = n;
		this.jumpedSession = this.sessionId;
		const id = this.sessionId;
		const messages = this.renderRoot.querySelector<LitElement>("pi-messages");
		let snippet: string | null = null;
		try {
			const raw = sessionStorage.getItem("pi-web:jump-snippet");
			sessionStorage.removeItem("pi-web:jump-snippet");
			const j = raw ? (JSON.parse(raw) as { id?: string; at?: number; snippet?: string }) : null;
			if (j && j.id === id && j.at === n && typeof j.snippet === "string") snippet = j.snippet;
		} catch { /* no stored snippet: plain ordinal jump */ }
		const compacted = this.store?.conv.messages.some((m) => m.role === "compactionSummary") ?? false;
		const byOrdinal = shouldJumpByOrdinal(snippet !== null, compacted);
		void messages?.updateComplete.then(() => {
			if (this.sessionId !== id || !byOrdinal) return;
			let target = messages.renderRoot.querySelector<HTMLElement>(`[data-ordinal="${n}"]`);
			if (snippet !== null) {
				// The ordinal may be off in a compacted live session: only land where the passage really is.
				const text = snippet;
				if (!target || !matchesSnippet(target.textContent ?? "", text)) {
					target = [...messages.renderRoot.querySelectorAll<HTMLElement>("[data-ordinal]")].find((el) => matchesSnippet(el.textContent ?? "", text)) ?? null;
				}
			}
			if (!target) return; // nowhere to land: the view (following or not) stays as it was
			this.atBottom = false; // the view stays where the jump put it
			target.scrollIntoView({ block: "center" });
			washJump(target);
		});
		if (!this.childKey) {
			history.replaceState(null, "", hrefFor({ name: "session", id }));
			this.dispatchEvent(new CustomEvent("pi-route-replaced", { detail: { name: "session", id }, bubbles: true, composed: true }));
		}
	}

	// Move focus into a sheet when it opens; give it back to the question card (if still pending) or composer when it closes.
	private syncFocus(): void {
		const dialog = this.store?.dialogs[0];
		const dialogOpen = Boolean(dialog && this.openDialogId === dialog.id);
		const key = dialogOpen ? `dialog:${dialog!.id}` : this.sheet === "menu" ? `menu:${this.menuStep}` : this.sheet;
		if (key === this.openSheetKey) return;
		const was = this.openSheetKey;
		this.openSheetKey = key;
		if (!key) {
			if (was?.startsWith("dialog:") && dialog) {
				this.renderRoot.querySelector<HTMLElement>(".dialog-card")?.focus();
				return;
			}
			const attaching = this.attaching;
			this.attaching = false;
			if (attaching && matchMedia("(pointer: coarse)").matches) return; // the keyboard would cover the file picker
			this.composer?.updateComplete.then(() => this.composer?.renderRoot.querySelector("textarea")?.focus());
			return;
		}
		const sheet = this.renderRoot.querySelector<LitElement>("tk-sheet");
		void sheet?.updateComplete.then(() => {
			const target = sheet.querySelector<HTMLElement>(FOCUSABLE) ?? sheet.renderRoot.querySelector<HTMLElement>("button");
			target?.focus();
		});
	}

	// ---- render ---------------------------------------------------------------

	render() {
		const s = this.store;
		if (!s) return nothing;
		const snap = s.snapshot;
		const firstPrompt = s.conv.messages.find((m) => m.role === "user");
		const heading = sessionTitle({ name: snap?.state.sessionName || s.nameHint, firstPrompt: firstPrompt ? contentText(firstPrompt.content) : null });
		const cwd = snap?.cwd ?? s.cwdHint;
		const statuses = [cwd ? abbreviateCwd(cwd, this.home) : null, ...Object.values(snap?.statuses ?? {})].filter((x): x is string => Boolean(x));
		const dialog = s.dialogs[0];
		const dialogOpen = Boolean(dialog && this.openDialogId === dialog.id);
		// The dot means a preview is running, not that one was ever opened: the bridge reports `preview` in the statuses
		// while its server runs (cleared on shutdown). A terminal session (bridge handle) reports no statuses: it keeps the
		// conversation's word for it. A session read from history has no snapshot and so no running preview.
		const previewLive = this.announcedPreview !== null && (snap?.statuses?.preview !== undefined || snap?.handleKind === "bridge");
		return html`
			${this.dragOver ? html`<div class="drop" aria-hidden="true">drop to attach</div>` : nothing}
			<div class="chat">
				<!-- The chat stays mounted under a thread (hidden, so out of the tab order): the draft and scroll position survive. -->
				${this.childKey
					? html`<pi-child-thread .api=${this.api} .sessionId=${this.sessionId} .childKey=${this.childKey} .heading=${heading} .live=${s.status === "live"}></pi-child-thread>`
					: nothing}
				<!-- The header scrolls with the chat (sticky at the top) so tucking it frees its space for messages. -->
				<div class="scroll" ?hidden=${Boolean(this.childKey)} @scroll=${this.onScroll} @touchstart=${this.onDragStart} @touchmove=${this.onDragMove}>
					<pi-header .store=${s} .version=${this.version} .heading=${heading} ?tucked=${this.tucked} .previewLive=${previewLive} @pi-open-sheet=${(e: CustomEvent<Sheet>) => this.openSheet(e.detail)}></pi-header>
					<pi-messages .conv=${s.conv} .version=${this.version} .loader=${this.loader} .compact=${this.compact}></pi-messages>
				</div>
				${this.childKey ? nothing : this.renderTray(snap)}
				${!this.childKey && dialog
					? html`<div class="dialog-dock">${dialogCard(dialog, s.dialogSeenAt.get(dialog.id) ?? Date.now(), s.dialogs.length, dialogOpen, () => this.openDialog(dialog.id))}</div>`
					: nothing}
				<pi-composer
					?hidden=${Boolean(this.childKey)}
					.streaming=${s.conv.streaming}
					.detached=${s.status === "history"}
					.items=${slashItems(snap?.commands ?? [])}
					.rpcOnlyDisabled=${snap?.handleKind === "bridge"}
					.queue=${s.conv.queue}
					.statuses=${statuses}
					.model=${snap?.state.model ?? null}
					.thinking=${snap?.state.thinkingLevel ?? null}
					.searchFiles=${this.searchFiles}
					.canImages=${Boolean(snap?.state.model?.input.includes("image"))}
					@pi-submit=${this.onSubmit}
					@pi-abort=${this.onAbort}
					@pi-open-sheet=${(e: CustomEvent<Sheet>) => this.openSheet(e.detail)}
				></pi-composer>
			</div>
			${dialog && dialogOpen
				? html`<tk-sheet open heading=${parseDialogTitle(dialog.title).heading || "pi needs an answer"} @tk-close=${() => (this.openDialogId = null)}>
						${dialogSheet(dialog, s.dialogSeenAt.get(dialog.id) ?? Date.now(), (a) => this.answer(dialog.id, a))}
					</tk-sheet>`
				: this.sheet
					? html`<tk-sheet open heading=${SHEET_TITLES[this.sheet]} @tk-close=${() => (this.sheet = null)}>${this.renderSheet(this.sheet, snap)}</tk-sheet>`
					: nothing}
		`;
	}

	private renderSheet(sheet: Sheet, snap: Snapshot | null) {
		if (sheet === "plan") return html`<div class="md plan-doc">${unsafeHTML(renderMarkdown(this.progress?.planText ?? ""))}</div>`;
		if (sheet === "fork")
			return forkSheet(this.forkPoints, (p) => {
				this.sheet = null;
				void this.run({ type: "fork", entryId: p.entryId });
			});
		if (!snap) return html`<p class="hint">starting pi…</p>`;
		if (sheet === "menu") return this.renderMenu(snap);
		if (sheet === "stats") return statsSheet(snap, this.home, this.store?.live.speed() ?? null);
		return modelSheet(snap, {
			pickModel: (m) => {
				this.sheet = null;
				void this.run({ type: "set_model", provider: m.provider, modelId: m.id });
			},
			pickThinking: (level) => void this.run({ type: "set_thinking", level }),
		});
	}

	// The session's type, as the hub lists it; sessions from before types are code.
	private get sessionType(): SessionType {
		return this.list?.sessions.find((s) => s.id === this.sessionId)?.type ?? "code";
	}

	private renderMenu(snap: Snapshot) {
		const step = this.menuStep;
		const model = snap.state.model;
		const menu = chatMenu(
			{
				step,
				canImages: Boolean(model?.input.includes("image")),
				cwd: abbreviateCwd(snap.cwd, this.home),
				cwdFixed: true, // a running session's folder can't change
				cwdHidden: this.sessionType === "chat", // a chat has no folder to show
				model: model ? `${model.name} · ${snap.state.thinkingLevel}` : "—",
				approval: snap.capabilities.dialogs === "terminal" ? null : snap.approvalMode,
				superpowers: superpowersOn(snap),
				compact: this.compact,
				recentCwds: [],
			},
			{
				step: (s) => (this.menuStep = s),
				attach: (kind) => {
					this.attaching = true;
					this.sheet = null;
					this.composer?.pickFiles(kind);
				},
				pickCwd: () => {},
				toggleSuperpowers: () => void this.run({ type: "set_superpowers", on: !superpowersOn(snap) }),
				toggleCompact: () => setCompactMode(!this.compact),
			},
		);
		if (step === "model")
			return html`${menu}${modelSheet(snap, {
				pickModel: (m) => {
					this.menuStep = "root";
					void this.run({ type: "set_model", provider: m.provider, modelId: m.id });
				},
				pickThinking: (level) => void this.run({ type: "set_thinking", level }),
			})}`;
		if (step === "approvals") return html`${menu}${settingsSheet(snap, (mode) => void this.run({ type: "set_approval", mode }))}`;
		return menu;
	}

	private renderTray(snap: Snapshot | null) {
		const widgets = Object.entries(snap?.widgets ?? {});
		if (!widgets.length) return nothing;
		return html`<details class="tray"><summary class="label">extensions (${widgets.length})</summary>${widgets.map(([key, w]) => html`<pre title=${key}>${w.lines.join("\n")}</pre>`)}</details>`;
	}
}
customElements.define("pi-session", PiSession);

// The superpowers switch, as the superpowers extension reports it in the session's statuses.
function superpowersOn(snap: Snapshot): boolean {
	return snap.statuses?.superpowers === "superpowers on";
}
