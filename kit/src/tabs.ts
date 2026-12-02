// Pure keyboard navigation helper for tk-tabs. No DOM, so it unit-tests in node.

export function nextTabIndex(current: number, key: string, enabled: readonly boolean[]): number | undefined {
	const n = enabled.length;
	if (n === 0) return undefined;
	const findFrom = (start: number, step: 1 | -1): number | undefined => {
		for (let k = 0; k < n; k++) {
			const i = (start + k * step + n) % n;
			if (enabled[i]) return i;
		}
		return undefined;
	};
	switch (key) {
		case "ArrowRight":
			return findFrom((current + 1) % n, 1);
		case "ArrowLeft":
			return findFrom((current - 1 + n) % n, -1);
		case "Home":
			return findFrom(0, 1);
		case "End":
			return findFrom(n - 1, -1);
		default:
			return undefined;
	}
}
