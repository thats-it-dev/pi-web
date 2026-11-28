import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { STATE_FILE, liveEmulators, mentionsPebble, pickEmulator } from "../emulator-state.ts";

function withState(content: string | null, fn: (path: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "emu-state-"));
	const path = join(dir, "state.json");
	try {
		if (content !== null) writeFileSync(path, content);
		fn(path);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const entry = (pid: number, version: string) => ({
	qemu: { pid, port: 1, serial: 2, gdb: 3, monitor: 33987, vnc: false },
	pypkjs: { pid: pid + 1, port: 37867 },
	version,
});

test("the state file is /tmp/pb-emulator.json", () => {
	assert.equal(STATE_FILE, "/tmp/pb-emulator.json");
});

test("liveEmulators: live, dead pid, two platforms, two SDK versions of one platform", () => {
	const state = {
		emery: { "4.9.0": entry(100, "4.9.0"), "4.33.1": entry(200, "4.33.1") },
		gabbro: { "4.33.1": entry(300, "4.33.1") },
		basalt: { "4.33.1": entry(400, "4.33.1") },
	};
	withState(JSON.stringify(state), (path) => {
		const alive = new Set([200, 300]);
		const live = liveEmulators({ path, isAlive: (p) => alive.has(p), startedAt: (p) => p * 10 });
		assert.deepEqual(live, [
			{ platform: "emery", pid: 200, startedAt: 2000 },
			{ platform: "gabbro", pid: 300, startedAt: 3000 },
		]);
	});
});

test("liveEmulators: missing file, empty file, truncated JSON, wrong shape → []", () => {
	const deps = { isAlive: () => true, startedAt: () => 1 };
	withState(null, (path) => assert.deepEqual(liveEmulators({ path, ...deps }), []));
	for (const body of ["", '{"emery": {"4.33.1": {"qemu": {"pi', "null", "[]", "7", '{"emery": 5}', '{"emery": {"v": null}}', '{"emery": {"v": {"qemu": {"pid": "x"}}}}']) {
		withState(body, (path) => assert.deepEqual(liveEmulators({ path, ...deps }), [], body));
	}
});

test("mentionsPebble", () => {
	for (const c of ["pebble install --emulator emery", "cd watch && pebble build && pebble install", "bash pebble-ui/tools/tour.sh . emery shots steps.txt", "timeout 60 pebble install --logs", "PEBBLE_EMULATOR=gabbro ~/.local/bin/pebble install"]) assert.equal(mentionsPebble(c), true, c);
	for (const c of ["npm test", "git log --grep pebbles", "ls", "cat docs/pebbledash.md"]) assert.equal(mentionsPebble(c), false, c);
});

test("pickEmulator: named platform wins over a newer other one; unnamed takes the newest; named-but-dead falls back to the newest live; none → null", () => {
	const live = [
		{ platform: "emery", pid: 1, startedAt: 100 },
		{ platform: "gabbro", pid: 2, startedAt: 200 },
	];
	assert.equal(pickEmulator("pebble install --emulator emery", live)?.platform, "emery");
	assert.equal(pickEmulator("PEBBLE_EMULATOR=emery pebble install", live)?.platform, "emery");
	assert.equal(pickEmulator("bash tour.sh . emery shots steps.txt", live)?.platform, "emery");
	assert.equal(pickEmulator("pebble install", live)?.platform, "gabbro");
	assert.equal(pickEmulator("pebble install --emulator basalt", live)?.platform, "gabbro");
	assert.equal(pickEmulator("pebble install", []), null);
});
