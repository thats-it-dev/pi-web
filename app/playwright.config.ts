import { defineConfig, devices } from "@playwright/test";

const HUB_PORT = 7898; // keep in sync with e2e/hub-for-e2e.ts
const APP_PORT = Number(process.env.PI_WEB_E2E_PORT) || 5173;

export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	expect: { timeout: 15_000 },
	workers: 1,
	use: { baseURL: `http://localhost:${APP_PORT}`, trace: "retain-on-failure" },
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"] } },
		{ name: "phone", use: { ...devices["Pixel 7"] } },
	],
	webServer: [
		{ command: "node e2e/hub-for-e2e.ts", port: HUB_PORT, reuseExistingServer: false, timeout: 30_000, env: { PI_WEB_E2E_PORT: String(APP_PORT) } },
		{ command: `npx vite --port ${APP_PORT} --strictPort`, port: APP_PORT, reuseExistingServer: false, env: { PI_WEB_HUB: `http://127.0.0.1:${HUB_PORT}`, PI_WEB_E2E_PORT: String(APP_PORT) } },
	],
});
