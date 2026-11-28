import assert from "node:assert/strict";
import { test } from "node:test";
import { createGestures } from "../emulator/gesture.js";

// A manual clock stands in for setTimeout so the 200 ms threshold is exact.
function setup(post?: (action: string, name: string) => Promise<void>) {
	let now = 0;
	let nextId = 1;
	const timers = new Map<number, { at: number; fn: () => void }>();
	const calls: [string, string][] = [];
	const g = createGestures({
		post: (action: string, name: string) => {
			calls.push([action, name]);
			return post ? post(action, name) : Promise.resolve();
		},
		setTimer: (fn: () => void, ms: number) => {
			const id = nextId++;
			timers.set(id, { at: now + ms, fn });
			return id;
		},
		clearTimer: (id: number) => void timers.delete(id),
	});
	const advance = async (ms: number) => {
		const end = now + ms;
		for (;;) {
			const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
			if (!due) break;
			now = due[1].at;
			timers.delete(due[0]);
			due[1].fn();
		}
		now = end;
		await settle();
	};
	const settle = () => new Promise((r) => setTimeout(r, 5));
	return { g, calls, advance, settle, timers };
}

test("a touch released before 200 ms is one click", async () => {
	const { g, calls, advance } = setup();
	g.down("up");
	await advance(120);
	g.up("up");
	await advance(500);
	assert.deepEqual(calls, [["click", "up"]]);
});

test("a touch still down at 200 ms is push, then release", async () => {
	const { g, calls, advance } = setup();
	g.down("up");
	await advance(200);
	assert.deepEqual(calls, [["push", "up"]]);
	await advance(300);
	g.up("up");
	await advance(10);
	assert.deepEqual(calls, [["push", "up"], ["release", "up"]]);
});

test("fast taps queue in order and none is dropped", async () => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const { g, calls, advance } = setup(() => gate);
	for (const name of ["up", "down", "select", "back", "up"]) {
		g.down(name);
		await advance(30);
		g.up(name);
	}
	await advance(10);
	assert.equal(calls.length, 1); // the first post has not settled, the rest wait their turn
	release();
	await advance(50);
	assert.deepEqual(calls, [["click", "up"], ["click", "down"], ["click", "select"], ["click", "back"], ["click", "up"]]);
});

test("down twice without up is one gesture", async () => {
	const { g, calls, advance } = setup();
	g.down("select");
	g.down("select");
	await advance(50);
	g.up("select");
	await advance(500);
	assert.deepEqual(calls, [["click", "select"]]);
});

test("cancelAll releases a held button and drops a pending tap timer", async () => {
	const { g, calls, advance, timers } = setup();
	g.down("up");
	await advance(250);
	g.down("down");
	g.cancelAll();
	assert.equal(timers.size, 0);
	await advance(500);
	assert.deepEqual(calls, [["push", "up"], ["release", "up"]]);
});

test("a post that rejects does not block the next gesture", async () => {
	let first = true;
	const { g, calls, advance } = setup(() => {
		if (first) {
			first = false;
			return Promise.reject(new Error("offline"));
		}
		return Promise.resolve();
	});
	g.down("up");
	await advance(50);
	g.up("up");
	g.down("down");
	await advance(50);
	g.up("down");
	await advance(50);
	assert.deepEqual(calls, [["click", "up"], ["click", "down"]]);
});
