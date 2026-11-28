// Turns pointer/key down and up into the helper's click / push / release calls.
// A touch shorter than tapMs is one fixed short click, however long the finger stayed;
// only a longer touch holds the button down (the emulator drops presses it can't resolve).
export function createGestures({ post, setTimer = setTimeout, clearTimer = clearTimeout, tapMs = 200 }) {
	// One chain so the helper sees every call in the order it happened; a failed
	// post must not stop the ones behind it.
	let chain = Promise.resolve();
	const send = (action, name) => {
		chain = chain.then(() => post(action, name)).catch(() => {});
	};
	const pending = new Map(); // name -> timer id, finger down for less than tapMs so far
	const held = new Set(); // names pushed and not yet released

	return {
		down(name) {
			if (pending.has(name) || held.has(name)) return;
			pending.set(name, setTimer(() => {
				pending.delete(name);
				held.add(name);
				send("push", name);
			}, tapMs));
		},
		up(name) {
			if (pending.has(name)) {
				clearTimer(pending.get(name));
				pending.delete(name);
				send("click", name);
			} else if (held.delete(name)) {
				send("release", name);
			}
		},
		cancelAll() {
			for (const id of pending.values()) clearTimer(id);
			pending.clear();
			for (const name of held) send("release", name);
			held.clear();
		},
	};
}
