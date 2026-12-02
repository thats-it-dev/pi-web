import { describe, expect, it } from "vitest";
import { extractCode, typecheckCode } from "./grader.ts";

describe("eval grader helpers", () => {
	it("extracts ts code block and strips reasoning tags", () => {
		const raw = `<think>thinking...</think>\nHere is the component:\n\`\`\`ts\nexport const x = 1;\n\`\`\``;
		expect(extractCode(raw)).toBe("export const x = 1;");
	});

	it("typechecks valid CDN kit imports cleanly", () => {
		const code = `
import { LitElement, html, css } from "https://kit.thatsit.app/lit.js";
import { sharedStyles, toast, SETTINGS_ICON } from "https://kit.thatsit.app/kit.js";
export class GoodEl extends LitElement {
	static styles = [sharedStyles, css\`main { display: grid; }\`];
	render() {
		return html\`<button class="icon-btn" aria-label="Settings" @click=\${() => toast("Hi")}>\${SETTINGS_ICON}</button><tk-toasts></tk-toasts>\`;
	}
}
customElements.define("good-el", GoodEl);
`;
		expect(typecheckCode(code)).toEqual([]);
	});

	it("catches invented kit exports during typecheck", () => {
		const code = `
import { DOES_NOT_EXIST_ICON } from "https://kit.thatsit.app/kit.js";
export const x = DOES_NOT_EXIST_ICON;
`;
		const errs = typecheckCode(code);
		expect(errs.length).toBeGreaterThan(0);
		expect(errs[0]).toMatch(/DOES_NOT_EXIST_ICON/);
	});
});
