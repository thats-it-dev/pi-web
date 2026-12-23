import { type TemplateResult, css, html, nothing } from "lit";
import type { ChildState, SubagentChild, Todo } from "../../../shared/src/progress.ts";
import type { PreviewMode } from "../lib/preview-ui.ts";
import { formatElapsed } from "../lib/format.ts";
import type { ProgressView } from "../lib/progress-store.ts";

export interface ProgressOpts {
	now: number;
	selectedKey: string | null;
	openChild: (key: string) => void;
	openPlan: (path: string) => void;
	mode: PreviewMode; // "card": preview links are plain new-tab links
	openPreview: (url: string, label: string) => boolean; // true when the panel took the link
}

const MAX_TODOS = 8;
const MAX_PLAN = 12;
export const GLYPH: Record<ChildState, string> = { running: "◐", done: "✓", failed: "✕", stopped: "■", unknown: "?" };
const ACTIVITY = { working: "working", idle: "idle", waiting: "waiting on you" } as const;

const liveTodos = (todos: Todo[]) => todos.filter((t) => t.status !== "deleted");

// Whether the panel has anything to show. The header's Progress button carries no badge;
// counts (to-dos done/total, running subagents) live in the panel's section headings.
export function hasProgress(view: ProgressView): boolean {
	const todos = view.todos ? liveTodos(view.todos).length : 0;
	return Boolean(view.goal || view.plan || view.pr || todos || view.subagents.recent.length || view.subagents.earlier.length);
}

// At most `max` items, centred on `focus`; returns the slice and how many were left out.
function windowAround<T>(items: T[], focus: number, max: number): { shown: T[]; more: number } {
	if (items.length <= max) return { shown: items, more: 0 };
	const start = Math.min(Math.max(0, focus - Math.floor(max / 2)), items.length - max);
	return { shown: items.slice(start, start + max), more: items.length - max };
}

function goalSection(view: ProgressView) {
	const g = view.goal;
	if (!g) return nothing;
	const tone = g.status === "complete" ? "ok" : g.status === "blocked" || g.status.endsWith("_limited") ? "warn" : "";
	return html`<section>
		<h2 class="label">goal</h2>
		<p class="goal">${g.text}</p>
		<span class="pill ${tone}">${g.status.replaceAll("_", " ")}</span>${g.waiting ? html`<span class="pill waiting">waiting</span>` : nothing}
	</section>`;
}

function planSection(view: ProgressView, opts: ProgressOpts) {
	const p = view.plan;
	if (!p) return nothing;
	const { shown, more } = windowAround(p.tasks.map((t, i) => ({ t, i })), p.current ?? 0, MAX_PLAN);
	const untouched = p.tasks.some((t) => t.total > 0) && p.tasks.every((t) => t.done === 0);
	return html`<section>
		<h2 class="label">plan</h2>
		<div class="file">${p.path.split("/").pop()}</div>
		${untouched ? html`<div class="note">no steps ticked yet</div>` : nothing}
		<ul>
			${shown.map(({ t, i }) => html`<li class="plan-task ${i === p.current ? "current" : ""}"><span class="txt">${t.title}</span><span class="n">${t.done}/${t.total}</span></li>`)}
		</ul>
		${more ? html`<div class="more">+${more} more</div>` : nothing}
		<button class="open-plan u" @click=${() => opts.openPlan(p.path)}>open plan</button>
	</section>`;
}

function todoSection(view: ProgressView) {
	if (!view.todos) return nothing;
	const list = liveTodos(view.todos);
	if (!list.length) return nothing;
	const done = list.filter((t) => t.status === "completed").length;
	const focus = Math.max(0, list.findIndex((t) => t.status === "in_progress"));
	const { shown, more } = windowAround(list, focus, MAX_TODOS);
	return html`<section>
		<h2 class="label">to-dos <span class="count">${done}/${list.length}</span></h2>
		<ul>
			${shown.map((t) => html`<li class="todo ${t.status}"><span class="txt">${t.status === "in_progress" ? (t.activeForm ?? t.subject) : t.subject}</span></li>`)}
		</ul>
		${more ? html`<div class="more">+${more} more</div>` : nothing}
	</section>`;
}

function prSection(view: ProgressView, opts: ProgressOpts) {
	const p = view.pr;
	if (!p) return nothing;
	const link = (href: string, label: string) => html`<a class="link" href=${href} target="_blank" rel="noopener"><span class="txt">${label}</span></a>`;
	// The panel's label names the PR ("PR #12 preview"), not the bare link text: its status line adds "Pages".
	const pr = p.number != null ? `PR #${p.number}` : "PR";
	const previewLink = (href: string, label: string) => {
		const onClick = (e: Event) => {
			if (opts.mode !== "card" && opts.openPreview(href, `${pr} ${label}`)) e.preventDefault();
		};
		return html`<a class="link" href=${href} target="_blank" rel="noopener" @click=${onClick}><span class="txt">${label}</span></a>`;
	};
	return html`<section class="pr">
		<h2 class="label">pr</h2>
		${link(p.url, p.number == null ? (p.title ?? p.url) : `#${p.number}${p.title ? ` · ${p.title}` : ""}`)}
		${p.ci === "passed" ? html`${p.preview ? previewLink(p.preview, "preview") : nothing}${p.gatewayPreview ? previewLink(p.gatewayPreview, "gateway preview") : nothing}` : nothing}
		${p.ci === "running" ? html`<div class="note">CI running…</div>` : nothing}
		${p.ci === "failed" ? html`<div class="note warn">CI failed${p.reason ? `: ${p.reason}` : ""}</div>` : nothing}
		${p.ci === "lost" ? html`<div class="note">CI result lost</div>` : nothing}
	</section>`;
}

function childRow(c: SubagentChild, opts: ProgressOpts) {
	const elapsed = c.startedAt == null || (c.state === "unknown" && c.endedAt == null) ? "" : formatElapsed((c.endedAt ?? opts.now) - c.startedAt);
	return html`<button class="child" aria-current=${c.key === opts.selectedKey ? "true" : nothing} @click=${() => opts.openChild(c.key)}>
		<span class="glyph ${c.state}" role="img" aria-label=${c.state}>${GLYPH[c.state]}</span>
		<span class="txt">${c.agent} · ${c.task}</span>
		<span class="n">${elapsed}</span>
	</button>`;
}

function subagentSection(view: ProgressView, opts: ProgressOpts) {
	const { recent, earlier } = view.subagents;
	if (!recent.length && !earlier.length) return nothing;
	return html`<section>
		<h2 class="label">subagents</h2>
		${recent.map((c) => childRow(c, opts))}
		${earlier.length ? html`<details><summary>earlier (${earlier.length})</summary>${earlier.map((c) => childRow(c, opts))}</details>` : nothing}
	</section>`;
}

// "1h 38m" past an hour; the shared "m s" form below it.
function runTime(ms: number): string {
	return ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m` : formatElapsed(ms);
}

const REJECT_ORDER = ["edit retries", "guard blocks", "failed commands", "other"] as const;

function runSection(view: ProgressView, now: number) {
	const runs = view.runs;
	if (!runs) return nothing;
	const r = runs.current;
	// Between fetches a working run keeps counting; the split catches up on the next fetch.
	const elapsed = r.elapsedMs + (view.activity === "working" ? Math.max(0, now - runs.fetchedAt) : 0);
	const pct = (ms: number) => (elapsed > 0 ? `${Math.min(100, (100 * ms) / elapsed)}%` : "0%");
	const nudges = Object.entries(r.nudges).map(([k, n]) => `${n} ${k}`).join(", ");
	return html`<section class="run">
		<h2 class="label">run <span class="count">${runTime(elapsed)}</span></h2>
		<div class="bar" role="img" aria-label=${`model ${runTime(r.modelMs)}, tools ${runTime(r.toolMs)}`}>
			<span class="model" style="width:${pct(r.modelMs)}"></span><span class="tools" style="width:${pct(r.toolMs)}"></span>
		</div>
		<div class="legend"><span><i class="model"></i>model ${runTime(r.modelMs)}</span><span><i class="tools"></i>tools ${runTime(r.toolMs)}</span></div>
		<div class="stat"><span class="txt">tool calls</span><span class="n">${r.toolCalls}</span></div>
		<div class="stat"><span class="txt">rejected</span><span class="n ${r.rejected ? "warn" : ""}">${r.rejected}</span></div>
		${REJECT_ORDER.filter((k) => r.rejectedBy[k]).map((k) => html`<div class="stat sub"><span class="txt">${k}</span><span class="n">${r.rejectedBy[k]}</span></div>`)}
		${nudges ? html`<div class="stat"><span class="txt">nudges</span><span class="n">${nudges}</span></div>` : nothing}
		<div class="stat"><span class="txt">compactions</span><span class="n">${r.compactions.length ? `${r.compactions.length} · at ${r.compactions.map((t) => `${Math.round(t / 1000)}k`).join(", ")}` : 0}</span></div>
		<div class="stat"><span class="txt">reviewer</span><span class="n ${r.reviewedAt ? "ok" : ""}">${r.reviewedAt ? `ran ${new Date(r.reviewedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "not yet"}</span></div>
		${runs.earlier.length
			? html`<details><summary>earlier runs (${runs.earlier.length})</summary>${runs.earlier.map((e) => html`<div class="stat sub"><span class="txt">${e.label}</span><span class="n">${runTime(e.elapsedMs)}</span></div>`)}</details>`
			: nothing}
	</section>`;
}

export function renderProgress(view: ProgressView, opts: ProgressOpts): TemplateResult {
	return html`<div class="progress">
		<div class="activity ${view.activity}" role="status">${ACTIVITY[view.activity]}</div>
		${goalSection(view)}${planSection(view, opts)}${todoSection(view)}${prSection(view, opts)}${subagentSection(view, opts)}${runSection(view, opts.now)}
	</div>`;
}

export const progressStyles = css`
	.progress { padding: 16px 0 calc(16px + var(--safe-bottom)); }
	.progress .activity { padding: 0 16px 4px; font-size: 0.85rem; color: var(--text-secondary); }
	.progress .activity.waiting { color: var(--accent); }
	.progress h2.label { margin: 0; padding: 12px 16px 4px; font-weight: 400; }
	.progress .count { color: var(--text-muted); font-variant-numeric: tabular-nums; margin-left: 4px; }
	.progress ul { list-style: none; margin: 0; padding: 0; }
	.progress .goal { margin: 0; padding: 4px 16px; font-size: 0.9rem; color: var(--text-primary); overflow-wrap: anywhere; }
	.progress .pill { display: inline-block; margin: 2px 16px; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: 0.72rem; color: var(--text-secondary); }
	.progress .pill.ok { color: var(--success); border-color: var(--success); }
	.progress .pill.warn { color: var(--accent); border-color: var(--accent); }
	.progress .pill.waiting { margin-left: 0; }
	.progress .note { padding: 0 16px 4px; font-size: 0.72rem; color: var(--text-muted); }
	.progress .link { display: flex; padding: 5px 16px; font-size: 0.9rem; min-width: 0; color: var(--primary); text-decoration: none; }
	.progress .link:hover { background: var(--panel); }
	.progress .note.warn { color: var(--accent); }
	.progress .file { padding: 0 16px 4px; font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-secondary); }
	.progress li, .progress .child { display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 5px 16px; font-size: 0.9rem; min-width: 0; color: var(--text-primary); text-align: left; }
	.progress li { border-left: 2px solid transparent; padding-left: 14px; }
	.progress .child { font-family: inherit; font-weight: inherit; line-height: inherit; border: 0; background: none; color: inherit; text-align: left; cursor: pointer; }
	.progress .child:hover { background: var(--panel); }
	.progress .child[aria-current="true"] { background: var(--panel); box-shadow: inset 2px 0 0 var(--primary); }
	.progress .txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.progress .n { flex: none; font-size: 0.72rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
	.progress .plan-task.current { border-left-color: var(--primary); color: var(--primary); font-weight: 500; }
	.progress .todo.in_progress { color: var(--primary); font-weight: 500; }
	.progress .todo.completed { color: var(--text-muted); text-decoration: line-through; }
	.progress .glyph { flex: none; width: 1.2em; text-align: center; color: var(--text-secondary); }
	.progress .glyph.running { color: var(--primary); }
	.progress .glyph.done { color: var(--success); }
	.progress .glyph.failed { color: var(--accent); }
	.progress .more, .progress .open-plan { padding: 4px 16px; font-size: 0.72rem; color: var(--text-muted); }
	.progress .open-plan { color: var(--primary); }
	.progress details, .progress details:last-of-type { margin-top: 2px; border: 0; padding: 0; }
	.progress details > :not(summary) { margin-top: 0; }
	.progress .bar { display: flex; height: 6px; margin: 6px 16px 2px; border-radius: 999px; overflow: hidden; background: var(--panel); }
	.progress .bar .model, .progress .legend i.model { background: var(--primary); }
	.progress .bar .tools, .progress .legend i.tools { background: var(--text-muted); }
	.progress .legend { display: flex; gap: 12px; padding: 2px 16px 6px; font-size: 0.72rem; color: var(--text-secondary); }
	.progress .legend i { display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 2px; }
	.progress .stat { display: flex; align-items: baseline; gap: 8px; padding: 4px 16px; font-size: 0.9rem; min-width: 0; }
	.progress .stat.sub { padding-left: 28px; font-size: 0.82rem; color: var(--text-secondary); }
	.progress .n.warn { color: var(--accent); }
	.progress .n.ok { color: var(--success); }
	.progress summary { cursor: pointer; padding: 5px 16px; min-height: 0; font-weight: 400; font-size: 0.85rem; color: var(--text-secondary); }
`;
