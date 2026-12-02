import { LitElement, css, html, nothing } from "lit";
import { compact } from "./format.ts";
import "./tk-sparkline.ts";

// One stat tile: label, big value, optional change line, optional link/hint, and (when wide) a sparkline.
export class TkStat extends LitElement {
	static properties = {
		label: { type: String },
		value: { attribute: true },
		unit: { type: String },
		change: { type: String },
		good: { type: String },
		trend: { attribute: false },
		wide: { type: Boolean, reflect: true },
		href: { type: String, reflect: true },
		hint: { type: String },
	};
	declare label: string;
	declare value: string | number;
	declare unit: string;
	declare change: string;
	declare good: "up" | "down" | "";
	declare trend: number[];
	declare wide: boolean;
	declare href: string;
	declare hint: string;

	static styles = css`
		:host {
			display: block; box-sizing: border-box; min-width: 0;
			background: var(--panel); border-radius: var(--radius); padding: 8px 10px;
			color: var(--text-primary); --tk-chart-surface: var(--panel);
		}
		:host([wide]) { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
		:host([href]) { padding: 0; }
		:host([href][wide]) { display: block; }
		a.link {
			display: block; box-sizing: border-box; width: 100%; height: 100%;
			padding: 8px 10px; border-radius: var(--radius);
			color: inherit; text-decoration: none;
			transition: background 0.12s;
		}
		:host([wide]) a.link { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
		a.link:hover { background: var(--hover-bg); }
		a.link:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
		.text { min-width: 0; }
		.label { font-size: 13px; line-height: 1.3; color: var(--text-secondary); }
		.label.has-hint { text-decoration: underline dotted var(--border); text-underline-offset: 2px; cursor: help; }
		a.link .label.has-hint { cursor: pointer; }
		.value { font-size: 24px; font-weight: 700; line-height: 1.15; font-variant-numeric: proportional-nums; }
		.change { font-size: 12px; line-height: 1.3; color: var(--text-secondary); }
		.change.up.good-up, .change.down.good-down { color: var(--success); }
		.change.up.good-down, .change.down.good-up { color: var(--accent); }
		tk-sparkline { flex: 0 1000 110px; min-width: 56px; }
	`;

	constructor() {
		super();
		this.label = "";
		this.value = "";
		this.unit = "";
		this.change = "";
		this.good = "";
		this.trend = [];
		this.wide = false;
		this.href = "";
		this.hint = "";
	}

	render() {
		const raw = this.value;
		// Numbers (and numeric attribute strings) compact; anything else shows as written.
		const numeric = typeof raw === "number" || (typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw.trim()));
		const v = numeric ? compact(Number(raw)) : String(raw ?? "");
		const first = (this.change ?? "").trim().charAt(0);
		const dir = first === "+" ? "up" : first === "-" || first === "−" ? "down" : "";
		const cls = `change ${dir} ${this.good ? `good-${this.good}` : ""}`;
		const hint = this.hint || "";
		const content = html`
			<div class="text" title=${!this.href && hint ? hint : nothing} aria-description=${!this.href && hint ? hint : nothing}>
				<div class="label ${hint ? "has-hint" : ""}">${this.label}</div>
				<div class="value">${v}${this.unit ? ` ${this.unit}` : nothing}</div>
				${this.change ? html`<div class=${cls}>${this.change}</div>` : nothing}
			</div>
			${this.wide && this.trend?.length ? html`<tk-sparkline .values=${this.trend}></tk-sparkline>` : nothing}
		`;
		if (this.href) {
			return html`<a class="link" href=${this.href} title=${hint || nothing} aria-description=${hint || nothing}>${content}</a>`;
		}
		return content;
	}
}

customElements.define("tk-stat", TkStat);
