import { LitElement, css, html, nothing } from "lit";
import { compact } from "./format.ts";
import { progressFraction } from "./progress.ts";

/**
 * A single progress bar: a track with a filled portion and a `value / max` readout.
 *
 *     <tk-progress .value=${minutes} .max=${goalMinutes} label="today" unit="min"
 *         @tk-goal-reached=${() => toast("Goal reached")}></tk-progress>
 *
 * The fill switches to the success color and `aria-valuetext` reports "goal reached"
 * when `value >= max`, with zero layout shift. When `value` transitions from below `max`
 * to `>= max` after initial render, `tk-goal-reached` bubbles so the app can fire a toast.
 */
export class TkProgress extends LitElement {
	static properties = {
		value: { type: Number },
		max: { type: Number },
		label: { type: String },
		unit: { type: String },
	};
	declare value: number;
	declare max: number;
	declare label: string;
	declare unit: string;

	private mounted = false;
	private wasReached = false;

	static styles = css`
		:host { display: block; box-sizing: border-box; width: 100%; }
		.head { display: flex; gap: 8px; align-items: baseline; justify-content: space-between; }
		.label { font-size: 13px; color: var(--text-secondary); }
		.nums { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }
		.track {
			position: relative; height: 10px; margin-top: 6px;
			border-radius: var(--radius); background: var(--panel); overflow: hidden;
		}
		.fill {
			position: absolute; left: 0; top: 0; bottom: 0;
			background: var(--chart-1); border-radius: var(--radius); transition: width 0.15s ease;
		}
		.fill.done { background: var(--success); }
		@media (forced-colors: active) {
			.track { background: GrayText; }
			.fill, .fill.done { background: Highlight; }
		}
		@media (prefers-reduced-motion: reduce) { .fill { transition: none; } }
	`;

	constructor() {
		super();
		this.value = 0;
		this.max = 0;
		this.label = "";
		this.unit = "";
	}

	protected updated(): void {
		const v = Number.isFinite(this.value) ? this.value : 0;
		const m = Number.isFinite(this.max) ? this.max : 0;
		const reached = m > 0 && v >= m;
		if (this.mounted && reached && !this.wasReached) {
			this.dispatchEvent(
				new CustomEvent("tk-goal-reached", {
					detail: { value: v, max: m, label: this.label, unit: this.unit },
					bubbles: true,
					composed: true,
				}),
			);
		}
		this.wasReached = reached;
		this.mounted = true;
	}

	render() {
		const v = Number.isFinite(this.value) ? this.value : 0;
		const m = Number.isFinite(this.max) ? this.max : 0;
		const frac = progressFraction(v, m);
		const pct = Math.floor(frac * 100);
		const reached = m > 0 && v >= m;
		const unitSuffix = this.unit ? ` ${this.unit}` : "";
		const valueText = m > 0
			? `${compact(v)} of ${compact(m)}${unitSuffix}${reached ? ", goal reached" : ""}`
			: `${compact(v)}${unitSuffix}`;
		return html`
			<div class="head">
				<span class="label">${this.label}</span>
				<span class="nums">${compact(v)} / ${compact(m)}${this.unit ? ` ${this.unit}` : nothing}</span>
			</div>
			<div class="track" role="progressbar" aria-label=${this.label || "progress"} aria-valuemin="0" aria-valuemax=${m} aria-valuenow=${Math.max(0, Math.min(v, m))} aria-valuetext=${valueText}>
				<div class="fill ${reached ? "done" : ""}" style="width:${pct}%"></div>
			</div>
		`;
	}
}

customElements.define("tk-progress", TkProgress);
