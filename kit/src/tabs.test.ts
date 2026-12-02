import { expect, test } from "vitest";
import { nextTabIndex } from "./tabs.ts";

test("nextTabIndex wraps around and skips disabled tabs", () => {
	expect(nextTabIndex(0, "ArrowRight", [true, true, true])).toBe(1);
	expect(nextTabIndex(2, "ArrowRight", [true, true, true])).toBe(0);
	expect(nextTabIndex(0, "ArrowLeft", [true, true, true])).toBe(2);
	expect(nextTabIndex(0, "ArrowRight", [true, false, true])).toBe(2);
	expect(nextTabIndex(2, "ArrowLeft", [true, false, true])).toBe(0);
	expect(nextTabIndex(1, "Home", [false, true, true])).toBe(1);
	expect(nextTabIndex(0, "End", [true, true, false])).toBe(1);
	expect(nextTabIndex(0, "Enter", [true, true])).toBeUndefined();
	expect(nextTabIndex(0, "ArrowRight", [false, false])).toBeUndefined();
});
