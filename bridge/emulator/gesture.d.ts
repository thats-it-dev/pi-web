export interface Gestures {
	down(name: string): void;
	up(name: string): void;
	cancelAll(): void;
}
export function createGestures(options: {
	post: (action: string, name: string) => Promise<unknown>;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (id: any) => void;
	tapMs?: number;
}): Gestures;
