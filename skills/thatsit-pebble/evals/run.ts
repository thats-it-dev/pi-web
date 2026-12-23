#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PEBBLE_EVAL_CASES, type PebbleEvalCase } from "./cases.ts";
import { extractFiles, gradePebbleCase, hasPebbleTool, type PebbleCaseGrade } from "./grader.ts";

const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_MD = readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8");

function arg(name: string, fallback?: string): string | undefined {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function hasFlag(name: string): boolean {
	return process.argv.includes(`--${name}`);
}

const MODEL_ALIASES: Record<string, string> = {
	"flash-auto": "qwen3.8-flash-next",
	"inkling-auto": "inkling-2-mini",
	"caveling-auto": "caveling-2-mini",
	"qwen4-auto": "qwen4-35b-a3b",
};

const baseUrl = arg("base-url", "http://localhost:9000/v1")!;
const mode = arg("mode", "both") as "baseline" | "skill" | "both";
const caseFilter = arg("case");
const thinking = arg("thinking", "low")!;
const outFile = arg("out");
const modelArg = arg("model", "caveling-auto")!;
const noEmu = hasFlag("no-emu");
const noBuild = hasFlag("no-build");

function resolveModels(spec: string): string[] {
	return spec
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => MODEL_ALIASES[s] ?? s);
}

interface CompletionResult {
	text: string;
	promptTokens: number;
	completionTokens: number;
	ms: number;
}

async function warmup(modelId: string): Promise<void> {
	try {
		await fetch(`${baseUrl}/chat/completions`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: "Bearer local" },
			body: JSON.stringify({ model: modelId, messages: [{ role: "user", content: "hi" }], max_tokens: 1 }),
		});
	} catch {
		// Ignore warmup errors; real generate() surfaces persistent failures.
	}
}

async function generate(modelId: string, system: string, prompt: string): Promise<CompletionResult> {
	const t0 = performance.now();
	const body: Record<string, unknown> = {
		model: modelId,
		messages: [
			{ role: "system", content: system },
			{ role: "user", content: prompt },
		],
		temperature: 0.2,
		max_tokens: 8192,
	};
	if (modelId.startsWith("inkling") || modelId.startsWith("caveling")) {
		body.chat_template_kwargs = { reasoning_effort: thinking === "off" ? "none" : thinking };
	} else {
		body.chat_template_kwargs =
			thinking === "off"
				? { enable_thinking: false }
				: { enable_thinking: true, reasoning_effort: thinking };
	}

	const res = await fetch(`${baseUrl}/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: "Bearer local" },
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new Error(`chat/completions failed (${res.status}): ${await res.text()}`);
	const json = (await res.json()) as {
		choices: { message?: { content?: string } }[];
		usage?: { prompt_tokens?: number; completion_tokens?: number };
	};
	return {
		text: json.choices[0]?.message?.content ?? "",
		promptTokens: json.usage?.prompt_tokens ?? 0,
		completionTokens: json.usage?.completion_tokens ?? 0,
		ms: Math.round(performance.now() - t0),
	};
}

const BASELINE_SYSTEM =
	"You are a Pebble Alloy (Moddable JS + Piu + pebble-ui + PKJS) watchapp developer targeting emery (Pebble Time 2). Follow the requested output format strictly with fenced code blocks only.";

const SKILL_SYSTEM = `${BASELINE_SYSTEM}\n\nFollow these Pebble Alloy & pebble-ui rules strictly:\n\n${SKILL_MD}`;

interface CaseRun {
	model: string;
	mode: "baseline" | "skill";
	grade: PebbleCaseGrade;
	files: Record<string, string>;
	promptTokens: number;
	completionTokens: number;
	ms: number;
}

async function main(): Promise<void> {
	const models = resolveModels(modelArg);
	const cases: PebbleEvalCase[] = caseFilter ? PEBBLE_EVAL_CASES.filter((c) => c.id === caseFilter) : PEBBLE_EVAL_CASES;
	if (cases.length === 0) throw new Error(`Unknown --case "${caseFilter}"`);
	const modes: ("baseline" | "skill")[] = mode === "both" ? ["baseline", "skill"] : [mode];

	const runBuild = !noBuild && hasPebbleTool();
	const runEmulator = !noEmu && runBuild;
	console.log(
		`pebble-evals | models=${models.join(",")} | thinking=${thinking} | modes=${modes.join(",")} | cases=${cases.length} | build=${runBuild} | emu=${runEmulator}`,
	);
	const runs: CaseRun[] = [];

	try {
		for (const model of models) {
			console.log(`\n########## Model: ${model} ##########`);
			await warmup(model);
			for (const m of modes) {
				const system = m === "skill" ? SKILL_SYSTEM : BASELINE_SYSTEM;
				console.log(`\n=== ${model} | Mode: ${m} ===`);
				for (const c of cases) {
					const gen = await generate(model, system, c.prompt);
					const files = extractFiles(gen.text, c.defaultPath);
					const grade = await gradePebbleCase(c, files, { runBuild, runEmulator });
					runs.push({ model, mode: m, grade, files, promptTokens: gen.promptTokens, completionTokens: gen.completionTokens, ms: gen.ms });
					const status = grade.pass ? "PASS" : "FAIL";
					const errs = [
						...grade.missingFiles.map((f) => `[missing] ${f}`),
						...grade.lintErrors,
						...grade.patternErrors,
						...grade.pkjsErrors.map((e) => `[pkjs] ${e}`),
						...grade.buildErrors.map((e) => `[build] ${e}`),
						...grade.emulatorErrors.map((e) => `[emu] ${e}`),
					];
					const xsa = grade.xsaBytes !== null ? `, xsa=${grade.xsaBytes}B` : "";
					console.log(
						`  [${status}] ${c.id.padEnd(26)} (${gen.ms}ms, in=${gen.promptTokens}, out=${gen.completionTokens}${xsa})${
							errs.length ? `\n         ${errs.slice(0, 6).join("\n         ")}` : ""
						}`,
					);
				}
			}
		}
	} finally {
		if (runEmulator) {
			spawnSync("pebble", ["kill"], { timeout: 10_000 });
		}
	}

	console.log("\n=== Summary ===");
	for (const model of models) {
		for (const m of modes) {
			const sub = runs.filter((r) => r.model === model && r.mode === m);
			const passed = sub.filter((r) => r.grade.pass).length;
			const avgMs = Math.round(sub.reduce((a, b) => a + b.ms, 0) / sub.length);
			const avgIn = Math.round(sub.reduce((a, b) => a + b.promptTokens, 0) / sub.length);
			console.log(`  ${model.padEnd(20)} ${m.padEnd(10)} ${passed}/${sub.length} passed (${Math.round((passed / sub.length) * 100)}%) | avg ${avgMs}ms | avg prompt ${avgIn} tok`);
		}
	}

	const resultsDir = join(SKILL_ROOT, "evals", "results");
	mkdirSync(resultsDir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const label = models.join("+").replace(/[^a-z0-9._+-]/gi, "_");
	const reportPath = outFile ?? join(resultsDir, `${stamp}-${label}.json`);
	writeFileSync(reportPath, JSON.stringify({ models, thinking, runBuild, runEmulator, timestamp: new Date().toISOString(), runs }, null, 2));
	console.log(`Report saved: ${reportPath}`);
}

await main();
