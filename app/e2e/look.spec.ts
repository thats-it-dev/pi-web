import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";

const WORKDIR = join(tmpdir(), "pi-web-e2e-work"); // keep in sync with hub-for-e2e.ts

// A new chat in the work folder on Fake A (whatever earlier specs picked last), sent: the session starts with its
// first message.
async function startChat(page: Page, text: string) {
	await page.goto("/#/new");
	await expect(page.getByRole("button", { name: /^Model Fake/ })).toBeVisible(); // the menu's rows move when the models arrive
	await page.getByRole("button", { name: "Chat options" }).click();
	await page.getByRole("button", { name: /^folder/ }).click();
	await page.getByLabel("Folder path").fill(WORKDIR);
	await page.getByLabel("Folder path").press("Enter");
	await page.getByRole("button", { name: /^model/ }).click();
	await page.getByRole("option", { name: /Fake A/ }).click();
	await page.keyboard.press("Escape");
	await page.getByLabel("Message").fill(text);
	await page.getByRole("button", { name: "send" }).click(); // Enter doesn't send on the phone
	await expect(page).toHaveURL(/#\/s\//);
}

const FAKE_A = { id: "fake-a", name: "Fake A", provider: "fake", reasoning: true, input: ["text", "image"], contextWindow: 1000, maxTokens: 100 };
const FAKE_B = { id: "fake-b", name: "Fake B", provider: "fake", reasoning: false, input: ["text"], contextWindow: 2000, maxTokens: 100 };
const LEVELS = ["off", "minimal", "low", "medium", "high"];
// What a new chat starts from, pinned: the hub's own answer follows whichever model earlier specs picked last.
const DEFAULTS = { models: [FAKE_A, FAKE_B], model: { provider: "fake", modelId: "fake-a", thinking: "medium" }, thinkingLevels: LEVELS, levels: { "fake/fake-a": LEVELS }, approvalMode: "semi", home: "/home/e2e" };

const masks = (page: Page) => [page.locator("pi-sidebar .ago"), page.locator("pi-header .l2")];

// The stats sheet shows the new session's file and id, which are random per run, and the sidebar lists whatever
// sessions earlier specs left on the hub.
const sessionSheetMasks = (page: Page) => [
	...masks(page),
	page.locator("pi-sidebar .groups"),
	page.locator('dl.stats dt:has-text("session file") + dd, dl.stats dt:has-text("session id") + dd'),
];

// Pins the current look so the kit extraction can prove it changed nothing.
for (const scheme of ["light", "dark"] as const) {
	test.describe(scheme, () => {
		test.beforeEach(async ({ page }, info) => {
			await page.emulateMedia({ colorScheme: scheme });
			if (info.title === "session-sheet") return;
			// Other specs leave sessions behind on the shared hub; pin the sidebar to the empty state.
			await page.route(/\/api\/sessions$/, (route) =>
				route.request().method() === "GET" ? route.fulfill({ json: { sessions: [], home: "/home/e2e" } }) : route.fallback());
			// A new chat's folder view lists recent folders from this.
			await page.route(/\/api\/cwds$/, (route) => route.fulfill({ json: { cwds: [], home: "/home/e2e" } }));
			await page.route(/\/api\/defaults$/, (route) => route.fulfill({ json: DEFAULTS }));
		});

		const shot = async (page: Page, name: string, mask = masks(page)) =>
			expect(page).toHaveScreenshot(`${name}-${scheme}.png`, { fullPage: false, maxDiffPixels: 50, mask });

		test("settings", async ({ page }) => {
			// Store the choice explicitly so the theme control's state is the same one the forced-dark test reaches.
			await page.addInitScript((t) => localStorage.setItem("pi-web:theme", t), scheme);
			await page.goto("/#/settings");
			await shot(page, "settings");
		});

		test("settings-system", async ({ page }) => {
			await page.goto("/#/settings");
			await shot(page, "settings-system");
		});

		test("new-chat", async ({ page }) => {
			await page.goto("/#/new");
			await expect(page.getByRole("button", { name: /^Model Fake A/ })).toBeVisible();
			await shot(page, "new-chat");
		});

		test("chat-menu", async ({ page }) => {
			await page.goto("/#/new");
			await expect(page.getByRole("button", { name: /^Model Fake A/ })).toBeVisible();
			await page.getByRole("button", { name: "Chat options" }).click();
			await expect(page.getByRole("button", { name: /^approvals/ })).toContainText("semi");
			await page.mouse.move(0, 0); // no row hover in the shot
			await shot(page, "chat-menu");
		});

		test("drawer", async ({ page, isMobile }) => {
			test.skip(!isMobile, "phone only");
			await page.goto("/");
			await expect(page.getByRole("button", { name: /^Model Fake A/ })).toBeVisible();
			await page.getByRole("button", { name: "Open sessions" }).click();
			await shot(page, "drawer");
		});

		test("session-sheet", async ({ page }) => {
			await startChat(page, "hi");
			await expect(page.locator("pi-messages")).toContainText("Hello world");
			await page.getByRole("button", { name: "Session stats" }).click();
			await shot(page, "session-sheet", sessionSheetMasks(page));
		});

		test("search", async ({ page, isMobile }) => {
			// Fixed hits, so the shot does not follow whatever sessions earlier specs left on the shared hub.
			const hit = { cwd: "/home/e2e/work", updatedAt: Date.now() - 3 * 86_400_000, semanticOnly: false, terms: ["restart"] };
			await page.route(/\/api\/search/, (route) =>
				route.fulfill({
					json: {
						semantic: true,
						hits: [
							{ ...hit, sessionId: "a", type: "code", name: null, firstPrompt: "how do we restart the hub after a deploy", ordinal: 0, role: "user", snippet: "how do we restart the hub after a deploy" },
							{ ...hit, sessionId: "a", type: "code", name: "Deploy notes", firstPrompt: "deploys", ordinal: 1, role: "assistant", snippet: "systemctl --user restart pi-web-hub, then reload the terminal pis" },
							{ ...hit, sessionId: "b", type: "chat", name: null, firstPrompt: "the Pebble battery drained overnight", ordinal: 1, role: "assistant", snippet: "poll less often; the WebSocket only wakes the watch on change", semanticOnly: true, terms: [] },
						],
					},
				}),
			);
			await page.goto("/");
			await expect(page.getByRole("button", { name: /^Model Fake A/ })).toBeVisible();
			if (isMobile) await page.getByRole("button", { name: "Open sessions" }).click();
			await page.getByRole("button", { name: "search sessions" }).click();
			await page.locator("pi-sidebar input[type=search]").fill("restart");
			await expect(page.getByText("In conversations")).toBeVisible();
			await expect(page.locator("pi-sidebar .row.hit")).toHaveCount(3);
			await shot(page, "search");
		});

		test("toast", async ({ page }) => {
			await page.goto("/");
			await expect(page.getByRole("button", { name: /^Model Fake A/ })).toBeVisible();
			await page.evaluate(() => window.dispatchEvent(new CustomEvent("tk-toast", { detail: { message: "Saved", level: "warning" } })));
			await shot(page, "toast");
		});
	});
}

test("forced dark theme looks like the dark scheme", async ({ page }) => {
	await page.emulateMedia({ colorScheme: "light" });
	await page.addInitScript(() => localStorage.setItem("pi-web:theme", "dark"));
	await page.route(/\/api\/sessions$/, (route) =>
		route.request().method() === "GET" ? route.fulfill({ json: { sessions: [], home: "/home/e2e" } }) : route.fallback());
	await page.goto("/#/settings");
	await expect(page).toHaveScreenshot("settings-dark.png", { fullPage: false, maxDiffPixels: 50, mask: masks(page) });
});

// The header is sticky inside the session's scroll pane; a 1px scroll must not move it (or tuck it).
test("header stays pinned", async ({ page, isMobile }) => {
	test.skip(!isMobile, "phone only");
	await startChat(page, "hi");
	await expect(page.locator("pi-messages").getByText("Hello world")).toHaveCount(1);
	for (let i = 1; i < 3; i++) {
		await page.getByLabel("Message").fill("hi");
		await page.getByRole("button", { name: "send" }).click();
		await expect(page.locator("pi-messages").getByText("Hello world")).toHaveCount(i + 1);
	}
	const header = page.locator("pi-header >> tk-header");
	expect(await header.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
	await page.locator("pi-session .scroll").evaluate((el) => el.scrollBy(0, -1));
	await expect.poll(async () => (await header.boundingBox())?.y).toBe(0);
});

// sharedStyles' .empty and accordion <details>/<summary> rules must not bleed into pi-web's welcome canvas or chat disclosures.
test("kit sharedStyles do not add dashed borders or accordion padding to chat views", async ({ page, isMobile }) => {
	test.skip(isMobile, "desktop once is enough");
	await page.goto("/#/new");
	const welcome = page.locator("pi-new-chat .welcome");
	await expect(welcome).toBeVisible();
	const welcomeStyle = await welcome.evaluate((el) => {
		const s = getComputedStyle(el);
		return { top: s.borderTopStyle, right: s.borderRightStyle, bottom: s.borderBottomStyle, left: s.borderLeftStyle };
	});
	expect(welcomeStyle).toEqual({ top: "none", right: "none", bottom: "none", left: "none" });

	await page.goto("/#/s/e2e-plan-session");
	const work = page.locator("pi-messages details.work").first();
	await expect(work).toBeVisible();
	await expect(work.locator("> summary")).toContainText("worked · 1 tool call");
	// Tool call stays collapsed inside the compact work group until clicked.
	const tool = page.locator("pi-messages details.tool").first();
	await expect(tool).toBeHidden();
	await work.locator("> summary").click();
	await expect(tool).toBeVisible();
	const toolMetrics = await tool.evaluate((el) => {
		const s = getComputedStyle(el);
		const sum = el.querySelector("summary")!;
		const ss = getComputedStyle(sum);
		const after = getComputedStyle(sum, "::after");
		return {
			paddingTop: s.paddingTop,
			paddingBottom: s.paddingBottom,
			summaryMinHeight: ss.minHeight,
			height: Math.round(el.getBoundingClientRect().height),
			afterContent: after.content,
		};
	});
	expect(toolMetrics.paddingTop).toBe("0px");
	expect(toolMetrics.paddingBottom).toBe("0px");
	expect(toolMetrics.summaryMinHeight).toBe("0px");
	expect(toolMetrics.height).toBeLessThan(38);
	expect(toolMetrics.afterContent).toBe("none");

	// Toggling compact mode off in Settings expands tool calls directly in the thread and persists.
	await page.goto("/#/settings");
	const compactGroup = page.getByRole("radiogroup", { name: "Compact mode" });
	await expect(compactGroup.getByRole("radio", { name: "on" })).toHaveAttribute("aria-checked", "true");
	await compactGroup.getByRole("radio", { name: "off" }).click();
	await page.goto("/#/s/e2e-plan-session");
	await expect(page.locator("pi-messages details.work")).toHaveCount(0);
	await expect(page.locator("pi-messages details.tool").first()).toBeVisible();

	// Toggling compact mode back on via the + chat menu collapses them again.
	await page.getByRole("button", { name: "Chat options" }).click();
	const compactSwitch = page.getByRole("switch", { name: /compact mode/i });
	await expect(compactSwitch).toHaveAttribute("aria-checked", "false");
	await compactSwitch.click();
	await expect(compactSwitch).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("Escape");
	await expect(page.locator("pi-messages details.work")).toHaveCount(1);
	await expect(page.locator("pi-messages details.tool").first()).toBeHidden();

	await page.goto("/#/s/e2e-custom-session");
	const think = page.locator("pi-messages details.think").first();
	await expect(think).toBeVisible();
	const thinkStyle = await think.evaluate((el) => {
		const s = getComputedStyle(el);
		const after = getComputedStyle(el.querySelector("summary")!, "::after");
		return {
			borderTop: s.borderTopStyle,
			borderBottom: s.borderBottomStyle,
			paddingTop: s.paddingTop,
			paddingBottom: s.paddingBottom,
			afterContent: after.content,
		};
	});
	expect(thinkStyle).toEqual({ borderTop: "none", borderBottom: "none", paddingTop: "0px", paddingBottom: "0px", afterContent: "none" });
});
