import { readFileSync, statSync } from "node:fs";

/** Where the pebble tool records the emulators it started. */
export const STATE_FILE = "/tmp/pb-emulator.json";

export interface LiveEmulator {
	platform: string;
	pid: number;
	startedAt: number;
}

export interface EmulatorStateDeps {
	path?: string;
	isAlive?: (pid: number) => boolean;
	startedAt?: (pid: number) => number;
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		// EPERM means the process exists but belongs to someone else.
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** ctime of /proc/<pid> (≈ process start), 0 when unreadable. */
function procStartedAt(pid: number): number {
	try {
		return statSync(`/proc/${pid}`).ctimeMs;
	} catch {
		return 0;
	}
}

/**
 * Live emulators from the pebble tool's state file: one per platform that has
 * any SDK version with a live qemu pid. Never throws; a missing or malformed
 * file means none are running.
 */
export function liveEmulators(deps: EmulatorStateDeps = {}): LiveEmulator[] {
	const { path = STATE_FILE, isAlive = pidAlive, startedAt = procStartedAt } = deps;
	let state: unknown;
	try {
		state = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return [];
	}
	if (!state || typeof state !== "object" || Array.isArray(state)) return [];
	const out: LiveEmulator[] = [];
	for (const [platform, versions] of Object.entries(state)) {
		if (!versions || typeof versions !== "object") continue;
		for (const entry of Object.values(versions as Record<string, unknown>)) {
			const pid = (entry as { qemu?: { pid?: unknown } } | null)?.qemu?.pid;
			if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) continue;
			let alive = false;
			try {
				alive = isAlive(pid);
			} catch {}
			if (!alive) continue;
			let started = 0;
			try {
				started = startedAt(pid);
			} catch {}
			out.push({ platform, pid, startedAt: started });
			break;
		}
	}
	return out;
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const baseName = (word: string) => word.slice(word.lastIndexOf("/") + 1);

/** The words a simple command runs, after its env assignments and a `timeout [opts] <n>` wrapper. */
function commandWords(segment: string): string[] {
	const words = segment.split(/\s+/).filter(Boolean);
	let i = 0;
	while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i])) i++;
	if (words[i] === "timeout") {
		i++;
		while (i < words.length && words[i].startsWith("-")) i += words[i] === "-s" || words[i] === "-k" || words[i] === "--signal" || words[i] === "--kill-after" ? 2 : 1;
		i++; // the duration
	}
	return words.slice(i);
}

/**
 * Whether a bash command runs an emulator install or a tour: `pebble install` (not `--phone`, which targets the real
 * watch) or a tour.sh script, in command position. Commands that merely mention the words (grep, git, echo, cat, a
 * path) do not count: with an emulator left running, they would take the Preview panel from a web preview.
 */
export function installsToEmulator(command: string): boolean {
	// Quoted text is an argument, never a command: `git commit -m "fix pebble install"`.
	const unquoted = command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
	return unquoted.split(/[;&|()\n]+/).some((segment) => {
		const [cmd, ...args] = commandWords(segment);
		if (!cmd) return false;
		if (baseName(cmd) === "pebble") return args[0] === "install" && !args.includes("--phone");
		if (baseName(cmd) === "tour.sh") return true;
		if (SHELLS.has(baseName(cmd))) return baseName(args.find((a) => !a.startsWith("-")) ?? "") === "tour.sh";
		return false;
	});
}

/**
 * Which live emulator a command is about: a platform it names (`--emulator p`,
 * `PEBBLE_EMULATOR=p`, or a bare word as in `tour.sh . emery …`) wins,
 * otherwise the most recently started one.
 */
export function pickEmulator(command: string, live: LiveEmulator[]): LiveEmulator | null {
	if (live.length === 0) return null;
	const words = new Set(command.split(/[\s=;&|]+/).filter(Boolean));
	const named = live.filter((e) => words.has(e.platform));
	const pool = named.length > 0 ? named : live;
	return pool.reduce((a, b) => (b.startedAt > a.startedAt ? b : a));
}
