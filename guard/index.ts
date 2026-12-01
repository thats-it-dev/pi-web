// pi-web guard: a pi extension that blocks the slow or unsafe habits a local model falls into while
// working on thatsit.app apps, and restarts a coding run that stops without a reply. Rules: rules.ts.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kitPatterns, kitPatternIds, kitDepartures, kitPatternNote, kitLoaded, exhaustedRun, noopCall, NOOP_LIMIT, NOOP_WINDOW, rewriteNote, absPath, branchRequests, discardOrder, inheritedChanges, inheritedNote, workedIn, blockedRounds, REVIEW_ROUNDS, REVIEW_ROUNDS_OPEN, opensPr, previewNote, previewOpened, appBrief, skillRead, styleRulesOf, reasonKey, appDir, appsNeedingPr, asyncRunId, busyWorker, checkToolCall, codeOf, designDoc, pairSettings, pinResidentModel, reviewRun, indirectReviewer, lastBlockedReview, lastReview, lastScreen, noteWithdrawn, promptDigest, REASONS, REVIEW_BUDGET, reviewApp, reviewFree, reviewGap, reviewHeader, requestFiles, reviewBlocked, reviewBlockedMark, reviewMark, reviewPendingMark, REVIEW_NO_VERDICT, REVIEW_UNSCOPED, reviewVerdict, type ReviewScope, screenCompareContent, screenMark, screenResult, screenshotDir, screenshotUpload, uiFile, userPictures, UNKNOWN_RUN, verifiedSinceEdit, NUDGE, NUDGE_TYPE, MERGE_NUDGE, MERGE_NUDGE_TYPE, shouldNudgeMerge, openTodos, partialAnswers, PR_NUDGE_TYPE, prNudge, shouldNudge, shouldNudgePr, shouldNudgeTodos, TODO_NUDGE_TYPE, todoNudge, workspacePath, reposNeedingPr, repoPrNudge } from "./rules.ts";

type Ctx = { cwd: string; sessionManager?: { getBranch(): Iterable<unknown> } };
type Block = { block: true; reason: string; terminate?: true };
type PiApi = { on(event: string, handler: (event: any, ctx: Ctx) => unknown): unknown };

/** pi's settings.json under `home`, or undefined when it is missing or unreadable. */
function readSettings(home: string): unknown {
	try {
		return JSON.parse(readFileSync(join(home, ".pi", "agent", "settings.json"), "utf8"));
	} catch {
		return undefined;
	}
}

function hasScript(dir: string, name: string): boolean {
	try {
		return name in (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts ?? {});
	} catch {
		return false;
	}
}

// Uncommitted changes to tracked files. Untracked files are not at risk from checkout or restore.
function dirty(dir: string): boolean {
	try {
		return execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: dir, encoding: "utf8", timeout: 5000 }).trim() !== "";
	} catch {
		return false;
	}
}

// The tracked files with uncommitted changes (index or working tree), as paths from the repo root.
function dirtyFiles(dir: string): string[] {
	try {
		const out = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: dir, encoding: "utf8", timeout: 5000 });
		return out
			.split("\n")
			.filter(Boolean)
			.map((l) => l.slice(3).split(" -> ").pop() ?? "")
			.filter(Boolean);
	} catch {
		return [];
	}
}

// Work an app still has to publish: uncommitted changes (untracked files included, .gitignore applies), commits not
// on the remote, or a branch that was never pushed.
export function needsPr(dir: string): boolean {
	let out: string;
	try {
		out = execFileSync("git", ["status", "--porcelain=v2", "--branch"], { cwd: dir, encoding: "utf8", timeout: 5000 });
	} catch {
		return false;
	}
	const lines = out.split("\n").filter(Boolean);
	if (lines.some((l) => !l.startsWith("#"))) return true;
	const head = lines.find((l) => l.startsWith("# branch.head "))?.slice(14);
	const ahead = Number(/^# branch\.ab \+(\d+)/m.exec(out)?.[1] ?? 0);
	if (ahead > 0) return true;
	return head !== mainBranch(dir) && !lines.some((l) => l.startsWith("# branch.upstream "));
}

export type PrState = (dir: string, branch: string) => "MERGED" | undefined;

// Whether GitHub has a merged PR for the branch. Any failure (offline, no gh, no remote) reads as not merged.
function ghPrState(dir: string, branch: string): "MERGED" | undefined {
	try {
		const n = execFileSync("gh", ["pr", "list", "--head", branch, "--state", "merged", "--json", "number", "--jq", "length"], { cwd: dir, encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }).trim();
		return n !== "" && n !== "0" ? "MERGED" : undefined;
	} catch {
		return undefined;
	}
}

/** The branch the checkout was left on after Michael merged its PR, when the tree is clean; else undefined.
 *  Why: on 2026-11-16 keeb's checkout still sat on the merged accuracy-tracker branch, the worker's commit landed on it,
 *  and moving it to a fresh branch cost a conflicted cherry-pick that dropped two spec items. */
export function mergedBranch(dir: string, prState: PrState = ghPrState): string | undefined {
	try {
		const branch = execFileSync("git", ["branch", "--show-current"], { cwd: dir, encoding: "utf8", timeout: 5000 }).trim();
		if (!branch || branch === mainBranch(dir)) return undefined;
		if (execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8", timeout: 5000 }).trim() !== "") return undefined;
		return prState(dir, branch) === "MERGED" ? branch : undefined;
	} catch {
		return undefined;
	}
}

/** Switch a clean checkout to its trunk (main or master) and fast-forward it; the short head afterwards, or undefined
 *  when the switch failed (a worktree whose trunk is checked out elsewhere, for one). */
export function switchToMain(dir: string): string | undefined {
	try {
		git(dir, ["switch", mainBranch(dir)]);
	} catch {
		return undefined;
	}
	try {
		git(dir, ["pull", "--ff-only"]);
	} catch {
		// Offline or diverged: main as it is locally still beats the merged branch.
	}
	try {
		return git(dir, ["rev-parse", "--short", "HEAD"]);
	} catch {
		return undefined;
	}
}

export const switchedNote = (dir: string, branch: string, head: string, trunk = "main") => `[pi-guard] ${dir} was still on branch ${branch}, whose PR is merged; switched it to ${trunk} (${head}) before this call. New work starts on a new branch from ${trunk} (git switch -c <short-name>).`;

// The app, or other workspace repo, a tool call works in, for the merged-branch check: a shell command's path, an
// edit's path, a worker's brief.
function callScope(toolName: string, input: Record<string, unknown>, cwd: string, home: string): string | undefined {
	const scope = (text: string, at: string) => {
		const app = appDir(text, at, home);
		if (app) return app;
		const named = workspacePath(text, at, home);
		return named ? repoRoot(named, home) : undefined;
	};
	if (toolName === "edit" || toolName === "write") return typeof input.path === "string" ? scope(input.path, "") : undefined;
	if (toolName === "subagent") return scope(String(input.task ?? input.message ?? ""), "");
	const { shell } = codeOf(toolName, input);
	for (const command of shell) {
		const dir = scope(command, cwd);
		if (dir) return dir;
	}
	return undefined;
}

/** The repo's trunk: `main`, or `master` where that is the branch that exists (pi-web). */
export function mainBranch(dir: string): string {
	for (const name of ["main", "master"]) {
		try {
			execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { cwd: dir, stdio: "pipe", timeout: 5000 });
			return name;
		} catch {
			// not this one
		}
	}
	return "main";
}

/** The trunk as the remote has it (`origin/main`) when that ref exists, else the local trunk: the review base and the
 *  changed-files checks diff against it, so commits made on the local trunk still count as the branch's changes. */
export function trunkRef(dir: string): string {
	const main = mainBranch(dir);
	try {
		execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${main}`], { cwd: dir, stdio: "pipe", timeout: 5000 });
		return `origin/${main}`;
	} catch {
		return main;
	}
}

/** The checkout sits on the trunk (main or master). False on a branch, in detached HEAD, or outside a repo. */
export function onTrunk(dir: string): boolean {
	try {
		return execFileSync("git", ["symbolic-ref", "--short", "-q", "HEAD"], { cwd: dir, encoding: "utf8", stdio: "pipe", timeout: 5000 }).trim() === mainBranch(dir);
	} catch {
		return false;
	}
}

/** The git root of a path under ~/workspace outside apps, for the review gate on other repos: the toplevel of the
 *  nearest directory that exists (a worktree is its own root). Undefined outside ~/workspace, under apps, or outside any repo. */
export function repoRoot(path: string, home: string): string | undefined {
	const ws = `${join(home, "workspace")}/`;
	if (!path.startsWith(ws) || path.startsWith(`${ws}apps/`)) return undefined;
	let dir = path;
	while (dir.startsWith(ws) && !existsSync(dir)) dir = dirname(dir);
	if (!dir.startsWith(ws)) return undefined;
	try {
		const cwd = statSync(dir).isDirectory() ? dir : dirname(dir);
		const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
		return root.startsWith(ws) && !root.startsWith(`${ws}apps/`) ? root : undefined;
	} catch {
		return undefined;
	}
}

// Files the branch changes against main, committed, staged, unstaged or untracked. When git can't say, assume code changed.
export function codeChanged(dir: string): boolean {
	try {
		const run = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", timeout: 5000 });
		const files = [...run(["diff", "--name-only", `${trunkRef(dir)}...HEAD`]).split("\n"), ...run(["diff", "--name-only", "HEAD"]).split("\n"), ...run(["ls-files", "--others", "--exclude-standard"]).split("\n")].filter(Boolean);
		return files.length === 0 || files.some((f) => !reviewFree(f));
	} catch {
		return true;
	}
}

// A design doc or plan the branch adds or changes against main, committed or not. When git can't say, assume none.
export function docsChanged(dir: string): boolean {
	try {
		const run = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", timeout: 5000 }).split("\n").filter(Boolean);
		return [...run(["diff", "--name-only", `${trunkRef(dir)}...HEAD`]), ...run(["diff", "--name-only", "HEAD"]), ...run(["ls-files", "--others", "--exclude-standard"])].some(designDoc);
	} catch {
		return false;
	}
}

// UI files the branch changes against main, committed, staged, unstaged or untracked. When git can't say, assume it does.
export function uiChanged(dir: string): boolean {
	try {
		const run = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", timeout: 5000 }).split("\n").filter(Boolean);
		return [...run(["diff", "--name-only", `${trunkRef(dir)}...HEAD`]), ...run(["diff", "--name-only", "HEAD"]), ...run(["ls-files", "--others", "--exclude-standard"])].some(uiFile);
	} catch {
		return true;
	}
}

/** The Style rules of the installed thatsit-app skill; undefined when the skill or the section is missing. */
export function styleRules(home: string): string | undefined {
	try {
		return styleRulesOf(readFileSync(join(home, ".pi", "agent", "skills", "thatsit-app", "SKILL.md"), "utf8"));
	} catch {
		return undefined;
	}
}

/** An AGENTS.md longer than this is cut: the rules come first in every template, the context is not free. */
export const MAX_AGENTS_CHARS = 12000;

/** The app's AGENTS.md as written; undefined when it has none. */
export function agentsMd(dir: string): string | undefined {
	try {
		const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
		return text.length > MAX_AGENTS_CHARS ? `${text.slice(0, MAX_AGENTS_CHARS)}\n[cut here; read AGENTS.md for the rest]` : text;
	} catch {
		return undefined;
	}
}

// Lines in an existing file, undefined when it does not exist or can't be read.
function lines(path: string): number | undefined {
	try {
		return readFileSync(path, "utf8").split("\n").length;
	} catch {
		return undefined;
	}
}


// --- scoped reviews ---

const git = (dir: string, args: string[], env?: NodeJS.ProcessEnv) =>
	execFileSync("git", ["-c", "user.name=pi-guard", "-c", "user.email=pi-guard@localhost", ...args], {
		cwd: dir,
		encoding: "utf8",
		timeout: 15000,
		maxBuffer: 64 * 1024 * 1024,
		env: env ? { ...process.env, ...env } : process.env,
	}).trim();

// A commit holding the app's working tree as it is now, uncommitted and untracked (not ignored) files included.
// Built in a throwaway index, so the app's own index, branch and stash are untouched.
export function snapshot(dir: string): string {
	const index = join(tmpdir(), `pi-guard-index-${process.pid}-${Date.now()}`);
	try {
		const env = { GIT_INDEX_FILE: index };
		git(dir, ["read-tree", "HEAD"], env);
		git(dir, ["add", "-A"], env);
		const tree = git(dir, ["write-tree"], env);
		return git(dir, ["commit-tree", tree, "-p", "HEAD", "-m", "pi-guard review snapshot"]);
	} finally {
		rmSync(index, { force: true });
	}
}

const sameTree = (dir: string, a: string, b: string) => git(dir, ["rev-parse", `${a}^{tree}`]) === git(dir, ["rev-parse", `${b}^{tree}`]);
const exists = (dir: string, sha: string) => {
	try {
		git(dir, ["cat-file", "-e", `${sha}^{commit}`]);
		return true;
	} catch {
		return false;
	}
};

// Lockfiles and build output: long, generated, and never what a review is for.
const NOT_REVIEWED = [":(exclude)package-lock.json", ":(exclude,glob)**/*.lock", ":(exclude)dist", ":(exclude)node_modules", ":(exclude,glob)**/*.min.js", ":(exclude,glob)**/*.map"];

/** True when the app's working tree is exactly what the last scoped review covered. */
export function upToDate(dir: string, branch: Iterable<unknown>): boolean {
	const last = lastReview(branch, dir);
	if (!last) return false;
	try {
		return exists(dir, last) && sameTree(dir, last, snapshot(dir));
	} catch {
		return false;
	}
}

/** True when the last picture of the app shows its UI files as they are now: a snapshot was pictured, and no UI file
 *  differs between it and the working tree (briefs, docs and tests may). */
export function screenUpToDate(dir: string, branch: Iterable<unknown>): boolean {
	const last = lastScreen(branch, dir);
	if (!last) return false;
	try {
		return exists(dir, last) && !git(dir, ["diff", "--name-only", last, snapshot(dir)]).split("\n").some(uiFile);
	} catch {
		return false;
	}
}

/** Pictures larger than this stay on disk: the model would not get them anyway (pi-web's show_image has the same cap). */
export const MAX_PICTURE_BYTES = 2_000_000;

/** The content a finished `screenshot` command's result gets: the picture itself, so the model sees the screen in the
 *  same turn, and the mark that makes the gate pass. A missing or oversized file gets a note and no mark. */
export const MAX_SPEC_CHARS = 8000;

/** The app's spec as written, for the screen comparison; undefined while it is missing or still the starter. */
export function specText(dir: string): string | undefined {
	let text: string;
	try {
		text = readFileSync(join(dir, "docs", "spec.md"), "utf8");
	} catch {
		return undefined;
	}
	if (!text.trim() || text.includes("starter spec:")) return undefined;
	return text.length > MAX_SPEC_CHARS ? `${text.slice(0, MAX_SPEC_CHARS)}\n[cut here; read docs/spec.md for the rest]` : text;
}

/** The blocks appended to a screenshot command's result: the picture, the spec and Michael's pictures from the branch
 *  to compare it with, the comparison owed, and the mark. */
export function screenContent(file: string, dir: string, snap: string, branch: Iterable<unknown> = [], upload?: string, home = homedir()): ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] {
	let bytes: Buffer;
	try {
		bytes = readFileSync(file);
	} catch (err) {
		return [{ type: "text", text: `[pi-guard] the picture ${file} could not be read (${(err as Error).message.split("\n")[0]}); run the screenshot command again.` }];
	}
	if (bytes.length > MAX_PICTURE_BYTES) return [{ type: "text", text: `[pi-guard] the picture is ${(bytes.length / 1_000_000).toFixed(1)} MB, too large to show; picture one screen with --path.` }];
	// A picture over the limit is left out rather than failing the look; base64 is 4/3 of the bytes.
	const pictures = userPictures(branch).filter((p) => p.data.length <= (MAX_PICTURE_BYTES * 4) / 3);
	return [
		{ type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
		...screenCompareContent(specText(dir), pictures, requestFiles(branchRequests(branch), home), upload),
		{ type: "text", text: screenMark(dir, snap, upload) },
	];
}

/** Scopes a direct reviewer call on an app: checks verify ran, writes the diff since the last review (or since main)
 *  and rewrites the call's input so the reviewer reads only that, in the app, within the tool budget. */
/** Model ids llama-swap reports as loaded and ready; `[]` on any failure. A reviewer may name one of these. */
export type Resident = () => string[];

export function defaultResident(): string[] {
	try {
		const out = execFileSync("curl", ["-s", "--max-time", "2", "http://127.0.0.1:9000/running"], { encoding: "utf8" });
		const { running } = JSON.parse(out) as { running?: { model?: string; state?: string }[] };
		return (running ?? []).filter((r) => r.state === "ready" && r.model).map((r) => r.model as string);
	} catch {
		return [];
	}
}

/** The models llama-swap has loaded, bare ids; `[]` when the lookup fails. */
function loadedModels(resident: Resident): string[] {
	try {
		return resident();
	} catch {
		return [];
	}
}

export function scopeReview(input: Record<string, unknown>, branch: unknown[], cwd: string, home: string, resident: Resident = defaultResident, sessionModel?: string): Block | { dir: string; snap: string; async: boolean } | undefined {
	if (indirectReviewer(input)) {
		const json = JSON.stringify(input);
		const named = workspacePath(json, cwd, home);
		if (reviewApp(json, cwd, home) || (named && repoRoot(named, home))) return { block: true, reason: REASONS.reviewWorkflow };
	}
	// A `resume` of a reviewer run is a review of the tree as it is now, gated and briefed like a fresh call: keeb
	// 2026-11-22, the orchestrator resumed its reviewer after each fix pass, neither resume counted, and `pr` was blocked
	// three times for a review that had happened.
	const resumed = input.action === "resume" ? reviewRun(branch, input.id) : undefined;
	if (input.agent !== "reviewer" && !resumed) return undefined;
	const task = String((resumed ? input.message : input.task) ?? "");
	// The call's own cwd names the app as well as the task does: on keeb 2026-11-16 the orchestrator passed
	// cwd=<app> on every reviewer call and, from the 11th on, a diff path relative to it, and none was scoped.
	const callCwd = typeof input.cwd === "string" && input.cwd ? input.cwd.replace(/^~(?=\/)/, home) : cwd;
	// An app first; else any other git repo under ~/workspace the task or the call's cwd names (its root, so a worktree
	// is reviewed as itself). A resume reviews the repo the run it revives was scoped to.
	const app = resumed ? appDir("", resumed.dir, home) : reviewApp(task, callCwd, home);
	const named = app || resumed ? undefined : workspacePath(task, callCwd, home);
	const dir = resumed?.dir ?? app ?? (named ? repoRoot(named, home) : undefined);
	if (!dir) return undefined;
	// A docs-only change (a design doc, a plan) needs no verify and no screen: keeb 2026-11-17, flash ran the full
	// verify to get a plan review past this gate.
	const docsOnly = !codeChanged(dir);
	if (!docsOnly && hasScript(dir, "verify") && !verifiedSinceEdit(branch, dir, cwd, home)) return { block: true, reason: REASONS.reviewUnverified };
	// The orchestrator looks at a UI change before anyone reviews its code: a wrong picture goes back to the worker.
	// (The screenshot command is the app skill's, so only an app has a screen gate.)
	if (!docsOnly && app && uiChanged(dir) && !screenUpToDate(dir, branch)) return { block: true, reason: REASONS.screen };
	const snap = snapshot(dir);
	// A review that ended BLOCK is not re-run on the same tree: keeb 2026-11-17 18:27, the orchestrator asked the
	// reviewer to "re-verify" its P0 with its own counter-evidence, and the gate let the unchanged code through.
	const blockedAt = lastBlockedReview(branch, dir);
	if (blockedAt && exists(dir, blockedAt) && sameTree(dir, blockedAt, snap)) return { block: true, reason: REASONS.reviewBlockedSame };
	const prev = lastReview(branch, dir);
	let base: string;
	let baseFrom: ReviewScope["baseFrom"];
	if (prev && exists(dir, prev)) {
		base = prev;
		baseFrom = "review";
	} else {
		try {
			base = git(dir, ["merge-base", trunkRef(dir), snap]);
		} catch {
			base = git(dir, ["rev-parse", "HEAD"]);
		}
		baseFrom = "main";
	}
	if (sameTree(dir, base, snap)) return { block: true, reason: REASONS.reviewNothing };
	const diffPath = `/tmp/${basename(dir)}-review.diff`;
	writeFileSync(diffPath, git(dir, ["diff", base, snap, "--", ".", ...NOT_REVIEWED]) + "\n");
	const files = git(dir, ["diff", "--numstat", base, snap, "--", ".", ...NOT_REVIEWED])
		.split("\n")
		.filter(Boolean)
		.map((l) => {
			const [added, removed, path] = l.split("\t");
			return { path, added, removed };
		});
	// Michael's words go to the reviewer unsummarised: on keeb 2026-11-17 the parent's brief and the reviewer's task both
	// dropped "space and enter switch layers instead of typing", the worker enshrined that behavior in a test, and the
	// review passed it.
	const kind: ReviewScope["kind"] = files.some((f) => !reviewFree(f.path)) ? "code" : "docs";
	const request = branchRequests(branch);
	const header = reviewHeader({ dir, kind, base, baseFrom, diffPath, files, request, inputs: requestFiles(request, home), kit: app ? styleRules(home) : undefined, verify: hasScript(dir, "verify"), tests: hasScript(dir, "test") });
	// A resume keeps the run's own cwd, budget and model; only its message is scoped. The revived run is async, and
	// its result names the new run id (asyncRunId), which the pending mark records.
	if (resumed) {
		input.message = `${header}\n${task}`;
		return { dir, snap, async: true };
	}
	input.task = `${header}\n${task}`;
	// `async` is the caller's: an async review is marked pending on its launch result and counts once its run
	// completes (rules.ts, lastReview/upToDate), so the orchestrator can start the next task meanwhile.
	input.cwd = dir;
	input.toolBudget = { ...REVIEW_BUDGET };
	// The review runs on a model that is already loaded: it must never swap the serving group (flash-next, the agent
	// pair and inkling are exclusive in llama-swap), so when the configured reviewer model is not loaded it runs on the
	// session's (rules.ts, pinResidentModel).
	pinResidentModel(input, readSettings(home), loadedModels(resident), sessionModel);
	for (const k of ["context", "thinking", "tools", "skill", "usageBudget"]) delete input[k];
	return { dir, snap, async: !!input.async };
}

export default function piGuard(pi: PiApi, gitNeedsPr: (dir: string) => boolean = needsPr, env: Record<string, string | undefined> = process.env, resident: Resident = defaultResident, prState: PrState = ghPrState): void {
	const home = env.HOME ?? homedir();
	// A pi-subagents child runs this extension too. The blocking rules hold there; the nudges (stall, to-dos,
	// PR) are the parent session's business — a worker told to open a PR would fight its brief.
	const child = !!env.PI_SUBAGENT_CHILD;
	// A pi-web chat session: the blocks hold and a merge command still gets sent back, but the ritual nudges
	// (stall, to-dos, PR, preview note) are code-session workflow and stay out of a conversation.
	const chat = env.PI_WEB_SESSION_TYPE === "chat";
	// With the agent pair in pi's settings, the parent session orchestrates and never edits app code (rules.ts).
	const orchestrator = !child && pairSettings(readSettings(home));
	// Every block, one line in ~/.pi/agent/tmp/pi-guard-blocks.jsonl: the reason key, the tool, the repo, the call hash
	// and whether this is a child, so a session's false positives can be tallied without reading its JSONL by hand (the
	// measurement protocol of the 2026-11-24 harness review). A log that cannot be written changes nothing about the block.
	const blockLog = join(home, ".pi", "agent", "tmp", "pi-guard-blocks.jsonl");
	const logBlock = (reason: string, toolName: string, input: Record<string, unknown> | undefined): Block => {
		try {
			mkdirSync(join(home, ".pi", "agent", "tmp"), { recursive: true });
			const command = typeof input?.command === "string" ? input.command : typeof input?.path === "string" ? input.path : typeof input?.agent === "string" ? `agent:${input.agent}` : "";
			appendFileSync(blockLog, `${JSON.stringify({ t: new Date().toISOString(), pid: process.pid, child, reason: reasonKey(reason), tool: toolName, call: createHash("sha256").update(command).digest("hex").slice(0, 10) })}\n`);
		} catch {
			// the block still stands
		}
		return { block: true, reason };
	};
	const rewrites = new Set<string>();
	// Scoped reviewer calls in flight: tool call id -> the app and the snapshot the review covers.
	const reviews = new Map<string, { dir: string; snap: string; async: boolean }>();
	// Screenshot commands in flight: tool call id -> the app and the snapshot the picture will show.
	const screens = new Map<string, { dir: string; snap: string; upload?: string }>();
	// Apps checked once for a checkout left on a merged branch; apps whose rules this session was handed (again after a
	// compaction, which summarises them away); and the notes owed to the call that triggered either, by tool call id.
	const freshened = new Set<string>();
	const briefed = new Set<string>();
	// Kit patterns already handed to each app this session (again after a compaction), and the design system page they
	// come from: kit/demo/index.html in this repo, read once; the live page is the same file deployed.
	const handed = new Map<string, Set<string>>();
	// A repo outside apps whose index.html loads the kit: checked once per repo per session.
	const kitRepos = new Map<string, boolean>();
	const kitRepo = (dir: string): boolean => {
		let is = kitRepos.get(dir);
		if (is === undefined) {
			try {
				is = kitLoaded(readFileSync(join(dir, "index.html"), "utf8"));
			} catch {
				is = false;
			}
			kitRepos.set(dir, is);
		}
		return is;
	};
	let kitCache: ReturnType<typeof kitPatterns> | undefined | null = null;
	const kit = () => {
		if (kitCache === null) {
			try {
				kitCache = kitPatterns(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "kit", "demo", "index.html"), "utf8"));
			} catch {
				kitCache = undefined;
			}
		}
		return kitCache;
	};
	// The preview note rides on one result per session: a nudge, not a gate.
	let previewNudged = false;
	const notes = new Map<string, string[]>();
	const addNote = (id: string, text: string) => notes.set(id, [...(notes.get(id) ?? []), text]);
	// Changed UI with no live preview opened: the note goes on this call's result, once per session, never in a child.
	const previewNudge = (id: string, dir: string, when: "review" | "pr", branch: () => unknown[], cwd: string) => {
		if (child || chat || previewNudged || previewOpened(branch(), dir, cwd, home) || !uiChanged(dir)) return;
		previewNudged = true;
		addNote(id, previewNote(dir, when));
	};
	const appsRoot = `${join(home, "workspace", "apps")}/`;
	// Reviewer launches the guard could not tie to an app: their result says so, since they never count.
	const unscoped = new Set<string>();

	// The last few tool calls, each a no-op or not: the third no-op in the window ends the turn (REASONS.stuck).
	let recent: boolean[] = [];
	// Scripts in flight that write files in an app or repo: tool call id -> the tree and its snapshot before the call.
	const scripts = new Map<string, { dir: string; snap: string }>();

	pi.on("tool_call", (event, ctx) => {
		const branch = () => [...(ctx.sessionManager?.getBranch() ?? [])];
		if (event.toolName === "edit" || event.toolName === "write") recent = [];
		else {
			recent = [...recent, noopCall(event.toolName, event.input ?? {})].slice(-NOOP_WINDOW);
			if (recent.at(-1) && recent.filter(Boolean).length >= NOOP_LIMIT) {
				recent = [];
				return { ...logBlock(REASONS.stuck, event.toolName, event.input), terminate: true };
			}
		}
		// The first call into an app this session: a clean checkout on a merged branch goes back to main before the
		// call runs, so neither the worker's edits nor the orchestrator's commit land on top of the merge.
		const scope = callScope(event.toolName, event.input ?? {}, ctx.cwd, home);
		const app = child ? undefined : scope;
		if (app && !freshened.has(app)) {
			freshened.add(app);
			const stale = mergedBranch(app, prState);
			const head = stale ? switchToMain(app) : undefined;
			if (stale && head) addNote(event.toolCallId, switchedNote(app, stale, head, mainBranch(app)));
			// Changes already in the tree were left by an earlier session: the note names them, and commits wait for Michael.
			// Unless this session already worked here: then they are its own, found again after a restart.
			const left = workedIn(branch(), app, home, event.toolCallId) ? [] : dirtyFiles(app);
			if (left.length) addNote(event.toolCallId, inheritedNote(app, left));
		}
		let wrote: string | undefined;
		const block = checkToolCall(event.toolName, event.input ?? {}, {
			cwd: ctx.cwd,
			home,
			hasScript,
			dirty,
			// The gate is about the tree, not about messages: the tree as a counted review left it may go, and so may a
			// branch whose reviews ended BLOCK REVIEW_ROUNDS times (the PR body carries the findings; Michael decides).
			reviewed: (dir) => {
				const b = branch();
				return upToDate(dir, b) || blockedRounds(b, dir) >= REVIEW_ROUNDS;
			},
			codeChanged,
			docsChanged,
			reviewGap: (dir) => reviewGap(branch(), dir),
			repoRoot: (path) => repoRoot(path, home),
			tool: event.toolName,
			lines,
			rewrites,
			rewrote: (dir) => void (wrote = dir),
			orchestrator,
			busy: (dir) => busyWorker(branch(), dir, ctx.cwd, home),
			screenSeen: (dir) => screenUpToDate(dir, branch()),
			uiChanged,
			inherited: (dir) => {
				const files = inheritedChanges(branch(), dir);
				if (!files.length) return [];
				const now = new Set(dirtyFiles(dir));
				return files.filter((f) => now.has(f));
			},
			discardOrdered: () => discardOrder(branch()),
			onTrunk,
		});
		// A script that writes files runs; its result says what it changed (rewriteNote), from a snapshot taken now.
		if (!block && wrote && event.toolCallId) {
			try {
				const dir = git(wrote, ["rev-parse", "--show-toplevel"]);
				scripts.set(event.toolCallId, { dir, snap: snapshot(dir) });
			} catch {
				// not a git tree, or no commit yet: the script runs without a note
			}
		}
		if (block) return logBlock(block.reason, event.toolName, event.input ?? undefined);
		// The first call that goes through into an app: its result carries the app's rules, which a session in home never
		// loaded and which the skill lists but the model does not read (keeb 2026-11-19: a settings dialog rebuilt by
		// hand, every kit rule unread). A worker in the app already has AGENTS.md and gets the style rules alone.
		const inApp = scope?.startsWith(appsRoot) ? scope : undefined;
		if (inApp && !briefed.has(inApp)) {
			briefed.add(inApp);
			const note = appBrief(inApp, appDir("", ctx.cwd, home) === inApp ? undefined : agentsMd(inApp), skillRead(branch(), home) ? undefined : styleRules(home));
			if (note) addNote(event.toolCallId, note);
		}
		// A UI edit in an app: its result carries the code of the kit patterns it touches, each once per app, and names
		// what the edit builds by hand. The rules say to fetch the design system page first; 3 of 18 sessions did.
		if (scope && (event.toolName === "edit" || event.toolName === "write") && typeof event.input?.path === "string") {
			const text = event.toolName === "write" ? String(event.input.content ?? "") : ((event.input.edits ?? []) as { newText?: unknown }[]).map((e) => String(e?.newText ?? "")).join("\n");
			// Any other repo under ~/workspace gets the handover once its page or this edit loads the kit from the CDN.
			const kitDir = inApp ?? (kitLoaded(text) || kitRepo(scope) ? scope : undefined);
			const abs = absPath(event.input.path, ctx.cwd, home);
			const rel = kitDir && abs.startsWith(`${kitDir}/`) ? abs.slice(kitDir.length + 1) : /\/(src\/.+|index\.html|public\/.+)$/.exec(abs)?.[1];
			const ui = rel && (inApp ? uiFile(rel) : /\.(?:ts|js|css|html)$/.test(rel) && !/^(?:node_modules|dist|test)\//.test(rel));
			if (kitDir && rel && ui) {
				const seen = handed.get(kitDir) ?? new Set<string>();
				const ids = kitPatternIds(rel, text).filter((id) => !seen.has(id));
				const patterns = kit()?.filter((p) => ids.includes(p.id)) ?? [];
				const departures = kitDepartures(text);
				if (patterns.length || departures.length) {
					addNote(event.toolCallId, kitPatternNote(patterns, departures));
					for (const p of patterns) seen.add(p.id);
					handed.set(kitDir, seen);
				}
			}
		}
		if (event.toolName === "bash") {
			const command = String(event.input?.command ?? "");
			const dir = screenshotDir(command, ctx.cwd, home);
			if (dir) {
				try {
					screens.set(event.toolCallId, { dir, snap: snapshot(dir), upload: screenshotUpload(command, home) });
				} catch {
					// No snapshot, no mark: the picture still comes back, the gate stays shut.
				}
			}
			// The backstop: a PR on changed UI with no live preview opened (the reviewer result did not carry the note).
			const prDir = opensPr(command) ? appDir(command, ctx.cwd, home) : undefined;
			if (prDir) previewNudge(event.toolCallId, prDir, "pr", branch, ctx.cwd);
			return undefined;
		}
		if (event.toolName !== "subagent" || !event.input) return undefined;
		// A run that spent its whole tool budget is not revived: the revive thrashes in the same context.
		if (event.input.action === "resume" && exhaustedRun(event.input.id)) return logBlock(REASONS.resumeExhausted, event.toolName, event.input);
		// A resume after a stop tells the worker the stopped run's follow-up is withdrawn (its session file still holds it).
		noteWithdrawn(event.input, branch());
		const model = (ctx as { model?: { provider?: string; id?: string } }).model;
		const sessionModel = model?.provider && model.id ? `${model.provider}/${model.id}` : undefined;
		let scoped: ReturnType<typeof scopeReview>;
		try {
			scoped = scopeReview(event.input, branch(), ctx.cwd, home, resident, sessionModel);
		} catch (err) {
			return { block: true, reason: `Blocked: pi-guard could not prepare the review diff (${(err as Error).message.split("\n")[0]}). Check the app's git state (git status in the app), then call the reviewer again.` };
		}
		if (scoped && "block" in scoped) return logBlock(scoped.reason, event.toolName, event.input);
		// The model the run will use — the one the guard just pinned (scopeReview and pinResidentModel both set
		// input.model), or the session's when none was pinned — rides back on the result, so the orchestrator stops
		// believing a dispatch ran on a model the pin had deleted (website 2026-11-24: 12 dispatches named flash-next or
		// 27b, every one ran on inkling, and the compaction summary kept the wrong belief). Appended by the guard, not
		// by the model, from what it set; the pin itself is unchanged.
		const ranOn = () => {
			const ran = typeof event.input!.model === "string" ? event.input!.model : sessionModel ?? "the session's model";
			const lvl = typeof event.input!.thinking === "string" ? `, thinking ${event.input!.thinking}` : "";
			addNote(event.toolCallId, `[pi-guard] ran on ${ran}${lvl}.`);
		};
		if (scoped) {
			reviews.set(event.toolCallId, scoped);
			// The review is done looking at the screen: the reviewer's result says the Preview panel exists, once.
			previewNudge(event.toolCallId, scoped.dir, "review", branch, ctx.cwd);
			ranOn();
		} else if (event.input.agent === "reviewer") unscoped.add(event.toolCallId);
		// Every other launch (a worker, a scout) runs on a loaded model too, for the same reason as the review.
		else if (typeof event.input.agent === "string") {
			pinResidentModel(event.input, readSettings(home), loadedModels(resident), sessionModel);
			ranOn();
		}
		return undefined;
	});

	// Mark a finished scoped review in its result, so the PR gate and the next review's base survive a restart.
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName === "ask_user_question") {
			const text = partialAnswers(event.input, event.details);
			return text ? { content: [{ type: "text", text }], details: event.details } : undefined;
		}
		// The notes for a call that found its app on a merged branch, or was the first into the app, ride on whatever
		// else this result gets.
		const script = scripts.get(event.toolCallId);
		if (script) {
			scripts.delete(event.toolCallId);
			try {
				addNote(event.toolCallId, rewriteNote(script.dir, git(script.dir, ["diff", "--stat", script.snap, snapshot(script.dir)])));
			} catch {
				// no note is better than a wrong one
			}
		}
		const extra: { type: "text"; text: string }[] = (notes.get(event.toolCallId) ?? []).map((text) => ({ type: "text", text }));
		notes.delete(event.toolCallId);
		const withExtra = (content: unknown[]) => ({ content: [...(event.content ?? []), ...content, ...extra], structuredContent: event.structuredContent });
		const plain = () => (extra.length ? withExtra([]) : undefined);
		const screen = screens.get(event.toolCallId);
		if (screen) {
			screens.delete(event.toolCallId);
			if (event.isError) return plain();
			const file = screenResult((event.content ?? []).map((c: { type?: string; text?: string }) => (c.type === "text" ? c.text ?? "" : "")).join("\n"));
			if (!file) return plain();
			// The branch, not the context: Michael's pictures stay on it after a compaction.
			const branch = [...(ctx?.sessionManager?.getBranch() ?? [])];
			return withExtra(screenContent(file, screen.dir, screen.snap, branch, screen.upload, home));
		}
		if (unscoped.delete(event.toolCallId)) return event.isError ? plain() : withExtra([{ type: "text", text: REVIEW_UNSCOPED }]);
		const scoped = reviews.get(event.toolCallId);
		if (!scoped) return plain();
		reviews.delete(event.toolCallId);
		if (event.isError) return plain();
		const text = (event.content ?? []).map((c: { type?: string; text?: string }) => (c.type === "text" ? c.text ?? "" : "")).join("\n");
		// An async launch result holds no review: it is marked pending by run id, and when the id can't be read the
		// mark names an unknown run, which never counts (fail closed), rather than passing for a finished review.
		const runId = asyncRunId(text) ?? (scoped.async && !reviewVerdict(text) ? UNKNOWN_RUN : undefined);
		// A sync result is the review itself: without a verdict it gets a note, never the mark, so the PR gate stays shut and
		// the next review starts from the same base. (An async run's reply is checked when its pending mark is resolved.)
		if (!runId && !reviewVerdict(text)) return withExtra([{ type: "text", text: REVIEW_NO_VERDICT }]);
		// A sync BLOCK gets the blocked mark: it refuses a second review of the same tree and never opens the gate on its
		// own; the BLOCK that fills the rounds says so, since the gate is open from here and another review is waste.
		const blocked = !runId && reviewBlocked(text);
		const mark = runId ? reviewPendingMark(scoped.dir, scoped.snap, runId) : blocked ? reviewBlockedMark(scoped.dir, scoped.snap) : reviewMark(scoped.dir, scoped.snap);
		const rounds = blocked && blockedRounds([...(ctx?.sessionManager?.getBranch() ?? [])], scoped.dir) + 1 >= REVIEW_ROUNDS ? [{ type: "text" as const, text: REVIEW_ROUNDS_OPEN }] : [];
		return withExtra([{ type: "text", text: mark }, ...rounds]);
	});

	// Return nothing: pi's default summarizer runs. The summary keeps a line about the app rules at best, so the next
	// call into each app hands them over again.
	pi.on("session_before_compact", () => {
		briefed.clear();
		handed.clear();
		return undefined;
	});

	// Every request, digested, in ~/.pi/agent/tmp/pi-guard-prompts.jsonl: with the server's cached-token count it says
	// whether a cold prefill came from a changed system prompt (its sections are listed by length) or an earlier message.
	const promptLog = join(home, ".pi", "agent", "tmp", "pi-guard-prompts.jsonl");
	let sections: Record<string, number> = {};
	let sysChars = 0;
	pi.on("before_agent_start", (event) => {
		recent = [];
		const s = (event.systemPromptOptions?.sections ?? {}) as Record<string, unknown>;
		sections = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === "string" ? v.length : v == null ? 0 : -1]));
		// pi renders its built-in sections into `systemPrompt` and leaves `sections` holding only what extensions added,
		// so that map is usually empty; the rendered length is the number the static-prefix budget actually watches.
		sysChars = typeof (event as { systemPrompt?: unknown }).systemPrompt === "string" ? (event as { systemPrompt: string }).systemPrompt.length : 0;
		return undefined;
	});
	pi.on("before_provider_request", (event) => {
		const d = promptDigest(event.payload);
		if (!d) return undefined;
		try {
			mkdirSync(join(home, ".pi", "agent", "tmp"), { recursive: true });
			appendFileSync(promptLog, `${JSON.stringify({ t: new Date().toISOString(), pid: process.pid, child, ...d, sysChars, sections })}\n`);
		} catch {
			// A log that cannot be written changes nothing about the request.
		}
		return undefined;
	});

	pi.on("agent_before_settle", (event, ctx) => {
		// context.canContinue describes the context before these entries: it is false whenever the run ended on an
		// assistant reply, which is exactly when a nudge is wanted. pi re-checks after appending the nudge.
		if (child || event.outcome !== "completed") return undefined;
		const messages = event.context.contextMessages ?? [];
		// A reply that hands Michael a merge command is wrong whatever else happened in the run, so it goes first.
		if (shouldNudgeMerge(messages)) return { entries: [{ type: "custom_message", customType: MERGE_NUDGE_TYPE, content: MERGE_NUDGE, display: true }], continue: true };
		if (chat) return undefined;
		if (shouldNudge(messages)) return { entries: [{ type: "custom_message", customType: NUDGE_TYPE, content: NUDGE, display: true }], continue: true };
		// The branch, not the context: after a compaction the last todo result is no longer in the context.
		const open = openTodos(ctx.sessionManager?.getBranch() ?? []);
		if (shouldNudgeTodos(messages, open)) return { entries: [{ type: "custom_message", customType: TODO_NUDGE_TYPE, content: todoNudge(open), display: true }], continue: true };
		const apps = appsNeedingPr(messages, home, gitNeedsPr);
		const repos = reposNeedingPr(messages, ctx.cwd, home, (p) => repoRoot(p, home), gitNeedsPr);
		if (!shouldNudgePr(messages, [...apps, ...repos])) return undefined;
		const content = [...(apps.length ? [prNudge(apps)] : []), ...(repos.length ? [repoPrNudge(repos)] : [])].join("\n\n");
		return { entries: [{ type: "custom_message", customType: PR_NUDGE_TYPE, content, display: true }], continue: true };
	});
}
