import { describe, expect, it } from "vitest";
import { lintKitFiles } from "./index.ts";

describe("lintKitFiles", () => {
	it("passes clean kit-conforming component", () => {
		const findings = lintKitFiles(
			[
				{
					path: "src/app-main.ts",
					content: `
import { LitElement, html, css } from "https://kit.thatsit.app/lit.js";
import { sharedStyles, toast, SETTINGS_ICON } from "https://kit.thatsit.app/kit.js";

export class AppMain extends LitElement {
	static styles = [sharedStyles, css\`
		main { display: grid; gap: 14px; padding: 18px; }
		.note-marker { border-radius: 50%; background: var(--panel); color: var(--text-primary); }
	\`];
	render() {
		return html\`
			<tk-header>
				<h1 slot="title">App</h1>
				<button slot="actions" class="icon-btn" aria-label="Settings">\${SETTINGS_ICON}</button>
			</tk-header>
			<main>
				<tk-progress label="today" unit="min" .value=\${10} .max=\${20} @tk-goal-reached=\${() => toast("Goal reached")}></tk-progress>
			</main>
			<tk-toasts></tk-toasts>
		\`;
	}
}`,
				},
			],
			{ cdnMode: true, appName: "demo" },
		);
		expect(findings).toEqual([]);
	});

	it("catches unknown tokens, hardcoded colors, font-family, and radius", () => {
		const findings = lintKitFiles([
			{
				path: "src/bad.ts",
				content: `
import { LitElement, css } from "lit";
import { sharedStyles } from "@thatsit/kit";
export class Bad extends LitElement {
	static styles = [sharedStyles, css\`
		.box { color: var(--text); font-family: Arial, sans-serif; border-radius: 6px; background: #123456; }
	\`];
}`,
			},
		]);
		const rules = findings.map((f) => f.rule);
		expect(rules).toContain("unknown-token");
		expect(rules).toContain("hardcoded-font-family");
		expect(rules).toContain("hardcoded-radius");
		expect(rules).toContain("hardcoded-color");
	});

	it("catches raw <dialog>, pasted SVG, unicode ☰, inline goal reached, and bad aside-badge", () => {
		const findings = lintKitFiles([
			{
				path: "src/ui.ts",
				content: `
const t = html\`
	<tk-header aside-badge=\${live ? "•" : ""}></tk-header>
	<button>☰</button>
	<dialog><svg><path d="M0 0h10"/></svg></dialog>
	<div class="done">goal reached</div>
\`;`,
			},
		]);
		const rules = findings.map((f) => f.rule);
		expect(rules).toContain("bad-aside-badge");
		expect(rules).toContain("unicode-ui-icon");
		expect(rules).toContain("raw-dialog");
		expect(rules).toContain("pasted-svg");
		expect(rules).toContain("inline-goal-reached");
	});

	it("catches reserved kit class collisions, iOS input zoom, and primary/bg contrast failure", () => {
		const findings = lintKitFiles([
			{
				path: "src/scale-view.ts",
				content: `
import { LitElement, css } from "https://kit.thatsit.app/lit.js";
import { sharedStyles } from "https://kit.thatsit.app/kit.js";
export class ScaleView extends LitElement {
	static styles = [sharedStyles, css\`
		.dot.root { background: var(--primary); color: var(--bg); }
		.empty { border: 0; }
		.controls select { font-size: 13px; }
	\`];
}`,
			},
		]);
		const rules = findings.map((f) => f.rule);
		expect(rules).toContain("kit-class-redeclared");
		expect(rules).toContain("primary-bg-contrast");
		expect(rules).toContain("input-font-zoom");
	});

	it("catches toast() without <tk-toasts>, hand-rolled tabs, alert/confirm, and missing sharedStyles", () => {
		const findings = lintKitFiles(
			[
				{
					path: "src/app-main.ts",
					content: `
import { LitElement, html, css } from "lit";
import { toast } from "@thatsit/kit";
export class AppMain extends LitElement {
	static styles = css\`.x { display: block; }\`;
	del() { if (confirm("Sure?")) toast("Deleted"); }
	render() { return html\`<div class="tabs"><button aria-pressed="true">One</button></div>\`; }
}`,
				},
			],
			{ cdnMode: true },
		);
		const rules = findings.map((f) => f.rule);
		expect(rules).toContain("lit-from-npm");
		expect(rules).toContain("missing-shared-styles");
		expect(rules).toContain("window-alert-confirm");
		expect(rules).toContain("hand-rolled-tabs");
		expect(rules).toContain("toast-without-host");
	});
});
