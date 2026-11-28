export function layoutFor(options: {
	frameW: number;
	frameH: number;
	viewW: number;
	viewH: number;
	btn?: number;
	btnH?: number;
	gap?: number;
	pad?: number;
}): { narrow: boolean; scale: 1 | 2 | 3 };
