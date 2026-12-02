import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { lintAtprotoFiles } from "../lint/index.ts";
import type { AtprotoEvalCase } from "./cases.ts";

const EVALS_ROOT = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = join(EVALS_ROOT, "..");

export interface AtprotoCaseGrade {
	id: string;
	pass: boolean;
	lintErrors: string[];
	patternErrors: string[];
	typeErrors: string[];
	runtimeErrors: string[];
	behaviorErrors: string[];
}

/** Extracts the first fenced TS/JS block from an LLM reply (strips leaked <think> tags). */
export function extractCode(reply: string): string {
	const stripped = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
	const m = /```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/i.exec(stripped);
	return (m ? m[1] : stripped).trim();
}

/** Typechecks a generated standalone TypeScript module against ES2023 + DOM + MockPds types. */
export function typecheckCode(code: string, extraTypes = ""): string[] {
	const dir = mkdtempSync(join(tmpdir(), "atproto-eval-tc-"));
	try {
		const envPath = join(dir, "env.d.ts");
		const filePath = join(dir, "solution.ts");
		writeFileSync(envPath, extraTypes || "export {};\n");
		writeFileSync(filePath, code);

		const program = ts.createProgram([envPath, filePath], {
			target: ts.ScriptTarget.ES2023,
			lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			strict: false,
			noEmit: true,
			skipLibCheck: true,
			typeRoots: [join(SKILL_ROOT, "..", "..", "node_modules", "@types")],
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

/** Transpiles and dynamically imports a generated TypeScript module in an isolated temp file. */
async function importGeneratedModule(code: string): Promise<{ mod: Record<string, unknown>; cleanup: () => void }> {
	const dir = mkdtempSync(join(tmpdir(), "atproto-eval-run-"));
	const cleanup = () => rmSync(dir, { recursive: true, force: true });
	try {
		const out = ts.transpileModule(code, {
			compilerOptions: {
				target: ts.ScriptTarget.ES2023,
				module: ts.ModuleKind.ESNext,
			},
		});
		const modPath = join(dir, "solution.mjs");
		writeFileSync(modPath, out.outputText);
		const mod = (await import(`${pathToFileURL(modPath).href}?t=${Date.now()}-${Math.random()}`)) as Record<string, unknown>;
		return { mod, cleanup };
	} catch (err) {
		cleanup();
		throw err;
	}
}

export async function gradeAtprotoCase(evalCase: AtprotoEvalCase, code: string): Promise<AtprotoCaseGrade> {
	// 1. Static atproto-lint
	const lintFindings = lintAtprotoFiles([{ path: evalCase.virtualPath, content: code }]);
	const lintErrors = lintFindings.filter((f) => f.severity === "error").map((f) => `[${f.rule}] L${f.line}: ${f.message}`);

	// 2. Task-specific required/forbidden patterns
	const patternErrors: string[] = [];
	for (const req of evalCase.requiredPatterns ?? []) {
		if (!req.re.test(code)) patternErrors.push(`Missing required pattern: ${req.label}`);
	}
	for (const forb of evalCase.forbiddenPatterns ?? []) {
		if (forb.re.test(code)) patternErrors.push(`Matched forbidden pattern: ${forb.label}`);
	}

	// 3. TypeScript check
	const typeErrors = typecheckCode(code, evalCase.extraTypes);

	// 4. Transpile, import, and run deterministic MockPds behavioral tests
	const runtimeErrors: string[] = [];
	const behaviorErrors: string[] = [];

	if (typeErrors.length === 0) {
		let cleanup: (() => void) | undefined;
		try {
			const loaded = await importGeneratedModule(code);
			cleanup = loaded.cleanup;
			const errors = await evalCase.verify(loaded.mod);
			behaviorErrors.push(...errors);
		} catch (err) {
			runtimeErrors.push((err as Error).message || String(err));
		} finally {
			cleanup?.();
		}
	}

	const pass =
		lintErrors.length === 0 &&
		patternErrors.length === 0 &&
		typeErrors.length === 0 &&
		runtimeErrors.length === 0 &&
		behaviorErrors.length === 0;

	return {
		id: evalCase.id,
		pass,
		lintErrors,
		patternErrors,
		typeErrors,
		runtimeErrors,
		behaviorErrors,
	};
}
