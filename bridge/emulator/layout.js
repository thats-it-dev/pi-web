// Where the screen goes and how big: side by side with the button columns when they fit at 1×,
// else the screen on top with the buttons in a row below it. Decided from the frame's real size:
// a fixed breakpoint overflowed phones (375–440 px) that are too narrow for emery or gabbro beside the buttons.
export function layoutFor({ frameW, frameH, viewW, viewH, btn = 72, btnH = 64, gap = 12, pad = 16 }) {
	const columns = 2 * (btn + gap);
	const narrow = 2 * pad + columns + frameW > viewW;
	// Narrow: the screen may use the full width, and gives up a button row's height.
	const availW = viewW - 2 * pad - (narrow ? 0 : columns);
	const availH = viewH - 2 * pad - (narrow ? btnH + gap : 0);
	let scale = 1;
	for (const s of [2, 3]) if (frameW * s <= availW && frameH * s <= availH) scale = s;
	return { narrow, scale };
}
