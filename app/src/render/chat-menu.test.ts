import { describe, expect, it } from "vitest";
import type { ModelInfo } from "../../../shared/src/protocol.ts";
import { menuRows, thinkingLevelsFor } from "./chat-menu.ts";

const model = (over: Partial<ModelInfo> = {}): ModelInfo => ({
	id: "flash",
	name: "flash",
	provider: "local",
	contextWindow: 262_144,
	maxTokens: 32_768,
	input: ["text"],
	reasoning: false,
	...over,
});

const view = { step: "root" as const, canImages: true, cwd: "~", cwdFixed: false, cwdHidden: false, model: "flash · medium", approval: "semi" as const, superpowers: false, compact: true, recentCwds: [] };

describe("thinkingLevelsFor", () => {
	it("hides levels for a non-reasoning model", () => {
		expect(thinkingLevelsFor(model(), [])).toEqual([]);
	});

	it("passes known levels through", () => {
		expect(thinkingLevelsFor(model({ reasoning: true }), ["off", "low", "high"])).toEqual(["off", "low", "high"]);
	});
});

describe("chatMenu rows", () => {
	it("always lists attach file, after attach image when that is shown", () => {
		expect(menuRows(view).map((r) => r.label).slice(0, 3)).toEqual(["attach image", "attach file", "folder"]);
		expect(menuRows({ ...view, canImages: false }).map((r) => r.label).slice(0, 2)).toEqual(["attach file", "folder"]);
	});
	it("omits attach image when the model takes no images", () => {
		expect(menuRows({ ...view, canImages: false }).map((r) => r.label)).not.toContain("attach image");
		expect(menuRows(view).map((r) => r.label)).toEqual(["attach image", "attach file", "folder", "model", "approvals", "superpowers", "compact mode"]);
	});

	it("a fixed folder row is not clickable and says fixed once a chat starts", () => {
		const folder = menuRows({ ...view, cwd: "~/src/pi-web", cwdFixed: true }).find((r) => r.key === "folder");
		expect(folder).toMatchObject({ value: "~/src/pi-web", disabled: true, hint: "fixed once a chat starts" });
		expect(menuRows(view).find((r) => r.key === "folder")?.disabled).toBe(false);
	});

	it("cwdHidden leaves the folder row out entirely", () => {
		expect(menuRows({ ...view, cwdHidden: true }).map((r) => r.key)).not.toContain("folder");
		expect(menuRows({ ...view, cwdFixed: true, cwdHidden: true }).map((r) => r.key)).toEqual(["attach", "file", "model", "approvals", "superpowers", "compact"]);
	});

	it("cwdFixed without cwdHidden still shows the disabled folder row", () => {
		expect(menuRows({ ...view, cwdFixed: true, cwdHidden: false }).find((r) => r.key === "folder")).toMatchObject({ disabled: true });
	});

	it("shows the model and approval values", () => {
		const rows = menuRows(view);
		expect(rows.find((r) => r.key === "model")?.value).toBe("flash · medium");
		expect(rows.find((r) => r.key === "approvals")?.value).toBe("semi");
	});

	it("superpowers is a switch, off by default", () => {
		expect(menuRows(view).find((r) => r.key === "superpowers")).toMatchObject({ value: "off", toggle: true, hint: "only when you type /skill:<name>" });
		expect(menuRows({ ...view, superpowers: true }).find((r) => r.key === "superpowers")).toMatchObject({ value: "on", hint: "pi uses the skills on its own" });
	});

	it("compact mode is a switch", () => {
		expect(menuRows(view).find((r) => r.key === "compact")).toMatchObject({ value: "on", toggle: true, hint: "tool calls collapsed behind status" });
		expect(menuRows({ ...view, compact: false }).find((r) => r.key === "compact")).toMatchObject({ value: "off", toggle: true, hint: "show every tool call inline" });
	});
});
