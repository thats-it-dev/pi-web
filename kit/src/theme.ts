export type ThemePref = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const DEFAULT_THEME_KEY = "thatsit:theme";
export const THEME_EVENT = "tk-theme-change";

const THEME_COLORS: Record<ResolvedTheme, string> = { dark: "#171717", light: "#f1f1f1" };

export function resolveTheme(pref: ThemePref, prefersDark = false): ResolvedTheme {
	if (pref === "light" || pref === "dark") return pref;
	return prefersDark ? "dark" : "light";
}

export function getTheme(key = DEFAULT_THEME_KEY, storage: Pick<Storage, "getItem"> | null = defaultStorage()): ThemePref {
	try {
		const raw = storage?.getItem(key);
		if (raw === "light" || raw === "dark" || raw === "system") return raw;
	} catch {
		// storage unavailable
	}
	return "system";
}

/** Sets the app theme preference, updates `<html data-theme>` and `<meta name="theme-color">`,
 *  saves to localStorage, and dispatches `tk-theme-change` on window. */
export function setTheme(
	pref: ThemePref,
	key = DEFAULT_THEME_KEY,
	win: Window = window,
): ResolvedTheme {
	const dark = win.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
	const theme = resolveTheme(pref, dark);
	try {
		win.localStorage?.setItem(key, pref);
	} catch {
		// storage unavailable or full
	}
	applyTheme(theme, win.document);
	win.dispatchEvent(new CustomEvent<{ pref: ThemePref; theme: ResolvedTheme }>("tk-theme-change", { detail: { pref, theme } }));
	return theme;
}

/** Keeps `<html data-theme>` and `<meta name="theme-color">` in sync when the OS theme changes while pref is "system".
 *  Returns an unsubscribe function. */
export function watchTheme(key = DEFAULT_THEME_KEY, win: Window = window): () => void {
	const media = win.matchMedia?.("(prefers-color-scheme: dark)");
	if (!media) return () => undefined;
	const onChange = () => {
		const pref = getTheme(key, safeStorage(win));
		const theme = resolveTheme(pref, media.matches);
		applyTheme(theme, win.document);
		win.dispatchEvent(new CustomEvent<{ pref: ThemePref; theme: ResolvedTheme }>("tk-theme-change", { detail: { pref, theme } }));
	};
	media.addEventListener("change", onChange);
	return () => media.removeEventListener("change", onChange);
}

function applyTheme(theme: ResolvedTheme, doc: Document | undefined): void {
	if (!doc) return;
	doc.documentElement.setAttribute("data-theme", theme);
	const color = THEME_COLORS[theme];
	for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) {
		meta.removeAttribute("media");
		meta.setAttribute("content", color);
	}
}

function defaultStorage(): Pick<Storage, "getItem"> | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage : null;
	} catch {
		return null;
	}
}

function safeStorage(win: Window): Pick<Storage, "getItem"> | null {
	try {
		return win.localStorage ?? null;
	} catch {
		return null;
	}
}
