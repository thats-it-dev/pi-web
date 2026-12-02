import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "@playwright/test";
import ts from "typescript";
import { checkKitInvariants } from "../e2e/invariants.ts";
import { lintKitFiles, type LintFinding } from "../lint/index.ts";
import type { EvalCase } from "./cases.ts";

const KIT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = join(KIT_ROOT, "dist");

export interface CaseGrade {
	id: string;
	pass: boolean;
	lintErrors: string[];
	patternErrors: string[];
	typeErrors: string[];
	browserErrors: string[];
	invariantErrors: string[];
	behaviorErrors: string[];
}

/** Extracts the first fenced TS/JS block from an LLM reply (or falls back to the trimmed reply). */
export function extractCode(reply: string): string {
	// Strip <think>...</think> reasoning blocks if a model leaks them into content.
	const stripped = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
	const m = /```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/i.exec(stripped);
	return (m ? m[1] : stripped).trim();
}

/** Typechecks a standalone CDN-style component against `kit/dist/types`. */
export function typecheckCode(code: string): string[] {
	const dir = mkdtempSync(join(tmpdir(), "kit-eval-tc-"));
	try {
		const envPath = join(dir, "env.d.ts");
		const filePath = join(dir, "component.ts");
		writeFileSync(envPath, "declare const __APP_TITLE__: string;\n");
		writeFileSync(filePath, code);

		const program = ts.createProgram([envPath, filePath], {
			target: ts.ScriptTarget.ES2023,
			lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			strict: false,
			noEmit: true,
			skipLibCheck: true,
			useDefineForClassFields: false,
			experimentalDecorators: true,
			baseUrl: KIT_ROOT,
			paths: {
				"https://kit.thatsit.app/kit.js": ["./dist/kit.d.ts"],
				"https://kit.thatsit.app/lit.js": ["./dist/types/lit.d.ts"],
				"@thatsit/kit": ["./dist/kit.d.ts"],
			},
			typeRoots: [join(KIT_ROOT, "..", "node_modules", "@types")],
		});
		const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName === filePath);
		return diags.map((d) => {
			const pos = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
			const loc = pos ? `L${pos.line + 1}` : "?";
			return `${loc}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".ttf": "font/ttf",
	".json": "application/json",
};

export interface EvalServer {
	url: string;
	setComponent(tag: string, code: string): void;
	close(): Promise<void>;
}

/** Local HTTP server serving `kit/dist` + the currently-graded transpiled component. */
export async function startEvalServer(): Promise<EvalServer> {
	let currentJs = "";
	let currentTag = "div";

	const server: Server = createServer((req, res) => {
		const urlPath = (req.url ?? "/").split("?")[0];
		if (urlPath === "/" || urlPath === "/index.html") {
			const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<link rel="stylesheet" href="/kit.css" />
	<script src="/theme-init.js" data-key="eval:theme"></script>
</head>
<body>
	<${currentTag}></${currentTag}>
	<script type="module" src="/component.js"></script>
</body>
</html>`;
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end(html);
			return;
		}
		if (urlPath === "/component.js") {
			res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
			res.end(currentJs);
			return;
		}
		const filePath = join(DIST_DIR, urlPath.replace(/^\/+/, ""));
		try {
			const buf = readFileSync(filePath);
			res.writeHead(200, { "content-type": MIME[extname(filePath)] ?? "application/octet-stream" });
			res.end(buf);
		} catch {
			res.writeHead(404);
			res.end("Not found");
		}
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address() as { port: number };
	return {
		url: `http://127.0.0.1:${addr.port}`,
		setComponent(tag: string, code: string) {
			currentTag = tag;
			const rewritten = code
				.replace(/https:\/\/kit\.thatsit\.app\/lit\.js/g, "/lit.js")
				.replace(/https:\/\/kit\.thatsit\.app\/kit\.js/g, "/kit.js")
				.replace(/from\s+["']lit["']/g, 'from "/lit.js"')
				.replace(/from\s+["']@thatsit\/kit["']/g, 'from "/kit.js"');
			const out = ts.transpileModule(rewritten, {
				compilerOptions: {
					target: ts.ScriptTarget.ES2023,
					module: ts.ModuleKind.ESNext,
					useDefineForClassFields: false,
					experimentalDecorators: true,
				},
			});
			currentJs = `globalThis.__APP_TITLE__ = "Eval App";\n${out.outputText}`;
		},
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

export async function gradeCase(
	evalCase: EvalCase,
	code: string,
	browser: Browser,
	server: EvalServer,
): Promise<CaseGrade> {
	// 1. Static kit-lint
	const lintFindings: LintFinding[] = lintKitFiles([{ path: "src/component.ts", content: code }], { cdnMode: true, appName: "eval-app" });
	const lintErrors = lintFindings.filter((f) => f.severity === "error").map((f) => `[${f.rule}] L${f.line}: ${f.message}`);

	// 2. Task-specific required/forbidden patterns
	const patternErrors: string[] = [];
	for (const req of evalCase.requiredPatterns) {
		if (!req.re.test(code)) patternErrors.push(`Missing required pattern: ${req.label}`);
	}
	for (const forb of evalCase.forbiddenPatterns ?? []) {
		if (forb.re.test(code)) patternErrors.push(`Matched forbidden pattern: ${forb.label}`);
	}

	// 3. TypeScript check against kit/dist/types
	const typeErrors = typecheckCode(code);

	// 4. Live browser mount, invariants (dark + light at 390px phone), and interactive behavior
	const browserErrors: string[] = [];
	const invariantErrors: string[] = [];
	const behaviorErrors: string[] = [];

	server.setComponent(evalCase.tag, code);
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
	const page = await context.newPage();
	page.on("console", (m) => {
		if (m.type() === "error") browserErrors.push(`console.error: ${m.text()}`);
	});
	page.on("pageerror", (e) => browserErrors.push(`pageerror: ${e.message}`));

	try {
		await page.goto(server.url, { waitUntil: "networkidle" });
		try {
			await page.waitForFunction((t) => !!customElements.get(t), evalCase.tag, { timeout: 3000 });
		} catch {
			browserErrors.push(`Custom element <${evalCase.tag}> was never defined.`);
		}

		if (browserErrors.length === 0) {
			// Wait a frame for Lit render
			await page.evaluate(async (t) => {
				const el = document.querySelector(t) as { updateComplete?: Promise<unknown> } | null;
				if (el?.updateComplete) await el.updateComplete;
			}, evalCase.tag);

			const hasContent = await page.evaluate((t) => {
				const el = document.querySelector(t);
				return Boolean(el?.shadowRoot && el.shadowRoot.children.length > 0);
			}, evalCase.tag);
			if (!hasContent) browserErrors.push(`<${evalCase.tag}> rendered an empty shadow root.`);

			// Dark mode invariants
			await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
			for (const v of await checkKitInvariants(page)) {
				invariantErrors.push(`[dark/${v.check}] ${v.message}`);
			}

			// Light mode invariants
			await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
			for (const v of await checkKitInvariants(page)) {
				invariantErrors.push(`[light/${v.check}] ${v.message}`);
			}

			// Task behavior check (in dark mode)
			await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
			if (evalCase.verify) {
				behaviorErrors.push(...(await evalCase.verify(page)));
			}
		}
	} catch (err) {
		browserErrors.push(`runner error: ${(err as Error).message}`);
	} finally {
		await context.close();
	}

	const pass =
		lintErrors.length === 0 &&
		patternErrors.length === 0 &&
		typeErrors.length === 0 &&
		browserErrors.length === 0 &&
		invariantErrors.length === 0 &&
		behaviorErrors.length === 0;

	return {
		id: evalCase.id,
		pass,
		lintErrors,
		patternErrors,
		typeErrors,
		browserErrors,
		invariantErrors,
		behaviorErrors,
	};
}
