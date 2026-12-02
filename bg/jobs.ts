// Background job manager for bg_bash: detached bash processes logging to a file.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";

export const MAX_LOG_READ_BYTES = 256 * 1024;
export const DEFAULT_KILL_GRACE_MS = 2000;

export type JobState = "running" | "exited" | "cancelled";

export interface Job {
	id: string;
	command: string;
	cwd: string;
	logPath: string;
	startedAt: number;
	state: JobState;
	exitCode: number | null;
	signal: string | null; // set when a signal killed the job
	endedAt: number | null;
}

export const DONE_TYPE = "bg-bash-done";
export const STATUS_KEY = "bg-jobs";

export class Jobs {
	private jobs = new Map<string, Job>();
	private pids = new Map<string, number>();
	private killTimers = new Map<string, NodeJS.Timeout>();
	private cancelled = new Set<string>();
	private seq = 0;
	private logDir: string;
	private onExit: (job: Job) => void;
	private now: () => number;
	private killGraceMs: number;

	constructor(opts: { logDir: string; onExit: (job: Job) => void; now?: () => number; killGraceMs?: number }) {
		// Ids restart at bg-1 per manager; a fresh subdirectory keeps a new bg-1 off an old bg-1.log.
		this.logDir = join(opts.logDir, randomBytes(4).toString("hex"));
		this.onExit = opts.onExit;
		this.now = opts.now ?? Date.now;
		this.killGraceMs = opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
	}

	start(command: string, cwd: string): Job {
		mkdirSync(this.logDir, { recursive: true });
		const id = `bg-${++this.seq}`;
		const logPath = join(this.logDir, `${id}.log`);
		const job: Job = { id, command, cwd, logPath, startedAt: this.now(), state: "running", exitCode: null, signal: null, endedAt: null };
		this.jobs.set(id, job);
		const fd = openSync(logPath, "w");
		let child;
		try {
			child = spawn("bash", ["-lc", command], { cwd, detached: true, stdio: ["ignore", fd, fd] });
		} finally {
			closeSync(fd);
		}
		child.unref();
		if (child.pid !== undefined) this.pids.set(id, child.pid);
		let finished = false;
		const finish = (code: number | null, signal: string | null = null) => {
			if (finished) return;
			finished = true;
			this.pids.delete(id);
			const t = this.killTimers.get(id);
			if (t) {
				clearTimeout(t);
				this.killTimers.delete(id);
			}
			job.state = this.cancelled.has(id) ? "cancelled" : "exited";
			job.exitCode = code;
			job.signal = signal;
			job.endedAt = this.now();
			this.onExit(job);
		};
		child.on("error", () => finish(127));
		child.on("exit", (code, signal) => finish(code, signal));
		return job;
	}

	get(id: string): Job | undefined {
		return this.jobs.get(id);
	}

	list(): Job[] {
		return [...this.jobs.values()];
	}

	running(): number {
		return this.list().filter((j) => j.state === "running").length;
	}

	readTail(id: string, maxBytes = MAX_LOG_READ_BYTES): string {
		const job = this.jobs.get(id);
		if (!job) return "";
		return readLogTail(job.logPath, maxBytes);
	}

	tail(id: string, lines: number): string {
		return tailOf(this.readTail(id), lines);
	}

	cancel(id: string): boolean {
		const job = this.jobs.get(id);
		const pid = this.pids.get(id);
		if (!job || job.state !== "running" || pid === undefined) return false;
		this.cancelled.add(id);
		this.kill(pid, "SIGTERM");
		if (!this.killTimers.has(id)) {
			const timer = setTimeout(() => {
				this.killTimers.delete(id);
				if (this.pids.get(id) === pid) this.kill(pid, "SIGKILL");
			}, this.killGraceMs);
			timer.unref();
			this.killTimers.set(id, timer);
		}
		return true;
	}

	killAll(): void {
		for (const id of [...this.pids.keys()]) this.cancel(id);
	}

	cleanup(): void {
		for (const t of this.killTimers.values()) clearTimeout(t);
		this.killTimers.clear();
		try {
			rmSync(this.logDir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}

	private kill(pid: number, signal: NodeJS.Signals): void {
		try {
			process.kill(-pid, signal);
		} catch {
			// already gone
		}
	}
}

export function readLogTail(path: string, maxBytes = MAX_LOG_READ_BYTES): string {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const size = fstatSync(fd).size;
		if (size === 0) return "";
		const start = Math.max(0, size - maxBytes);
		const len = size - start;
		const buf = Buffer.allocUnsafe(len);
		const bytesRead = readSync(fd, buf, 0, len, start);
		let text = buf.subarray(0, bytesRead).toString("utf8");
		if (start > 0) {
			const nl = text.indexOf("\n");
			if (nl >= 0) text = text.slice(nl + 1);
		}
		return text;
	} catch {
		return "";
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// ignore
			}
		}
	}
}

export function tailOf(log: string, lines: number): string {
	const all = log.replace(/\n+$/, "").split("\n");
	return all.slice(-lines).join("\n");
}

function shorten(s: string, max: number): string {
	const one = s.replace(/\s+/g, " ").trim();
	return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export function doneText(job: Job, log: string, tailLines = 60): string {
	const secs = Math.max(0, Math.round(((job.endedAt ?? job.startedAt) - job.startedAt) / 1000));
	const verb = job.state === "cancelled" ? "was cancelled" : job.exitCode === null && job.signal ? `was killed (${job.signal})` : `exited ${job.exitCode}`;
	const head = `bg_bash job ${job.id} ${verb} after ${Math.floor(secs / 60)}m ${secs % 60}s: ${shorten(job.command, 120)}`;
	const tail = tailOf(log, tailLines);
	const tailSet = new Set(tail.split("\n"));
	const result = log.split("\n").filter((l) => l.startsWith("RESULT ")).pop();
	const parts = [head];
	if (result && !tailSet.has(result)) parts.push(result);
	if (tail) parts.push(tail);
	if (job.exitCode === 0 && CI_WAIT.test(job.command)) parts.push(CI_GREEN);
	return parts.join("\n");
}

// A green CI wait is where the orchestrator once decided to merge the PR itself (keeb #28, 2026-11-16). The line
// lands in the message that starts the next turn, so it is read even when the skill never was.
const CI_WAIT = /thatsit-app\.ts\s+(?:pr-wait|gateway-pr-wait)\b/;
export const CI_GREEN = "CI is green: reply with the pr and preview links from RESULT and end your turn. Michael merges the PR; never merge or close it yourself, and don't suggest a merge command.";
