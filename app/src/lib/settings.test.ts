import { describe, expect, it } from "vitest";
import { afterEach, vi } from "vitest";
import { defaultHubUrl, getCompactMode, getSessionType, normalizeHubUrl, setCompactMode, setSessionType } from "./settings.ts";

describe("normalizeHubUrl", () => {
	it("adds https and drops paths", () => {
		expect(normalizeHubUrl("spark-713a.tail9274fa.ts.net:7878")).toBe("https://spark-713a.tail9274fa.ts.net:7878");
		expect(normalizeHubUrl(" https://spark-713a.tail9274fa.ts.net:7878/api/ ")).toBe("https://spark-713a.tail9274fa.ts.net:7878");
		expect(normalizeHubUrl("http://localhost:5173")).toBe("http://localhost:5173");
	});
	it("rejects junk", () => {
		expect(() => normalizeHubUrl("not a url at all")).toThrow();
	});
});

describe("defaultHubUrl", () => {
	it("uses the dev server's own origin on localhost only", () => {
		expect(defaultHubUrl({ hostname: "localhost", origin: "http://localhost:5173" })).toBe("http://localhost:5173");
		expect(defaultHubUrl({ hostname: "pi.thatsit.app", origin: "https://pi.thatsit.app" })).toBe(null);
	});
});

describe("session type setting", () => {
	afterEach(() => vi.unstubAllGlobals());
	it("defaults to code and round-trips chat", () => {
		const m = new Map<string, string>();
		vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
		expect(getSessionType()).toBe("code");
		setSessionType("chat");
		expect(getSessionType()).toBe("chat");
		m.set("pi-web:session-type", "junk");
		expect(getSessionType()).toBe("code");
	});
});

describe("compact mode setting", () => {
	afterEach(() => vi.unstubAllGlobals());
	it("defaults to on and round-trips off and on", () => {
		const m = new Map<string, string>();
		vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
		expect(getCompactMode()).toBe(true);
		setCompactMode(false);
		expect(getCompactMode()).toBe(false);
		setCompactMode(true);
		expect(getCompactMode()).toBe(true);
		expect(m.has("pi-web:compact")).toBe(false);
	});
});
