import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { STATE_FILE, installsToEmulator, liveEmulators, pickEmulator } from "../emulator-state.ts";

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

test("installsToEmulator: true only when the command runs an emulator install or a tour", () => {
	for (const c of [
		"pebble install --emulator emery",
		"cd watch && pebble build && pebble install",
		"bash pebble-ui/tools/tour.sh . emery shots steps.txt",
		"timeout 60 pebble install --logs",
		"PEBBLE_EMULATOR=gabbro ~/.local/bin/pebble install",
		"timeout -s INT 600 pebble install --emulator emery --logs",
		"./tour.sh . emery shots steps.txt",
		"sh tools/tour.sh . gabbro",
		"pebble build; pebble install",
		"(cd watch && pebble install)",
	]) assert.equal(installsToEmulator(c), true, c);
	for (const c of [
		"pebble build",
		"pebble screenshot shot.png",
		"pebble emu-button click select",
		"pebble --version",
		"pebble install --phone 1.2.3.4",
		"git log --grep pebble",
		"rg pebble src",
		'echo "pebble"',
		"cat watch/pebble/x.js",
		"ls ~/pebble",
		"npm test",
		"cat docs/pebbledash.md",
		'git commit -m "fix pebble install docs"',
		'echo "run pebble install"',
		"cat tools/tour.sh",
		"rg tour.sh",
	]) assert.equal(installsToEmulator(c), false, c);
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
