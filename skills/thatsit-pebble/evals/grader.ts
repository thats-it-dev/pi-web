import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EMULATOR_XSA_CEILING, lintPebbleFiles, type PebbleLintFile } from "../lint/index.ts";
import type { EmulatorCheckContext, PebbleEvalCase, PebbleTourStep, ShotMetrics } from "./cases.ts";

const EVALS_ROOT = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = join(EVALS_ROOT, "..");
const REPO_ROOT = join(SKILL_ROOT, "..", "..");

// Valid 16x16 RGBA PNG (centered 8x8 black square on transparent) for bitmapSkin(1) resources.
const ICON_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGNgGAWMWMT+k6KHiVIXjBowGAwYBQwMABuZARA0wE6qAAAAAElFTkSuQmCC",
	"base64",
);

const FATAL_LOG_PATTERNS: [RegExp, string][] = [
	[/fxMapArchive failed/i, "fxMapArchive failed (code archive exceeds emulator heap)"],
	[/fxAbort[\s\S]{0,40}memory full/i, "fxAbort: memory full"],
	[/\bmemory full\b/i, "memory full"],
	[/Slot allocation[^\n]*failed/i, "Slot allocation failed"],
	[/Chunk allocation[^\n]*failed/i, "Chunk allocation failed"],
	[/stack overflow/i, "stack overflow"],
	[/pebble-ui:\s*[^\n]*is undefined/i, "pebble-ui undefined option error"],
	[/No contents!/i, "No contents! (importNow inside template)"],
	[/(?:TypeError|ReferenceError|SyntaxError|RangeError):[^\n]*/i, "JS runtime error"],
	[/App fault!|Unhandled exception/i, "App fault / unhandled exception"],
];

export interface PebbleCaseGrade {
	id: string;
	pass: boolean;
	missingFiles: string[];
	lintErrors: string[];
	patternErrors: string[];
	pkjsErrors: string[];
	buildErrors: string[];
	xsaBytes: number | null;
	emulatorErrors: string[];
	emulatorSkipped: boolean;
}

export interface GradeOptions {
	runBuild?: boolean;
	runEmulator?: boolean;
}

function normalizePath(raw: string): string {
	return raw
		.trim()
		.replace(/^["'`]+|["'`]+$/g, "")
		.replace(/^\.\//, "")
		.replace(/^\/+/, "");
}

function extractPathFromInfo(info: string): string | null {
	const cleaned = info.trim();
	const kv = /(?:file|path|title)\s*=\s*["']?([^\s"']+)["']?/i.exec(cleaned);
	if (kv) return normalizePath(kv[1]);
	const tokens = cleaned.split(/\s+/);
	for (let i = 1; i < tokens.length; i++) {
		const t = tokens[i].replace(/^["'`]+|["'`]+$/g, "");
		if (/[/.]/.test(t) && !t.startsWith("-")) return normalizePath(t);
	}
	return null;
}

function extractPathFromHeading(beforeFence: string): string | null {
	const lines = beforeFence.split("\n").slice(-4).reverse();
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const m = /(?:^#{1,6}\s*|\*\*|`)?((?:src\/[\w./-]+|package\.json|wscript|[\w.-]+\.(?:js|mjs|json|c)))(?:`|\*\*|:)?\s*$/i.exec(trimmed);
		if (m) return normalizePath(m[1]);
		break;
	}
	return null;
}

/** Extracts one or more files from an LLM reply containing fenced code blocks. */
export function extractFiles(reply: string, defaultPath: string): Record<string, string> {
	const stripped = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
	const out: Record<string, string> = {};
	const fenceRe = /```([^\n]*)\n([\s\S]*?)```/g;
	const blocks: { info: string; body: string; before: string }[] = [];
	let lastEnd = 0;
	for (const m of stripped.matchAll(fenceRe)) {
		const idx = m.index ?? 0;
		blocks.push({ info: m[1] ?? "", body: m[2] ?? "", before: stripped.slice(lastEnd, idx) });
		lastEnd = idx + m[0].length;
	}

	if (blocks.length === 0) {
		if (stripped) out[normalizePath(defaultPath)] = stripped;
		return out;
	}

	for (const b of blocks) {
		let body = b.body;
		let filePath = extractPathFromInfo(b.info);

		// Check first line for `// file: path`, `/* file: path */`, `# file: path`, or `// src/...`
		const firstNl = body.indexOf("\n");
		const firstLine = (firstNl >= 0 ? body.slice(0, firstNl) : body).trim();
		const linePathMatch =
			/^(?:\/\/|#|\/\*)\s*(?:file\s*:\s*)?((?:src\/[\w./-]+|package\.json|wscript|[\w.-]+\.(?:js|mjs|json|c)))\s*(?:\*\/)?$/i.exec(firstLine);
		if (linePathMatch) {
			if (!filePath) filePath = normalizePath(linePathMatch[1]);
			body = firstNl >= 0 ? body.slice(firstNl + 1) : "";
		}

		if (!filePath) filePath = extractPathFromHeading(b.before);
		if (!filePath && blocks.length === 1) filePath = normalizePath(defaultPath);
		if (!filePath) continue;

		// Strip leading comment line from JSON files if model put one after another header
		if (/\.json$/i.test(filePath)) {
			body = body.replace(/^\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*\n/, "");
		}
		out[filePath] = body.trim() + "\n";
	}
	return out;
}

let cachedHasPebble: boolean | null = null;
export function hasPebbleTool(): boolean {
	if (cachedHasPebble !== null) return cachedHasPebble;
	const res = spawnSync("which", ["pebble"], { encoding: "utf8" });
	cachedHasPebble = res.status === 0 && Boolean(res.stdout.trim());
	return cachedHasPebble;
}

function findPebbleUiDir(): string | null {
	const candidates = [join(REPO_ROOT, "watch", "pebble-ui"), join(homedir(), "workspace", "pebble-ui")];
	for (const dir of candidates) {
		if (existsSync(join(dir, "modules", "sdk.js"))) return dir;
	}
	return null;
}

export interface BuildResult {
	ok: boolean;
	xsaBytes: number | null;
	errors: string[];
	dir: string;
	cleanup: () => void;
}

/** Materializes a Pebble Alloy project in a temp dir, runs `pebble build`, and checks `mc.xsa` size. */
export function buildPebbleProject(files: Record<string, string>): BuildResult {
	const dir = mkdtempSync(join(tmpdir(), "pebble-eval-build-"));
	const cleanup = () => rmSync(dir, { recursive: true, force: true });
	const errors: string[] = [];

	const pebbleUi = findPebbleUiDir();
	if (!pebbleUi) {
		return { ok: false, xsaBytes: null, errors: ["pebble-ui directory not found (watch/pebble-ui or ~/workspace/pebble-ui)"], dir, cleanup };
	}

	try {
		symlinkSync(pebbleUi, join(dir, "pebble-ui"));
		const watchNodeModules = join(REPO_ROOT, "watch", "app", "node_modules");
		if (existsSync(watchNodeModules)) {
			symlinkSync(watchNodeModules, join(dir, "node_modules"));
		}

		// Always provide resources/images/icon.png for bitmapSkin(1) cases
		const imgDir = join(dir, "resources", "images");
		mkdirSync(imgDir, { recursive: true });
		writeFileSync(join(imgDir, "icon.png"), ICON_PNG);

		for (const [relPath, content] of Object.entries(files)) {
			const full = join(dir, relPath);
			mkdirSync(dirname(full), { recursive: true });
			writeFileSync(full, content);
		}

		const res = spawnSync("pebble", ["build"], {
			cwd: dir,
			encoding: "utf8",
			timeout: 90_000,
			env: { ...process.env, PYTHONUNBUFFERED: "1" },
		});

		if (res.status !== 0) {
			const tail = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n");
			errors.push(`pebble build failed (exit ${res.status}):\n${tail}`);
			return { ok: false, xsaBytes: null, errors, dir, cleanup };
		}

		const xsaPath = join(dir, "build", "mods", "emery", "mc.xsa");
		let xsaBytes: number | null = null;
		if (existsSync(xsaPath)) {
			xsaBytes = statSync(xsaPath).size;
			if (xsaBytes > EMULATOR_XSA_CEILING) {
				errors.push(`mc.xsa is ${xsaBytes} B, exceeding emulator ceiling of ${EMULATOR_XSA_CEILING} B (+${xsaBytes - EMULATOR_XSA_CEILING} B)`);
			}
		} else {
			errors.push("pebble build succeeded but build/mods/emery/mc.xsa was not produced");
		}

		return { ok: errors.length === 0, xsaBytes, errors, dir, cleanup };
	} catch (err) {
		errors.push(`build exception: ${(err as Error).message}`);
		return { ok: false, xsaBytes: null, errors, dir, cleanup };
	}
}

const SLEEP = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const ANALYZE_PNG_PY = `
import json, sys
from collections import Counter
from PIL import Image

def runs(vals):
    out = []
    for n in vals:
        if out and n == out[-1][1] + 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return out

def hx(c):
    return "#%02X%02X%02X" % c

mode = sys.argv[1]
if mode == "metrics":
    im = Image.open(sys.argv[2]).convert("RGB")
    w, h = im.size
    px = im.load()
    counts = Counter(px[x, y] for y in range(h) for x in range(w))
    bg, bg_n = counts.most_common(1)[0]
    total = w * h
    rows = [y for y in range(h) if any(px[x, y] != bg for x in range(w))]
    print(json.dumps({
        "width": w,
        "height": h,
        "dominantHex": hx(bg),
        "dominantPct": round(bg_n * 100 / total, 1),
        "topColors": [{"hex": hx(c), "pct": round(n * 100 / total, 1)} for c, n in counts.most_common(6)],
        "nonBgPixels": total - bg_n,
        "bandCount": len(runs(rows)),
    }))
elif mode == "diff":
    a = Image.open(sys.argv[2]).convert("RGB")
    b = Image.open(sys.argv[3]).convert("RGB")
    if a.size != b.size:
        print(a.size[0] * a.size[1])
    else:
        pa, pb = list(a.getdata()), list(b.getdata())
        print(sum(1 for x, y in zip(pa, pb) if x != y))
`;

function analyzePng(pngPath: string): ShotMetrics {
	const raw = execFileSync("python3", ["-c", ANALYZE_PNG_PY, "metrics", pngPath], { encoding: "utf8", timeout: 10_000 });
	return JSON.parse(raw) as ShotMetrics;
}

function diffPngs(aPath: string, bPath: string): number {
	const raw = execFileSync("python3", ["-c", ANALYZE_PNG_PY, "diff", aPath, bPath], { encoding: "utf8", timeout: 10_000 });
	return Number.parseInt(raw.trim(), 10) || 0;
}

export function scanEmulatorLog(log: string): string[] {
	const errs: string[] = [];
	for (const [re, label] of FATAL_LOG_PATTERNS) {
		const m = re.exec(log);
		if (m) errs.push(`emulator log: ${label} (${m[0].trim().slice(0, 100)})`);
	}
	return errs;
}

/** Boots/reuses emery emulator, installs the built app, runs steps, and collects log + screenshot metrics. */
export async function runEmulatorTour(projectDir: string, steps: PebbleTourStep[]): Promise<{ errors: string[]; ctx: EmulatorCheckContext }> {
	const shotsDir = join(projectDir, ".eval-shots");
	mkdirSync(shotsDir, { recursive: true });
	const logPath = join(shotsDir, "log.txt");
	const shotPaths: Record<string, string> = {};
	const shots: Record<string, ShotMetrics> = {};
	const errors: string[] = [];

	// Reset emulator cleanly and wait until qemu-pebble has actually exited (pebble kill returns early)
	spawnSync("pebble", ["kill"], { cwd: projectDir, timeout: 10_000 });
	const killDeadline = Date.now() + 4000;
	while (Date.now() < killDeadline) {
		const check = spawnSync("pgrep", ["-f", "qemu-pebble"], { encoding: "utf8" });
		if (check.status !== 0) break;
		await SLEEP(200);
	}
	await SLEEP(400);

	// Spawn `pebble install --emulator emery --logs` streaming into log.txt
	// Force dummy SDL video/audio drivers so headless qemu-pebble never segfaults under GPU memory pressure.
	const emuEnv = { ...process.env, PYTHONUNBUFFERED: "1", SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" };
	const logChunks: string[] = [];
	const installProc = spawn("pebble", ["install", "--emulator", "emery", "--logs"], {
		cwd: projectDir,
		env: emuEnv,
		stdio: ["ignore", "pipe", "pipe"],
	});
	installProc.stdout?.on("data", (d: Buffer) => logChunks.push(d.toString("utf8")));
	installProc.stderr?.on("data", (d: Buffer) => logChunks.push(d.toString("utf8")));

	try {
		// Wait until app has installed/launched (detect launch marker or fallback to 14s)
		const deadline = Date.now() + 14_000;
		let installedAt = 0;
		while (Date.now() < deadline) {
			const logSoFar = logChunks.join("");
			if (scanEmulatorLog(logSoFar).length > 0) {
				await SLEEP(400);
				break;
			}
			if (!installedAt && /Install successful|Launching|xsHost\.c|pkjs>/i.test(logSoFar)) {
				installedAt = Date.now();
			}
			if (installedAt && Date.now() - installedAt >= 1800) break;
			if (installProc.exitCode !== null) break;
			await SLEEP(250);
		}

		// Execute tour steps only if no fatal crash happened at boot and install did not fail
		const bootLog = logChunks.join("");
		const bootErrors = scanEmulatorLog(bootLog);
		if (installProc.exitCode !== null && installProc.exitCode !== 0 && bootErrors.length === 0) {
			const tail = bootLog.trim().split("\n").slice(-5).join(" | ");
			errors.push(`pebble install exited ${installProc.exitCode}: ${tail}`);
		} else if (bootErrors.length === 0) {
			for (const step of steps) {
				if (step.type === "wait") {
					await SLEEP(step.ms);
				} else if (step.type === "click") {
					const r = spawnSync("pebble", ["emu-button", "--emulator", "emery", "click", step.button], {
						cwd: projectDir,
						encoding: "utf8",
						timeout: 15_000,
					});
					if (r.status !== 0) {
						errors.push(`emu-button click ${step.button} failed: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
						break;
					}
					await SLEEP(step.waitMs ?? 500);
				} else if (step.type === "shot") {
					const outPng = join(shotsDir, `${step.name}.png`);
					const r = spawnSync("pebble", ["screenshot", "--no-open", "--emulator", "emery", outPng], {
						cwd: projectDir,
						encoding: "utf8",
						timeout: 20_000,
					});
					if (r.status !== 0 || !existsSync(outPng)) {
						errors.push(`screenshot "${step.name}" failed: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
						break;
					} else {
						shotPaths[step.name] = outPng;
						shots[step.name] = analyzePng(outPng);
					}
				}
			}
		}
	} finally {
		try {
			installProc.kill("SIGINT");
		} catch {}
		await SLEEP(300);
		if (installProc.exitCode === null) {
			try {
				installProc.kill("SIGKILL");
			} catch {}
		}
	}

	const fullLog = logChunks.join("");
	writeFileSync(logPath, fullLog);
	errors.push(...scanEmulatorLog(fullLog));

	const ctx: EmulatorCheckContext = {
		log: fullLog,
		shots,
		diffPixels: (a, b) => {
			if (!shotPaths[a] || !shotPaths[b]) return 0;
			return diffPngs(shotPaths[a], shotPaths[b]);
		},
	};
	return { errors, ctx };
}

export async function gradePebbleCase(
	evalCase: PebbleEvalCase,
	extractedFiles: Record<string, string>,
	options: GradeOptions = {},
): Promise<PebbleCaseGrade> {
	const runBuild = options.runBuild ?? true;
	const runEmulator = options.runEmulator ?? true;

	// 1. Check expected files were provided
	const missingFiles = evalCase.expectedFiles.filter((f) => !extractedFiles[f]);

	// Merge base scaffold files with LLM-generated files
	const mergedFiles: Record<string, string> = { ...evalCase.baseFiles, ...extractedFiles };

	// 2. Static pebble-lint across the merged project
	const lintInput: PebbleLintFile[] = Object.entries(mergedFiles).map(([path, content]) => ({ path, content }));
	const lintFindings = lintPebbleFiles(lintInput);
	const lintErrors = lintFindings
		.filter((f) => f.severity === "error")
		.map((f) => `[${f.rule}] ${f.file}:L${f.line}: ${f.message}`);

	// 3. Task-specific required/forbidden patterns
	const patternErrors: string[] = [];
	const combinedGenerated = Object.values(extractedFiles).join("\n");
	for (const req of evalCase.requiredPatterns ?? []) {
		const hay = req.file ? (extractedFiles[req.file] ?? "") : combinedGenerated;
		if (!req.re.test(hay)) patternErrors.push(`Missing required pattern: ${req.label}`);
	}
	for (const forb of evalCase.forbiddenPatterns ?? []) {
		const hay = forb.file ? (extractedFiles[forb.file] ?? "") : combinedGenerated;
		if (forb.re.test(hay)) patternErrors.push(`Matched forbidden pattern: ${forb.label}`);
	}

	// 4. PKJS behavioral test (if applicable)
	const pkjsErrors: string[] = [];
	if (evalCase.verifyPkjs && missingFiles.length === 0) {
		pkjsErrors.push(...(await evalCase.verifyPkjs(mergedFiles)));
	}

	// 5. Real `pebble build` + `mc.xsa` ceiling check + headless `emery` emulator tour
	const buildErrors: string[] = [];
	const emulatorErrors: string[] = [];
	let xsaBytes: number | null = null;
	let emulatorSkipped = !runEmulator || !evalCase.tour;

	const shouldBuild = runBuild && (evalCase.checkBuild ?? true) && missingFiles.length === 0 && hasPebbleTool();
	if (shouldBuild) {
		const build = buildPebbleProject(mergedFiles);
		xsaBytes = build.xsaBytes;
		buildErrors.push(...build.errors);
		try {
			if (build.ok && runEmulator && evalCase.tour && evalCase.tour.length > 0) {
				emulatorSkipped = false;
				const { errors: emuErrs, ctx } = await runEmulatorTour(build.dir, evalCase.tour);
				emulatorErrors.push(...emuErrs);
				if (emuErrs.length === 0 && evalCase.verifyEmulator) {
					emulatorErrors.push(...evalCase.verifyEmulator(ctx));
				}
			}
		} finally {
			build.cleanup();
		}
	} else if (runBuild && !hasPebbleTool()) {
		emulatorSkipped = true;
	}

	const pass =
		missingFiles.length === 0 &&
		lintErrors.length === 0 &&
		patternErrors.length === 0 &&
		pkjsErrors.length === 0 &&
		buildErrors.length === 0 &&
		emulatorErrors.length === 0;

	return {
		id: evalCase.id,
		pass,
		missingFiles,
		lintErrors,
		patternErrors,
		pkjsErrors,
		buildErrors,
		xsaBytes,
		emulatorErrors,
		emulatorSkipped,
	};
}
