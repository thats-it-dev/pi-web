import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutFor } from "../emulator/layout.js";

// Side by side at 1× needs 2·16 + 2·72 + 2·12 + the frame's width: 400 px for emery, 460 px for gabbro.
const emery = { frameW: 200, frameH: 228 };
const gabbro = { frameW: 260, frameH: 260 };

test("emery: narrow below 400 px, side by side from 400 px; scale fits width and height", () => {
	const cases: Array<[number, number, boolean, number]> = [
		[320, 568, true, 1],
		[375, 667, true, 1],
		[399, 800, true, 1],
		[400, 800, false, 1],
		[440, 956, false, 1],
		[900, 700, false, 2], // 3× is 684 px tall: more than the 668 px there is
		[1400, 1000, false, 3],
	];
	for (const [viewW, viewH, narrow, scale] of cases) {
		assert.deepEqual(layoutFor({ ...emery, viewW, viewH }), { narrow, scale }, `${viewW}×${viewH}`);
	}
});

test("gabbro: narrow below 460 px, side by side from 460 px", () => {
	const cases: Array<[number, number, boolean, number]> = [
		[375, 667, true, 1],
		[459, 800, true, 1],
		[460, 800, false, 1],
		[900, 700, false, 2],
	];
	for (const [viewW, viewH, narrow, scale] of cases) {
		assert.deepEqual(layoutFor({ ...gabbro, viewW, viewH }), { narrow, scale }, `${viewW}×${viewH}`);
	}
});

test("narrow layout gives the screen the full width; scale never drops below 1", () => {
	// 144 px wide needs 344 px side by side; narrow at 340 px leaves 308 px, room for 2×.
	assert.deepEqual(layoutFor({ frameW: 144, frameH: 168, viewW: 340, viewH: 800 }), { narrow: true, scale: 2 });
	assert.deepEqual(layoutFor({ ...emery, viewW: 100, viewH: 100 }), { narrow: true, scale: 1 });
	assert.deepEqual(layoutFor({ ...emery, viewW: 900, viewH: 200 }), { narrow: false, scale: 1 });
});

test("the sizes can be given", () => {
	// 2·10 + 2·40 + 2·5 + 200 = 310 px side by side.
	assert.deepEqual(layoutFor({ ...emery, viewW: 310, viewH: 800, btn: 40, gap: 5, pad: 10 }), { narrow: false, scale: 1 });
	assert.deepEqual(layoutFor({ ...emery, viewW: 309, viewH: 800, btn: 40, gap: 5, pad: 10 }), { narrow: true, scale: 1 });
});
