import { expect, test } from "vitest";
import { DEFAULT_THEME_KEY, getTheme, resolveTheme, setTheme, THEME_EVENT } from "./theme.ts";

test("resolveTheme maps light, dark, and system", () => {
	expect(resolveTheme("light", true)).toBe("light");
	expect(resolveTheme("dark", false)).toBe("dark");
	expect(resolveTheme("system", true)).toBe("dark");
	expect(resolveTheme("system", false)).toBe("light");
});

test("getTheme reads valid prefs and falls back to system", () => {
	const map = new Map<string, string>();
	const storage = { getItem: (k: string) => map.get(k) ?? null };
	expect(getTheme(DEFAULT_THEME_KEY, storage)).toBe("system");
	map.set("k", "dark");
	expect(getTheme("k", storage)).toBe("dark");
	map.set("k", "bogus");
	expect(getTheme("k", storage)).toBe("system");
});

test("setTheme persists pref, updates data-theme + theme-color meta, and dispatches tk-theme-change", () => {
	const stored = new Map<string, string>();
	const attrs = new Map<string, string>();
	const metaAttrs = new Map<string, string>([["media", "(prefers-color-scheme: dark)"]]);
	const events: CustomEvent[] = [];
	const win = {
		matchMedia: () => ({ matches: true }),
		localStorage: { setItem: (k: string, v: string) => stored.set(k, v) },
		document: {
			documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v) },
			querySelectorAll: () => [
				{
					removeAttribute: (k: string) => metaAttrs.delete(k),
					setAttribute: (k: string, v: string) => metaAttrs.set(k, v),
				},
			],
		},
		dispatchEvent: (e: Event) => events.push(e as CustomEvent),
	} as unknown as Window;

	expect(setTheme("light", "app:theme", win)).toBe("light");
	expect(stored.get("app:theme")).toBe("light");
	expect(attrs.get("data-theme")).toBe("light");
	expect(metaAttrs.get("content")).toBe("#f1f1f1");
	expect(metaAttrs.has("media")).toBe(false);
	expect(events[0].type).toBe(THEME_EVENT);
	expect(events[0].detail).toEqual({ pref: "light", theme: "light" });

	expect(setTheme("system", "app:theme", win)).toBe("dark");
	expect(attrs.get("data-theme")).toBe("dark");
	expect(metaAttrs.get("content")).toBe("#171717");
});
