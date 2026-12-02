import { LitElement, type PropertyValues, css, html, nothing } from "lit";
import { X_ICON } from "./icons.ts";
import { sharedStyles } from "./styles.ts";

export type SheetSize = "sm" | "md" | "lg";

// Bottom sheet on phones, centered panel on wide screens, rendered in the browser top layer
// via native <dialog>.showModal() so stacked sheets (and sheets over native dialogs) stack by
// open order, trap focus, and handle Escape topmost-first. Content is slotted, so its styles
// live with whoever renders it.
export class TkSheet extends LitElement {
	static properties = { open: { type: Boolean, reflect: true }, heading: { type: String }, size: { type: String, reflect: true } };
	declare open: boolean;
	declare heading: string;
	declare size: SheetSize;

	static styles = [
		sharedStyles,
		css`
			dialog.panel {
				position: fixed; margin: auto; padding: 0; overflow: hidden;
				background: var(--bg); color: var(--text-primary);
				width: min(520px, calc(100vw - 32px)); max-width: none; max-height: min(80dvh, 720px);
				display: flex; flex-direction: column;
				border: 1px solid var(--border-color); border-radius: 6px;
				box-shadow: 0 12px 40px var(--shadow-color);
				opacity: 1; transform: translateY(0);
				transition: opacity 0.18s ease-out, transform 0.18s ease-out;
			}
			:host([size="sm"]) dialog.panel { width: min(400px, calc(100vw - 32px)); }
			:host([size="lg"]) dialog.panel { width: min(720px, calc(100vw - 32px)); }
			dialog.panel::backdrop {
				background: var(--overlay);
				opacity: 1;
				transition: opacity 0.18s ease-out;
			}
			@starting-style {
				dialog.panel[open] { opacity: 0; transform: translateY(10px); }
				dialog.panel[open]::backdrop { opacity: 0; }
			}
			header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px 8px; }
			h2 { font-family: var(--font-display); font-weight: 400; letter-spacing: 0.04em; font-size: 1.2rem; margin: 0; overflow-wrap: anywhere; }
			.x { display: grid; place-items: center; width: 36px; height: 36px; margin: -6px -8px -6px 0; flex: none; color: var(--text-muted); }
			.x:hover { color: var(--text-primary); }
			.x svg { width: 22px; height: 22px; }
			.body { overflow-y: auto; padding: 4px 16px calc(16px + var(--safe-bottom)); }
			@media (max-width: 899px) {
				dialog.panel, :host([size]) dialog.panel {
					margin: auto 0 0 0; width: 100%; max-width: 100%; max-height: 85dvh;
					border-radius: 12px 12px 0 0; border-width: 1px 0 0;
				}
				@starting-style {
					dialog.panel[open] { opacity: 0; transform: translateY(24px); }
				}
			}
		`,
	];

	// Focused element before this sheet opened, to restore focus when it closes.
	private opener: Element | null = null;

	constructor() {
		super();
		this.open = false;
		this.heading = "";
		this.size = "md";
	}

	disconnectedCallback(): void {
		// Removed while open: tell tk-shell it is gone. Dispatched on document, since a detached sheet's events reach no one.
		if (this.open) document.dispatchEvent(new CustomEvent("tk-sheet-toggle", { detail: { open: false } }));
		super.disconnectedCallback();
	}

	private close = (): void => {
		this.dispatchEvent(new CustomEvent("tk-close", { bubbles: true, composed: true }));
	};

	// Keep the dialog controlled by `.open`: prevent native close and let the parent clear `open` via `tk-close`.
	private onCancel = (e: Event): void => {
		e.preventDefault();
		this.close();
	};

	// Clicking the ::backdrop fires on the <dialog> itself with coordinates outside its border box.
	private onBackdropClick = (e: MouseEvent): void => {
		const dlg = e.currentTarget as HTMLDialogElement;
		if (e.target !== dlg) return;
		const r = dlg.getBoundingClientRect();
		if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) this.close();
	};

	protected willUpdate(changed: PropertyValues<this>): void {
		if (changed.has("open") && this.open && !changed.get("open")) {
			this.opener = deepActiveElement();
		}
	}

	// Opens the native top-layer modal, restores focus on close, and tells tk-shell (listening on document)
	// a sheet opened or closed so it can leave sheets usable and let them take Escape before a drawer.
	protected updated(changed: PropertyValues<this>): void {
		if (!changed.has("open")) return;
		if (changed.get("open") === undefined && !this.open) return;
		if (this.open) {
			const dlg = this.renderRoot.querySelector("dialog");
			if (dlg && !dlg.open && typeof dlg.showModal === "function") dlg.showModal();
		} else {
			const opener = this.opener;
			this.opener = null;
			if (opener?.isConnected) (opener as HTMLElement).focus?.();
		}
		this.dispatchEvent(new CustomEvent("tk-sheet-toggle", { detail: { open: this.open }, bubbles: true, composed: true }));
	}

	render() {
		if (!this.open) return nothing;
		return html`<dialog class="panel" aria-label=${this.heading} @cancel=${this.onCancel} @click=${this.onBackdropClick}>
			<header><h2>${this.heading}</h2><button class="x" aria-label="Close" @click=${this.close}>${X_ICON}</button></header>
			<div class="body"><slot></slot></div>
		</dialog>`;
	}
}

function deepActiveElement(): Element | null {
	let a = document.activeElement;
	while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
	return a;
}

customElements.define("tk-sheet", TkSheet);
