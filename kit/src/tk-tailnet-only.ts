import { LitElement, css, html } from "lit";
import { sharedStyles } from "./styles.ts";

/**
 * Shown when a spark-gateway call rejects with `OffTailnetError`.
 * Dispatches a bubbling, composed `retry` event when the button is clicked.
 */
export class TkTailnetOnly extends LitElement {
	static properties = {
		heading: { type: String },
		retryLabel: { attribute: "retry-label", type: String },
	};
	declare heading: string;
	declare retryLabel: string;

	static styles = [
		sharedStyles,
		css`
			:host { display: block; max-width: 32rem; margin: 26px auto; padding: 0 18px; }
			.card { justify-items: start; gap: 10px; }
			h2 { font-family: var(--font-display); font-weight: 400; font-size: 1.2rem; margin: 0; }
		`,
	];

	constructor() {
		super();
		this.heading = "Only works on the tailnet";
		this.retryLabel = "Try again";
	}

	private onRetry = (): void => {
		this.dispatchEvent(new CustomEvent("retry", { bubbles: true, composed: true }));
	};

	render() {
		return html`<div class="card">
			<h2>${this.heading}</h2>
			<p><slot>Connect this device to Michael's tailnet, then try again. If you are on the tailnet, the gateway may not know this app yet.</slot></p>
			<button class="btn" @click=${this.onRetry}>${this.retryLabel}</button>
		</div>`;
	}
}

if (!customElements.get("tk-tailnet-only")) customElements.define("tk-tailnet-only", TkTailnetOnly);
