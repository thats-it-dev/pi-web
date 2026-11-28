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

/** Whether a bash command looks Pebble-related: `pebble` as a command word or path segment, or tour.sh. */
export function mentionsPebble(command: string): boolean {
	return /(?<![\w.-])pebble(?![\w.-])/.test(command) || /(?<![\w.-])tour\.sh(?![\w-])/.test(command);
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
