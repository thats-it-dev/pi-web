import { describe, expect, it } from "vitest";
import type { Dialog } from "../../../shared/src/protocol.ts";
import { dialogCardView } from "./sheets.ts";

const dialog = (over: Partial<Dialog> = {}): Dialog => ({
	id: "d1",
	method: "select",
	title: "Pick one",
	...over,
});

describe("dialogCardView", () => {
	it("shows the heading, option count preview, and question eyebrow", () => {
		expect(dialogCardView(dialog({ options: ["Alpha", "Beta"] }), 1000, 1, 1000)).toEqual({
			eyebrow: "question",
			heading: "Pick one",
			preview: "2 options",
			leftSeconds: null,
		});
	});

	it("falls back to a default heading when the title is blank", () => {
		expect(dialogCardView(dialog({ title: "   ", method: "confirm" }), 1000, 1, 1000)).toMatchObject({
			eyebrow: "question",
			heading: "pi needs an answer",
			preview: "",
		});
	});

	it("prefers message over body and option counts for the preview", () => {
		expect(
			dialogCardView(
				dialog({
					method: "confirm",
					title: "Run command?\n\nIgnored body line",
					message: "\n  rm -rf dist  \nsecond line",
				}),
				1000,
				1,
				1000,
			),
		).toMatchObject({
			heading: "Run command?",
			preview: "rm -rf dist",
		});
	});

	it("uses the option count for multi-select input dialogs instead of instruction prose", () => {
		const title =
			"[Real parts] How do parts get into the model?\n\n" +
			"1. Type an envelope — Bounding box.\n" +
			"2. Import STEP — Direct import.\n\n" +
			"Enter the numbers of all that apply.";
		expect(dialogCardView(dialog({ method: "input", title }), 1000, 1, 1000)).toMatchObject({
			heading: "[Real parts] How do parts get into the model?",
			preview: "2 options",
		});
	});

	it("uses the first non-empty body line for plain input dialogs", () => {
		expect(
			dialogCardView(dialog({ method: "input", title: "[Name] What should we call it?\n\nShort kebab-case name." }), 1000, 1, 1000),
		).toMatchObject({
			heading: "[Name] What should we call it?",
			preview: "Short kebab-case name.",
		});
	});

	it("includes queue count and clamped timeout countdown in the eyebrow", () => {
		expect(dialogCardView(dialog({ timeout: 30_000 }), 10_000, 3, 18_000)).toMatchObject({
			eyebrow: "question · 3 waiting · 22s",
			leftSeconds: 22,
		});
		expect(dialogCardView(dialog({ timeout: 5_000 }), 10_000, 2, 20_000)).toMatchObject({
			eyebrow: "question · 2 waiting · 0s",
			leftSeconds: 0,
		});
	});
});
