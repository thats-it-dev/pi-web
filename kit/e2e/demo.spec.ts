import { expect, test } from "@playwright/test";
import { checkKitInvariants } from "./invariants.ts";

test.beforeEach(async ({ page }) => {
	const errors: string[] = [];
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto("/");
	await page.waitForFunction(() => customElements.get("tk-shell"));
	expect(errors).toEqual([]);
});

test("defines core and upgraded elements", async ({ page }) => {
	for (const tag of ["tk-shell", "tk-header", "tk-sheet", "tk-confirm", "tk-tabs", "tk-tailnet-only", "tk-toasts"]) {
		expect(await page.evaluate((t) => !!customElements.get(t), tag)).toBe(true);
	}
});

test("phone drawer opens from the header and closes on link or overlay", async ({ page }, info) => {
	test.skip(info.project.name !== "phone");
	const nav = page.locator('tk-shell aside[aria-label="Demo pages"]');
	await page.locator("tk-header .menu").click();
	await expect(nav).toBeInViewport();
	await page.locator("tk-shell a[href='']").click();
	await expect(nav).not.toBeInViewport();
	await page.locator("tk-header .menu").click();
	await expect(nav).toBeInViewport();
	await page.locator("tk-shell .overlay").click({ position: { x: 380, y: 300 } });
	await expect(nav).not.toBeInViewport();
});

test("sheet closes on Escape", async ({ page }) => {
	await page.locator("#open-sheet").click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("toast shows its message", async ({ page }) => {
	await page.getByRole("button", { name: "Show toast" }).click();
	await expect(page.getByRole("status")).toContainText("Saved");
});

test("light-DOM .btn is styled from the kit tokens", async ({ page }) => {
	const s = await page.evaluate(() => {
		// Resolve --primary to rgb by painting it on a probe element.
		const probe = document.createElement("div");
		probe.style.backgroundColor = "var(--primary)";
		document.body.append(probe);
		const primary = getComputedStyle(probe).backgroundColor;
		probe.remove();
		const b = getComputedStyle(document.querySelector("button.btn:not(.ghost)")!);
		return { primary, bg: b.backgroundColor, radius: parseFloat(b.borderRadius) };
	});
	expect(s.bg).toBe(s.primary);
	expect(s.radius).toBeGreaterThan(0);
});

test("header actions slot sits at the right end of the title line", async ({ page }) => {
	const action = page.locator("tk-header button[slot='actions']");
	await expect(action).toBeVisible();
	const a = (await action.boundingBox())!;
	const t = (await page.locator("tk-header h1[slot='title']").boundingBox())!;
	expect(a.x).toBeGreaterThanOrEqual(t.x + t.width);
});

test("header action keeps its width, centre and view with a long title", async ({ page }) => {
	const action = page.locator("tk-header button[slot='actions']");
	// Fixed size and extra height: only flex: none keeps the width, only align-self: center keeps the centre.
	await action.evaluate((b) => Object.assign(b.style, { width: "44px", height: "44px", padding: "0" }));
	const before = (await action.boundingBox())!;
	await page.locator("tk-header h1[slot='title']").evaluate((h) => {
		h.textContent = "A very long title ".repeat(30);
		h.style.fontSize = "3rem"; // taller than the action, so baseline alignment would visibly offset it
	});
	const a = (await action.boundingBox())!;
	const row = (await page.locator("tk-header .l1").boundingBox())!;
	expect(a.width).toBe(before.width);
	expect(Math.abs(a.y + a.height / 2 - (row.y + row.height / 2))).toBeLessThanOrEqual(2);
	await expect(action).toBeInViewport({ ratio: 1 });
});

test("a header beside the page content keeps its own height; the content takes the rest", async ({ page }) => {
	const header = (await page.locator("tk-shell > tk-header").boundingBox())!;
	const section = (await page.locator("tk-shell > section:not([slot])").boundingBox())!;
	expect(header.height).toBeLessThan(120);
	expect(Math.round(section.y)).toBe(Math.round(header.y + header.height));
	expect(Math.round(section.y + section.height)).toBe(page.viewportSize()!.height);
});

test("theme button uses setTheme to update html, meta theme-color, and localStorage", async ({ page }) => {
	const before = await page.evaluate(() => document.documentElement.dataset.theme);
	await page.locator("#theme").click();
	const after = await page.evaluate(() => ({
		theme: document.documentElement.dataset.theme,
		stored: localStorage.getItem("thatsit:theme"),
		meta: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
	}));
	expect(after.theme).not.toBe(before);
	expect(after.stored).toBe(after.theme);
	expect(after.meta).toBe(after.theme === "dark" ? "#171717" : "#f1f1f1");
});

test("tk-confirm opens compact danger dialog, cancels, and confirms", async ({ page }) => {
	await page.locator("#open-confirm").click();
	const dlg = page.locator("#confirm tk-sheet dialog");
	await expect(dlg).toBeVisible();
	expect(await page.locator("#confirm tk-sheet").getAttribute("size")).toBe("sm");
	await page.locator("#confirm").getByRole("button", { name: "Keep it" }).click();
	await expect(dlg).toHaveCount(0);

	await page.locator("#open-confirm").click();
	await expect(dlg).toBeVisible();
	await page.locator("#confirm").getByRole("button", { name: "Delete" }).click();
	await expect(dlg).toHaveCount(0);
	await expect(page.getByRole("status")).toContainText("Board deleted");
});

test("tk-tabs switches panels by click and keyboard while skipping disabled tabs", async ({ page }) => {
	const tabs = page.locator("#demo-tabs");
	const overviewTab = tabs.locator('button[data-tab="overview"]');
	const historyTab = tabs.locator('button[data-tab="history"]');
	const overviewPanel = tabs.locator('[data-panel="overview"]');
	const historyPanel = tabs.locator('[data-panel="history"]');

	await expect(overviewPanel).toBeVisible();
	await expect(historyPanel).toBeHidden();
	await expect(overviewTab).toHaveAttribute("aria-selected", "true");

	await overviewTab.focus();
	await page.keyboard.press("ArrowRight");
	await expect(historyTab).toHaveAttribute("aria-selected", "true");
	await expect(historyPanel).toBeVisible();
	await expect(overviewPanel).toBeHidden();

	// ArrowRight from history skips disabled "locked" tab and wraps to overview.
	await page.keyboard.press("ArrowRight");
	await expect(overviewTab).toHaveAttribute("aria-selected", "true");
	await expect(overviewPanel).toBeVisible();
});

test("sharedStyles provides patternStyles, danger/busy buttons, and details styling", async ({ page }) => {
	const styles = await page.evaluate(() => {
		const card = getComputedStyle(document.querySelector(".card")!);
		const danger = getComputedStyle(document.querySelector(".btn.danger")!);
		const busy = getComputedStyle(document.querySelector('.btn[aria-busy="true"]')!);
		const probe = document.createElement("div");
		probe.style.backgroundColor = "var(--accent)";
		probe.style.color = "var(--panel)";
		document.body.append(probe);
		const accent = getComputedStyle(probe).backgroundColor;
		const panel = getComputedStyle(probe).color;
		probe.remove();
		return { cardBg: card.backgroundColor, panel, dangerBg: danger.backgroundColor, accent, busyPe: busy.pointerEvents };
	});
	expect(styles.cardBg).toBe(styles.panel);
	expect(styles.dangerBg).toBe(styles.accent);
	expect(styles.busyPe).toBe("none");

	const details = page.locator("#demo-details");
	await expect(details).not.toHaveAttribute("open", "");
	await details.locator("summary").click();
	await expect(details).toHaveAttribute("open", "");
});

test("tk-tailnet-only renders styled card and dispatches retry", async ({ page }) => {
	const fired = await page.evaluate(async () => {
		const el = document.createElement("tk-tailnet-only");
		let retried = false;
		el.addEventListener("retry", () => (retried = true));
		document.body.append(el);
		await (el as any).updateComplete;
		const btn = el.shadowRoot!.querySelector("button.btn") as HTMLButtonElement;
		btn.click();
		el.remove();
		return retried;
	});
	expect(fired).toBe(true);
});

test("tk-sheet size attribute adjusts desktop width", async ({ page }, info) => {
	test.skip(info.project.name === "phone", "desktop width sizing");
	await page.locator("#open-sheet").click();
	const sheet = page.locator("#sheet");
	const dlg = sheet.locator("dialog");
	await expect(dlg).toBeVisible();
	const mdW = (await dlg.boundingBox())!.width;
	await sheet.evaluate((el) => el.setAttribute("size", "sm"));
	const smW = (await dlg.boundingBox())!.width;
	await sheet.evaluate((el) => el.setAttribute("size", "lg"));
	const lgW = (await dlg.boundingBox())!.width;
	expect(smW).toBeLessThan(mdW);
	expect(lgW).toBeGreaterThan(mdW);
});

test(".u.plain renders in --text-primary with a --primary underline on hover", async ({ page }, info) => {
	test.skip(info.project.name === "phone", "hover interaction");
	const link = page.locator("a.u.plain").first();
	await link.scrollIntoViewIfNeeded();
	const before = await link.evaluate((el) => {
		const probe = document.createElement("div");
		probe.style.color = "var(--text-primary)";
		probe.style.backgroundColor = "var(--primary)";
		document.body.append(probe);
		const textPrimary = getComputedStyle(probe).color;
		const primary = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return {
			color: getComputedStyle(el).color,
			textPrimary,
			primary,
			afterBg: getComputedStyle(el, "::after").backgroundColor,
			afterW: parseFloat(getComputedStyle(el, "::after").width),
		};
	});
	expect(before.color).toBe(before.textPrimary);
	expect(before.afterBg).toBe(before.primary);
	expect(before.afterW).toBe(0);
	await link.hover();
	await expect.poll(() => link.evaluate((el) => parseFloat(getComputedStyle(el, "::after").width))).toBeGreaterThan(20);
});

test("header title is vertically centered with header buttons", async ({ page }) => {
	const title = (await page.locator("tk-header h1[slot='title']").boundingBox())!;
	const row = (await page.locator("tk-header .l1").boundingBox())!;
	const action = (await page.locator("tk-header button[slot='actions']").boundingBox())!;
	const titleMid = title.y + title.height / 2;
	const rowMid = row.y + row.height / 2;
	const actionMid = action.y + action.height / 2;
	expect(Math.abs(titleMid - rowMid)).toBeLessThanOrEqual(2);
	expect(Math.abs(titleMid - actionMid)).toBeLessThanOrEqual(2);
});

test("tk-progress dispatches tk-goal-reached without layout shift", async ({ page }) => {
	const prog = page.locator("#prog");
	await prog.scrollIntoViewIfNeeded();
	await prog.evaluate((el: any) => {
		el.value = 10;
		el.max = 20;
	});
	await expect(prog.locator(".nums")).toHaveText("10 / 20 min");
	const heightBefore = (await prog.boundingBox())!.height;
	await page.evaluate(() => {
		(window as any).__goalEvents = 0;
		document.getElementById("prog")!.addEventListener("tk-goal-reached", () => (window as any).__goalEvents++);
	});
	await prog.evaluate((el: any) => {
		el.value = 20;
	});
	await expect(prog.locator(".fill.done")).toHaveCount(1);
	await expect(prog.locator('[role="progressbar"]')).toHaveAttribute("aria-valuetext", /goal reached/);
	const heightAfter = (await prog.boundingBox())!.height;
	expect(Math.abs(heightAfter - heightBefore)).toBeLessThanOrEqual(0.5);
	expect(await page.evaluate(() => (window as any).__goalEvents)).toBe(1);
	// Incrementing further past max does not fire again.
	await prog.evaluate((el: any) => {
		el.value = 25;
	});
	expect(await page.evaluate(() => (window as any).__goalEvents)).toBe(1);
});

test("demo page passes kit invariants in both light and dark themes", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	expect(await checkKitInvariants(page)).toEqual([]);
	await page.locator("#theme").click();
	expect(await checkKitInvariants(page)).toEqual([]);
});
