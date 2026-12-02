import { LitElement, css, html } from "lit";
import { sharedStyles } from "./styles.ts";
import { TOAST_EVENT, type ToastDetail } from "./toast.ts";

interface Item extends ToastDetail {
	id: number;
}

export class TkToasts extends LitElement {
	static properties = { items: { state: true } };
	declare items: Item[];
	private n = 0;
	private timers = new Map<number, ReturnType<typeof setTimeout>>();

	// --tk-toast-bottom lets an app lift the stack above its own bottom bar.
	// popover="manual" lifts the stack into the top layer so toasts stay visible above open sheets and dialogs.
	static styles = [
		sharedStyles,
		css`
			.stack {
				position: fixed; inset: auto; margin: 0; padding: 0; border: 0; background: transparent; overflow: visible;
				left: 50%; transform: translateX(-50%); bottom: var(--tk-toast-bottom, calc(96px + env(safe-area-inset-bottom)));
				z-index: 50; display: grid; gap: 8px; width: min(92vw, 460px); pointer-events: none;
			}
			.stack[popover]:not(:popover-open) { display: none; }
			.toast { pointer-events: auto; background: var(--text-primary); color: var(--bg); border-radius: var(--radius); padding: 9px 12px; font-size: 0.9rem; box-shadow: 0 4px 16px var(--shadow-color); cursor: pointer; overflow-wrap: anywhere; white-space: pre-wrap; }
			.toast.warning { border-left: 4px solid var(--primary); }
			.toast.error { border-left: 4px solid var(--accent); }
		`,
	];

	constructor() {
		super();
		this.items = [];
	}

	private onToast = (e: Event) => {
		const d = (e as CustomEvent<ToastDetail>).detail;
		const id = ++this.n;
		const next = [...this.items, { ...d, id }];
		while (next.length > 4) {
			const dropped = next.shift()!;
			this.clearTimer(dropped.id);
		}
		this.items = next;
		const timer = setTimeout(() => this.dismiss(id), d.level === "error" ? 8000 : 4000);
		this.timers.set(id, timer);
	};

	connectedCallback(): void {
		super.connectedCallback();
		window.addEventListener(TOAST_EVENT, this.onToast);
	}

	disconnectedCallback(): void {
		window.removeEventListener(TOAST_EVENT, this.onToast);
		for (const t of this.timers.values()) clearTimeout(t);
		this.timers.clear();
		super.disconnectedCallback();
	}

	protected updated(): void {
		const stack = this.renderRoot.querySelector(".stack") as HTMLElement | null;
		if (!stack || typeof stack.showPopover !== "function") return;
		if (this.items.length > 0) {
			// Re-promoting on each update keeps the toast stack above any <dialog>/tk-sheet opened earlier.
			try {
				if (stack.matches(":popover-open")) stack.hidePopover();
				stack.showPopover();
			} catch {
				// detached or unsupported popover state
			}
		} else if (stack.matches(":popover-open")) {
			try {
				stack.hidePopover();
			} catch {
				// ignore
			}
		}
	}

	private clearTimer(id: number): void {
		const t = this.timers.get(id);
		if (t !== undefined) {
			clearTimeout(t);
			this.timers.delete(id);
		}
	}

	private dismiss(id: number): void {
		this.clearTimer(id);
		this.items = this.items.filter((t) => t.id !== id);
	}

	render() {
		return html`<div class="stack" popover="manual" role="status" aria-live="polite">
			${this.items.map((t) => html`<div class="toast ${t.level}" @click=${() => this.dismiss(t.id)}>${t.message}</div>`)}
		</div>`;
	}
}
customElements.define("tk-toasts", TkToasts);
