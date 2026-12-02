import { LitElement, css, html, nothing } from "lit";
import { sharedStyles } from "./styles.ts";
import "./tk-sheet.ts";

/**
 * Compact confirmation dialog built on `tk-sheet` (`size="sm"`).
 *
 *     <tk-confirm heading="Delete board?" action="Delete" cancel="Keep it" danger
 *         .open=${this.confirming} @tk-confirm=${this.remove} @tk-cancel=${this.cancel}>
 *       <p>“Work” and its 3 keymaps go away. This cannot be undone.</p>
 *     </tk-confirm>
 */
export class TkConfirm extends LitElement {
	static properties = {
		open: { type: Boolean, reflect: true },
		heading: { type: String },
		action: { type: String },
		cancel: { type: String },
		danger: { type: Boolean, reflect: true },
		busy: { type: Boolean, reflect: true },
	};
	declare open: boolean;
	declare heading: string;
	declare action: string;
	declare cancel: string;
	declare danger: boolean;
	declare busy: boolean;

	static styles = [
		sharedStyles,
		css`
			.copy { color: var(--text-secondary); }
			.copy ::slotted(p:first-child) { margin-top: 0; }
			.copy ::slotted(p:last-child) { margin-bottom: 0; }
			.row-end { margin-top: 16px; }
		`,
	];

	constructor() {
		super();
		this.open = false;
		this.heading = "";
		this.action = "Confirm";
		this.cancel = "Cancel";
		this.danger = false;
		this.busy = false;
	}

	private onCancel = (): void => {
		if (this.busy) return;
		this.dispatchEvent(new CustomEvent("tk-cancel", { bubbles: true, composed: true }));
	};

	private onConfirm = (): void => {
		if (this.busy) return;
		this.dispatchEvent(new CustomEvent("tk-confirm", { bubbles: true, composed: true }));
	};

	render() {
		return html`<tk-sheet size="sm" heading=${this.heading} .open=${this.open} @tk-close=${this.onCancel}>
			<div class="copy"><slot></slot></div>
			<div class="row-end">
				<button class="btn ghost" ?disabled=${this.busy} @click=${this.onCancel}>${this.cancel}</button>
				<button class=${this.danger ? "btn danger" : "btn"} aria-busy=${this.busy ? "true" : nothing} ?disabled=${this.busy} @click=${this.onConfirm}>${this.action}</button>
			</div>
		</tk-sheet>`;
	}
}

if (!customElements.get("tk-confirm")) customElements.define("tk-confirm", TkConfirm);
