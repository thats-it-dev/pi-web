import { type TemplateResult, css, html, nothing } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { AgentMessage, ContentBlock, Conversation, ToolRun } from "../../../shared/src/protocol.ts";
import { blocksText, formatTokens, parseArgsRaw, summarizeToolArgs, truncateOutput, wordCount } from "../lib/format.ts";
import { stripTldr } from "../../../shared/src/tldr.ts";
import { parseAttachments } from "../../../shared/src/attachments.ts";
import type { ImageLoader } from "../lib/image-loader.ts";
import { previewMode } from "../lib/preview-ui.ts";
import { renderMarkdown, renderMarkdownUncached } from "../lib/markdown.ts";

type ToolCall = Extract<ContentBlock, { type: "toolCall" }>;
type Results = Map<string, AgentMessage>;
type ImageContent = Extract<ContentBlock, { type: "image" }>;

// The whole conversation re-renders on every streaming delta, so work on
// completed messages is memoized per object: they are never mutated once they
// land in conv.messages (and tool runs are replaced, not mutated). The
// streaming partial is mutated in place, so it is never memoized.
const memos = new WeakMap<WeakKey, Map<string, unknown>>();
function memo<T>(key: WeakKey, slot: string, compute: () => T): T {
	let m = memos.get(key);
	if (!m) memos.set(key, (m = new Map()));
	if (!m.has(slot)) m.set(slot, compute());
	return m.get(slot) as T;
}

function markdown(text: string, key: WeakKey | null) {
	return unsafeHTML(key ? memo(key, "md", () => renderMarkdown(text)) : renderMarkdownUncached(text));
}

function imagesOf(content: unknown): ImageContent[] {
	return Array.isArray(content) ? content.filter((b): b is ImageContent => Boolean(b) && b.type === "image") : [];
}

function thumbs(images: ImageContent[], loader: ImageLoader | null, alt: string) {
	return images.map((i) => html`<pi-image .block=${i} .loader=${loader} .alt=${alt} .variant=${"thumb"}></pi-image>`);
}

export function renderConversation(conv: Conversation, loader: ImageLoader | null = null, compact = false): TemplateResult {
	const results: Results = new Map();
	for (const m of conv.messages) if (m.role === "toolResult" && typeof m.toolCallId === "string") results.set(m.toolCallId, m);
	if (compact) return renderCompactConversation(conv, results, loader);
	// A message's ordinal counts user/assistant messages only, in order; the hub's search index counts the same way.
	let ordinal = 0;
	return html`${conv.messages.map((m) => renderMessage(m, results, conv.tools, loader, m.role === "user" || m.role === "assistant" ? ordinal++ : null))}${conv.partial ? renderAssistant(conv.partial, results, conv.tools, true, loader, null) : nothing}`;
}

type WorkGroup = {
	items: TemplateResult[];
	toolCount: number;
	errorCount: number;
	runningCount: number;
	redactedCount: number;
	thinkingCount: number;
	singleThinking: { summary: string; body: string } | null;
	phase: "working" | "thinking";
};

function plural(n: number, word: string): string {
	return `${n} ${n === 1 ? word : `${word}s`}`;
}

function renderCompactConversation(conv: Conversation, results: Results, loader: ImageLoader | null): TemplateResult {
	const out: TemplateResult[] = [];
	let group: WorkGroup | null = null;
	const ensureGroup = (): WorkGroup =>
		(group ??= { items: [], toolCount: 0, errorCount: 0, runningCount: 0, redactedCount: 0, thinkingCount: 0, singleThinking: null, phase: "working" });

	const flushGroup = (trailing: boolean) => {
		if (!group) return;
		const g = group;
		group = null;
		const active = g.runningCount > 0 || (trailing && conv.streaming);
		// A single thinking block with no tool calls renders directly as a one-click disclosure (no nested <details>).
		if (g.toolCount === 0 && g.thinkingCount === 1 && g.redactedCount === 0 && g.singleThinking) {
			out.push(html`<details class="think ${active ? "live" : ""}">
				<summary>${active ? html`<span class="spin" aria-hidden="true"></span><span>thinking…</span>` : g.singleThinking.summary}</summary>
				<div class="think-body">${g.singleThinking.body}</div>
			</details>`);
			return;
		}
		if (!active && g.toolCount === 0 && g.items.length === 0 && g.redactedCount > 0) {
			out.push(html`<div class="note">thinking (redacted)</div>`);
			return;
		}
		const hasItems = g.items.length > 0;
		const status = g.phase === "thinking" && g.runningCount === 0 ? "thinking…" : "working…";
		const label = active
			? g.toolCount > 0
				? `${status} · ${plural(g.toolCount, "tool call")}`
				: status
			: g.toolCount > 0
				? `worked · ${plural(g.toolCount, "tool call")}`
				: "thinking";
		out.push(html`<details class="work ${active ? "live" : ""} ${hasItems ? "" : "bare"}">
			<summary>
				${active ? html`<span class="spin" aria-hidden="true"></span>` : html`<span class="work-chev" aria-hidden="true"></span>`}
				<span class="work-label">${label}</span>
				${g.errorCount > 0 ? html`<span class="work-err">· ${plural(g.errorCount, "error")}</span>` : nothing}
				${active && hasItems ? html`<span class="work-chev" aria-hidden="true"></span>` : nothing}
			</summary>
			${hasItems ? html`<div class="work-body">${g.items}</div>` : nothing}
		</details>`);
	};

	const processAssistant = (m: AgentMessage, streaming: boolean, ordinal: number | null) => {
		const blocks = Array.isArray(m.content) ? m.content : [];
		const level = typeof m.thinkingLevel === "string" ? m.thinkingLevel : null;
		const lastText = blocks.findLastIndex((b) => b?.type === "text");
		let claimedOrdinal = false;
		let visible: TemplateResult[] = [];
		const flushVisible = () => {
			if (!visible.length) return;
			const items = visible;
			visible = [];
			const ord = !claimedOrdinal && ordinal !== null ? ordinal : nothing;
			claimedOrdinal = true;
			out.push(html`<div class="assistant" data-ordinal=${ord}>${items}</div>`);
		};
		for (let i = 0; i < blocks.length; i++) {
			const b = blocks[i];
			if (!b) continue;
			if (b.type === "thinking") {
				const t = renderThinkingParts(b, level, streaming);
				if (!t) continue;
				flushVisible();
				const g = ensureGroup();
				g.phase = "thinking";
				if (t.kind === "thinking") {
					g.items.push(t.tpl);
					g.thinkingCount++;
					g.singleThinking = g.thinkingCount === 1 ? { summary: t.summary, body: t.body } : null;
				} else {
					g.redactedCount++;
				}
				continue;
			}
			if (b.type === "text") {
				const raw = String(b.text ?? "");
				const text = i === lastText ? stripTldr(raw) : raw;
				if (!text.trim()) continue;
				flushGroup(false);
				visible.push(html`<div class="md">${markdown(text, streaming ? null : b)}</div>`);
				continue;
			}
			if (b.type === "toolCall") {
				const p = renderToolParts(b, results.get(b.id), conv.tools[b.id], streaming, loader);
				if (p.kind === "visible") {
					flushGroup(false);
					visible.push(p.tpl);
				} else {
					flushVisible();
					const g = ensureGroup();
					g.items.push(p.tpl);
					g.toolCount++;
					if (!p.done) g.runningCount++;
					if (p.done && p.isError) g.errorCount++;
					g.phase = "working";
					if (p.card) {
						flushGroup(false);
						visible.push(p.card);
					}
				}
			}
		}
		if (m.stopReason === "error") {
			flushGroup(false);
			visible.push(html`<div class="err" role="alert">${String(m.errorMessage ?? "The model returned an error.")}</div>`);
		}
		if (m.stopReason === "aborted") {
			flushGroup(false);
			visible.push(html`<div class="note">stopped</div>`);
		}
		if (streaming && blocks.length === 0) {
			flushVisible();
			ensureGroup().phase = "working";
		}
		if (!streaming && level === "off" && m.stopReason === "stop") {
			visible.push(html`<div class="note">no thinking</div>`);
		}
		flushVisible();
	};

	let ordinal = 0;
	let lastVisibleRole: string | null = null;
	for (const m of conv.messages) {
		if (m.role === "toolResult") continue;
		if (m.role === "assistant") {
			lastVisibleRole = "assistant";
			processAssistant(m, false, ordinal++);
			continue;
		}
		flushGroup(false);
		const ord = m.role === "user" ? ordinal++ : null;
		lastVisibleRole = m.role;
		const rendered = renderMessage(m, results, conv.tools, loader, ord);
		if (rendered !== nothing) out.push(rendered);
	}
	if (conv.partial) {
		processAssistant(conv.partial, true, null);
	} else if (!group && conv.streaming && lastVisibleRole === "user") {
		ensureGroup().phase = "working";
	}
	flushGroup(true);
	return html`${out}`;
}

function renderMessage(m: AgentMessage, results: Results, tools: Record<string, ToolRun>, loader: ImageLoader | null, ordinal: number | null) {
	switch (m.role) {
		case "user":
			return renderUser(m, loader, ordinal);
		case "assistant":
			return renderAssistant(m, results, tools, false, loader, ordinal);
		case "bashExecution":
			return renderBash(m);
		case "compactionSummary":
			return html`<details class="marker"><summary>compacted · ${formatTokens(Number(m.tokensBefore ?? 0))} tokens summarized</summary><div class="md">${markdown(String(m.summary ?? ""), m)}</div></details>`;
		case "branchSummary":
			return html`<details class="marker"><summary>summary of another branch</summary><div class="md">${markdown(String(m.summary ?? ""), m)}</div></details>`;
		case "custom":
			return m.display === false ? nothing : html`<div class="custom"><span class="label">${String(m.customType ?? "extension")}</span> ${blocksText(m.content)}</div>`;
		default:
			return nothing; // toolResult renders inside its tool card; system is never shown
	}
}

// Lucide icon (ISC): paperclip.
const CLIP = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>`;

function renderUser(m: AgentMessage, loader: ImageLoader | null, ordinal: number | null) {
	const images = imagesOf(m.content);
	// A message that carried files: the hub's attachments block becomes chips, and its inlined contents stay out of the bubble.
	const attached = parseAttachments(blocksText(m.content));
	return html`<div class="user" data-ordinal=${ordinal ?? nothing}>${attached ? attached.text : blocksText(m.content)}${
		attached?.files.length
			? html`<div class="files">${attached.files.map((f) => html`<span class="chip file" title=${f.path}>${CLIP}<span class="name">${f.name}</span><span class="size">${f.sizeLabel}</span></span>`)}</div>`
			: nothing
	}${images.length ? html`<div class="imgs">${thumbs(images, loader, "attached image")}</div>` : nothing}</div>`;
}

function renderThinkingParts(b: Extract<ContentBlock, { type: "thinking" }>, level: string | null, streaming: boolean): { kind: "thinking"; summary: string; body: string; tpl: TemplateResult } | { kind: "redacted" } | null {
	const thinking = String(b.thinking ?? "");
	if (thinking.trim()) {
		const words = streaming ? wordCount(thinking) : memo(b, "words", () => wordCount(thinking));
		const summary = `thinking · ${level ? `${level} · ` : ""}${words} words`;
		return { kind: "thinking", summary, body: thinking, tpl: html`<details class="think"><summary>${summary}</summary><div class="think-body">${thinking}</div></details>` };
	}
	return b.redacted ? { kind: "redacted" } : null;
}

function renderAssistant(m: AgentMessage, results: Results, tools: Record<string, ToolRun>, streaming: boolean, loader: ImageLoader | null, ordinal: number | null) {
	const blocks = Array.isArray(m.content) ? m.content : [];
	// The level this reply was actually sent at (a router like flash-auto picks it per prompt); pi records it on message_end.
	const level = typeof m.thinkingLevel === "string" ? m.thinkingLevel : null;
	// The agent's closing TL;DR line feeds push notifications; the chat doesn't repeat it.
	const lastText = blocks.findLastIndex((b) => b?.type === "text");
	return html`<div class="assistant" data-ordinal=${ordinal ?? nothing}>
		${blocks.map((b, i) => {
			if (!b) return nothing;
			if (b.type === "thinking") {
				const t = renderThinkingParts(b, level, streaming);
				if (!t) return nothing;
				return t.kind === "thinking" ? t.tpl : html`<div class="note">thinking (redacted)</div>`;
			}
			if (b.type === "text") {
				const raw = String(b.text ?? "");
				const text = i === lastText ? stripTldr(raw) : raw;
				return text.trim() ? html`<div class="md">${markdown(text, streaming ? null : b)}</div>` : nothing;
			}
			if (b.type === "toolCall") return renderTool(b, results.get(b.id), tools[b.id], streaming, loader);
			return nothing;
		})}
		${m.stopReason === "error" ? html`<div class="err" role="alert">${String(m.errorMessage ?? "The model returned an error.")}</div>` : nothing}
		${m.stopReason === "aborted" ? html`<div class="note">stopped</div>` : nothing}
		${streaming && blocks.length === 0 ? html`<div class="note">working…</div>` : nothing}
		${!streaming && level === "off" && m.stopReason === "stop" ? html`<div class="note">no thinking</div>` : nothing}
	</div>`;
}

function toolArgs(call: ToolCall): { summary: string; json: string } {
	const args = call.arguments && Object.keys(call.arguments).length ? call.arguments : parseArgsRaw(call.argsRaw);
	return { summary: summarizeToolArgs(call.name, args), json: Object.keys(args).length ? JSON.stringify(args, null, 2) : "" };
}

// A finished show_image call is a figure in the flow, not a collapsed card.
function renderShowImage(call: ToolCall, image: ImageContent, loader: ImageLoader | null) {
	const args = call.arguments && Object.keys(call.arguments).length ? call.arguments : parseArgsRaw(call.argsRaw);
	const caption = typeof args.caption === "string" ? args.caption.trim() : "";
	const path = typeof args.path === "string" ? args.path : "";
	return html`<figure class="shot">
		<pi-image .block=${image} .loader=${loader} .alt=${caption || path || "image"} .variant=${"figure"}></pi-image>
		${caption ? html`<figcaption>${caption}</figcaption>` : nothing}
		<div class="shot-tool">show_image · ${path}</div>
	</figure>`;
}

type PreviewCard = { url: string; label: string; kind: "dev" | "static" | "pages" | "emulator" };

// A finished preview call: a card with an Open button (the app focuses the Preview tab; a phone follows the link) and
// the preview's label. The host is not shown: the card is what Michael taps, and the URL made it wider than a phone.
export function renderPreviewCard(d: PreviewCard, onOpen?: (d: PreviewCard, el: Element) => boolean) {
	return html`<div class="preview-card"><a class="btn" href=${d.url} target="_blank" rel="noopener" @click=${(e: Event) => {
		if (onOpen?.(d, e.currentTarget as Element)) e.preventDefault();
	}}>Open preview</a><span class="txt">${d.label}</span></div>`;
}

function renderReplyPreviewCard(card: PreviewCard) {
	return renderPreviewCard(card, (c, el) => {
		// The app cancels the event when it has the preview to show; otherwise (stopped, or a phone) the link opens it.
		const ev = new CustomEvent("pi-open-preview", { detail: c, bubbles: true, composed: true, cancelable: true });
		el.dispatchEvent(ev);
		return previewMode(window.innerWidth) !== "card" && ev.defaultPrevented;
	});
}

type ToolRender =
	| { kind: "visible"; tpl: TemplateResult }
	| { kind: "tool"; tpl: TemplateResult; done: boolean; isError: boolean; card: TemplateResult | null };

function renderToolParts(call: ToolCall, result: AgentMessage | undefined, run: ToolRun | undefined, streaming: boolean, loader: ImageLoader | null): ToolRender {
	const done = Boolean(result) || run?.running === false;
	const isError = result ? Boolean(result.isError) : Boolean(run?.isError);
	const content = result?.content ?? run?.result?.content;
	if (call.name === "show_image" && done && !isError) {
		const details = (result?.details ?? run?.result?.details) as { image?: ImageContent } | undefined;
		const image = imagesOf(content)[0] ?? (details?.image && details.image.type === "image" ? details.image : undefined);
		if (image) return { kind: "visible", tpl: renderShowImage(call, image, loader) };
	}
	if (call.name === "preview" && done && !isError) {
		const d = (result?.details ?? run?.result?.details) as { url?: string; label?: string; kind?: "dev" | "static"; stopped?: boolean } | undefined;
		if (d && !d.stopped && typeof d.url === "string" && d.kind) return { kind: "visible", tpl: renderReplyPreviewCard({ url: d.url, label: d.label ?? "", kind: d.kind }) };
	}
	const args = streaming ? toolArgs(call) : memo(call, "args", () => toolArgs(call));
	const status = !done ? "running" : isError ? "error" : "ok";
	const source = result ?? run;
	const output = source ? memo(source, "out", () => truncateOutput(blocksText(result?.content ?? run?.result?.content ?? run?.partialResult?.content))) : "";
	const images = imagesOf(content);
	// A bash run that opened the emulator preview (the bridge's install hook) carries it: on a phone the card is its only way in.
	const opened = call.name === "bash" && done ? ((result?.details ?? run?.result?.details) as { preview?: { url?: unknown; label?: unknown } } | undefined)?.preview : undefined;
	const card = opened && typeof opened.url === "string" ? renderReplyPreviewCard({ url: opened.url, label: typeof opened.label === "string" ? opened.label : "", kind: "emulator" }) : null;
	const tpl = html`<details class="tool ${status}">
		<summary>
			<span class="st" aria-label=${status}>${status === "ok" ? "✓" : status === "error" ? "✗" : html`<span class="spin"></span>`}</span>
			<span class="name">${call.name}</span>
			<code>${args.summary}</code>
		</summary>
		${args.json ? html`<pre class="args">${args.json}</pre>` : nothing}
		${output ? html`<pre class="out">${output}</pre>` : nothing}
		${images.length ? html`<div class="imgs thumbs">${thumbs(images, loader, `image from ${call.name}`)}</div>` : nothing}
	</details>`;
	return { kind: "tool", tpl, done, isError, card };
}

function renderTool(call: ToolCall, result: AgentMessage | undefined, run: ToolRun | undefined, streaming: boolean, loader: ImageLoader | null) {
	const p = renderToolParts(call, result, run, streaming, loader);
	return p.kind === "visible" ? p.tpl : html`${p.tpl}${p.card ?? nothing}`;
}

function renderBash(m: AgentMessage) {
	const ok = m.exitCode === 0;
	return html`<details class="tool ${ok ? "ok" : "error"}">
		<summary><span class="st">$</span><code>${String(m.command ?? "")}</code>${m.excludeFromContext ? html`<span class="label">not in context</span>` : nothing}</summary>
		<pre class="out">${truncateOutput(String(m.output ?? ""))}</pre>
	</details>`;
}

// Rendered markdown (.md): the messages use it, and so does the plan sheet.
export const markdownStyles = css`
	.md { overflow-wrap: anywhere; line-height: 1.6; min-width: 0; }
	.md > :first-child { margin-top: 0; }
	.md > :last-child { margin-bottom: 0; }
	.md p, .md ul, .md ol { margin: 0 0 0.7em; }
	.md h1, .md h2, .md h3, .md h4 { font-family: var(--font-display); font-weight: 600; line-height: 1.25; margin: 1em 0 0.4em; font-size: 1.1em; }
	.md pre { background: var(--code-bg); padding: 10px 12px; border-radius: 6px; overflow-x: auto; font-family: var(--font-mono); font-size: 0.85em; }
	.md code { font-family: var(--font-mono); font-size: 0.9em; background: var(--code-bg); padding: 1px 4px; border-radius: 2px; }
	.md pre code { background: none; padding: 0; }
	.md blockquote { border-left: 3px solid var(--line); margin: 0 0 0.7em; padding-left: 12px; color: var(--text-secondary); }
	.md table { border-collapse: collapse; display: block; max-width: 100%; overflow-x: auto; overscroll-behavior-x: contain; margin-bottom: 0.7em; background: linear-gradient(to right, var(--bg) 80%, rgba(0,0,0,0)) left center, linear-gradient(to left, var(--bg) 80%, rgba(0,0,0,0)) right center, linear-gradient(to right, rgba(0,0,0,0), var(--line)) left center, linear-gradient(to left, rgba(0,0,0,0), var(--line)) right center; background-repeat: no-repeat; background-size: 20px 100%, 20px 100%, 10px 100%, 10px 100%; background-attachment: local, local, scroll, scroll; }
	.md th, .md td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; }
	/* narrow screens: restack rows into label/value cards (labels from td[data-label]) */
	@media (max-width: 640px) {
		.md table { width: 100%; overflow: visible; background: none; }
		.md table thead { display: none; }
		.md table tr { display: block; border: 1px solid var(--line); border-radius: var(--radius); padding: 4px 10px; margin: 0 0 8px; }
		.md table td { display: flex; gap: 8px; align-items: baseline; border: none; padding: 3px 0; }
		.md table td::before { content: attr(data-label); font-weight: 600; color: var(--text-secondary); flex: none; }
	}
`;

// The preview card: in the reply and in the Preview tab on a phone.
export const previewCardStyles = css`
	.preview-card { display: inline-flex; max-width: 100%; justify-self: start; box-sizing: border-box; gap: 12px; align-items: center; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--radius); margin: 6px 0; }
	.preview-card .txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.9rem; color: var(--text-secondary); }
`;

type Washable = Pick<HTMLElement, "classList" | "offsetWidth" | "addEventListener" | "removeEventListener">;

// Wash a jumped-to message amber, then drop the class: lit reuses elements, so a lingering .jump would outlive the
// fade or move to another message on re-render. Reduced motion has no animation to end, so a short timer drops it.
export function washJump(el: Washable, reduced = matchMedia("(prefers-reduced-motion: reduce)").matches, later: (f: () => void, ms: number) => unknown = setTimeout): void {
	const done = () => {
		el.removeEventListener("animationend", onEnd);
		el.classList.remove("jump");
	};
	const onEnd = (e: Event) => {
		if ((e as AnimationEvent).animationName === "jump-fade") done();
	};
	el.classList.remove("jump");
	void el.offsetWidth; // restart the wash on a repeat jump
	el.classList.add("jump");
	if (reduced) later(done, 300);
	else el.addEventListener("animationend", onEnd);
}

export const messageStyles = css`
	:host { display: grid; gap: 14px; padding: 16px 18px 28px; max-width: 760px; margin: 0 auto; width: 100%; align-content: start; }
	.user { justify-self: end; max-width: 85%; border-right: 3px solid var(--primary); padding: 2px 12px 2px 0; font-family: var(--font-quote); white-space: pre-wrap; overflow-wrap: anywhere; }
	.jump { border-left: 2px solid var(--primary); background: linear-gradient(90deg, color-mix(in srgb, var(--primary) 18%, transparent), transparent 70%); animation: jump-fade 3s ease-out forwards; }
	@keyframes jump-fade { to { background: transparent; } }
	@media (prefers-reduced-motion: reduce) { .jump { animation: none; background: transparent; } }
	.imgs { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; margin-top: 6px; }
	.files { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; margin-top: 6px; font-family: var(--font); white-space: normal; }
	.chip.file { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: var(--radius); padding: 3px 8px; font-size: 0.78rem; max-width: 100%; }
	.chip.file svg { width: 14px; height: 14px; flex: none; color: var(--text-secondary); }
	.chip.file .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 14rem; }
	.chip.file .size { color: var(--text-muted); flex: none; }
	.imgs.thumbs { justify-content: flex-start; padding: 0 9px 8px; }
	.shot { margin: 0; display: grid; gap: 4px; min-width: 0; justify-items: start; }
	.shot pi-image { justify-self: stretch; max-width: 100%; max-height: 70vh; } /* the column's width, not the image's: small screenshots scale up */
	.shot figcaption { color: var(--text-secondary); line-height: 1.4; overflow-wrap: anywhere; }
	${previewCardStyles}
	.shot-tool { font-size: 0.82em; color: var(--text-muted); font-family: var(--font-mono); overflow-wrap: anywhere; }
	.assistant { display: grid; gap: 8px; min-width: 0; }
	${markdownStyles}
	/* Reset sharedStyles' accordion <details>/<summary> rules: chat disclosures (.tool, .think, .marker) have their own layout. */
	details, details:last-of-type { border: 0; padding: 0; }
	details > summary { display: block; min-height: 0; font-weight: inherit; color: inherit; cursor: pointer; list-style: none; }
	details > summary::-webkit-details-marker { display: none; }
	details > summary::after { content: none; }
	details > :not(summary) { margin-top: 0; }
	.think summary { font-size: 0.82em; color: var(--text-muted); font-style: italic; }
	.think.live summary { display: inline-flex; align-items: center; gap: 7px; }
	.think-body { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.85em; color: var(--text-secondary); border-left: 2px solid var(--line); padding-left: 10px; margin-top: 4px; }
	details.work { min-width: 0; }
	details.work > summary { display: inline-flex; align-items: center; gap: 7px; font-size: 0.82em; color: var(--text-muted); font-style: italic; user-select: none; }
	details.work > summary:hover { color: var(--text-secondary); }
	details.work.bare > summary { cursor: default; pointer-events: none; }
	.work-chev { display: inline-block; width: 6px; height: 6px; flex: none; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s ease-out; margin-right: 1px; }
	details.work[open] > summary .work-chev { transform: rotate(45deg); }
	.work-err { color: var(--accent); font-style: normal; font-weight: 500; }
	.work-body { display: grid; gap: 6px; margin-top: 6px; padding-left: 10px; border-left: 2px solid var(--line); min-width: 0; }
	details.tool { border: 1px solid var(--line); border-radius: var(--radius); font-size: 0.82em; min-width: 0; }
	details.tool summary { display: flex; gap: 8px; align-items: center; justify-content: flex-start; padding: 5px 9px; background: var(--panel); min-width: 0; }
	.tool .name { font-weight: 600; flex: none; }
	.tool code { font-family: var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; color: var(--text-secondary); }
	.tool.ok .st { color: var(--success); font-weight: 700; }
	.tool.error .st { color: var(--accent); font-weight: 700; }
	.tool pre { margin: 0; padding: 8px 9px; font-family: var(--font-mono); font-size: 0.92em; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 360px; overflow: auto; color: var(--text-secondary); }
	.tool pre.args { border-bottom: 1px solid var(--line); }
	.spin { display: inline-block; width: 10px; height: 10px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.8s linear infinite; vertical-align: -1px; }
	@keyframes spin { to { transform: rotate(360deg); } }
	.err { color: var(--accent); font-size: 0.9em; border-left: 3px solid var(--accent); padding-left: 10px; overflow-wrap: anywhere; }
	.note { font-size: 0.8em; color: var(--text-muted); font-style: italic; }
	details.marker { border-top: 1px dashed var(--line); padding-top: 6px; }
	.marker summary, .custom { font-size: 0.8em; color: var(--text-muted); }
	/* An extension's text (bg_bash output, say) can carry runs with no break opportunity; they wrap rather than widen the column. */
	.custom { overflow-wrap: anywhere; min-width: 0; }
	.marker summary { font-family: var(--font-display); letter-spacing: 0.06em; }
`;
