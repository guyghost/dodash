import type {
	AbcHoldoutArm,
	ContinuousSeries,
	ParityRow,
} from "@dodash/models";

/** Prospective overload: residual positions and pending orders are marked, never closed. */
export function stats(
	input: {
		warmup: number;
		initialCapital: number;
		intervalMs: number;
		candles: Record<string, ContinuousSeries["candles"]>;
		broker: { feeBps: number; slippageBps: number };
	},
	rows: readonly ParityRow[],
	products: readonly string[],
	prospective: true,
): AbcHoldoutArm["portfolio"] & { winRate: number | null; wins: number };
