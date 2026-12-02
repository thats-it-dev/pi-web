import { LitElement, css, html } from "lit";
import { sharedStyles } from "./styles.ts";
import { nextTabIndex } from "./tabs.ts";

let seq = 0;

/**
 * Accessible tab strip with optional slotted panels (`role="tablist"` + roving tabindex + arrow keys).
 *
 *     <tk-tabs value="overview" label="Sections" @tk-tab-change=${(e) => (this.tab = e.detail.value)}>
 *       <button slot="tab" data-tab="overview">Overview</button>
 *       <button slot="tab" data-tab="history">History</button>
 *       <section data-panel="overview">...</section>
 *       <section data-panel="history">...</section>
 *     </tk-tabs>
 *
 * Works with or without `[data-panel]` children (omit panels to drive conditional rendering in Lit).
 */
export class TkTabs extends LitElement {
	static properties = {
		value: { type: String, reflect: true },
		label: { type: String },
	};
	declare value: string;
	declare label: string;

	static styles = [
		sharedStyles,
		css`
			:host { display: block; min-width: 0; }
			.bar {
				display: flex; align-items: center; gap: 18px;
				border-bottom: 1px solid var(--line);
				overflow-x: auto; scrollbar-width: none;
			}
			.bar::-webkit-scrollbar { display: none; }
			::slotted([slot="tab"]) {
				position: relative; flex: none;
				padding: 10px 2px; min-height: 40px;
				font: inherit; font-size: 0.92rem; font-weight: 500;
				color: var(--text-muted); background: none; border: 0; cursor: pointer;
				white-space: nowrap; transition: color 0.18s ease-out;
			}
			::slotted([slot="tab"]:hover) { color: var(--text-primary); }
			::slotted([slot="tab"][aria-selected="true"]) { color: var(--text-primary); }
			::slotted([slot="tab"][aria-selected="true"])::after {
				content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 2px;
				background: var(--primary);
			}
			::slotted([slot="tab"]:disabled) { opacity: 0.45; cursor: default; }
			.panels { margin-top: 14px; }
			::slotted([data-panel][hidden]) { display: none !important; }
		`,
	];

	private uid = `tk-tabs-${++seq}`;

	constructor() {
		super();
		this.value = "";
		this.label = "";
	}

	private tabs(): HTMLElement[] {
		const slot = this.renderRoot.querySelector('slot[name="tab"]') as HTMLSlotElement | null;
		return (slot?.assignedElements({ flatten: true }) ?? []).filter((el): el is HTMLElement => el instanceof HTMLElement);
	}

	private panels(): HTMLElement[] {
		const slot = this.renderRoot.querySelector("slot:not([name])") as HTMLSlotElement | null;
		return (slot?.assignedElements({ flatten: true }) ?? []).filter(
			(el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute("data-panel"),
		);
	}

	private keyOf(el: HTMLElement, i: number): string {
		return el.dataset.tab ?? el.getAttribute("value") ?? String(i);
	}

	private isDisabled(el: HTMLElement): boolean {
		return el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
	}

	private select(next: string, notify = true): void {
		if (this.value === next) return;
		this.value = next;
		this.sync();
		if (notify) this.dispatchEvent(new CustomEvent<{ value: string }>("tk-tab-change", { detail: { value: next }, bubbles: true, composed: true }));
	}

	private onTabClick = (e: Event): void => {
		const tabs = this.tabs();
		const target = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && tabs.includes(n));
		if (!target || this.isDisabled(target)) return;
		const i = tabs.indexOf(target);
		this.select(this.keyOf(target, i));
	};

	private onKeydown = (e: KeyboardEvent): void => {
		const tabs = this.tabs();
		const enabled = tabs.map((t) => !this.isDisabled(t));
		const current = Math.max(0, tabs.findIndex((t, i) => this.keyOf(t, i) === this.value));
		const next = nextTabIndex(current, e.key, enabled);
		if (next === undefined) return;
		e.preventDefault();
		const el = tabs[next];
		el.focus();
		this.select(this.keyOf(el, next));
	};

	private onSlotChange = (): void => {
		this.sync();
	};

	protected updated(): void {
		this.sync();
	}

	private sync(): void {
		const tabs = this.tabs();
		if (tabs.length === 0) return;
		let active = this.value;
		if (!active || !tabs.some((t, i) => this.keyOf(t, i) === active && !this.isDisabled(t))) {
			const firstIdx = tabs.findIndex((t) => !this.isDisabled(t));
			if (firstIdx >= 0) {
				active = this.keyOf(tabs[firstIdx], firstIdx);
				if (this.value !== active) this.value = active;
			}
		}
		const panels = this.panels();
		const panelByKey = new Map<string, HTMLElement>();
		for (const p of panels) {
			const k = p.dataset.panel ?? "";
			if (!p.id) p.id = `${this.uid}-panel-${k}`;
			p.setAttribute("role", "tabpanel");
			panelByKey.set(k, p);
		}
		tabs.forEach((t, i) => {
			const k = this.keyOf(t, i);
			const selected = k === active;
			if (!t.id) t.id = `${this.uid}-tab-${k}`;
			t.setAttribute("role", "tab");
			t.setAttribute("aria-selected", String(selected));
			t.setAttribute("tabindex", selected ? "0" : "-1");
			t.classList.toggle("on", selected);
			const panel = panelByKey.get(k);
			if (panel) {
				t.setAttribute("aria-controls", panel.id);
				panel.setAttribute("aria-labelledby", t.id);
				panel.hidden = !selected;
			}
		});
		const wrap = this.renderRoot.querySelector(".panels") as HTMLElement | null;
		if (wrap) wrap.hidden = panels.length === 0;
	}

	render() {
		return html`
			<div class="bar" role="tablist" aria-label=${this.label || "Tabs"} @click=${this.onTabClick} @keydown=${this.onKeydown}>
				<slot name="tab" @slotchange=${this.onSlotChange}></slot>
			</div>
			<div class="panels"><slot @slotchange=${this.onSlotChange}></slot></div>
		`;
	}
}

if (!customElements.get("tk-tabs")) customElements.define("tk-tabs", TkTabs);
