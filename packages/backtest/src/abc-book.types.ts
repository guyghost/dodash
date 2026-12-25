import type { Candle } from "@dodash/domain";
import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import type { ABC_PROTOCOL } from "@dodash/models";
import type { PaperAbcProductState } from "./replay.js";

type Arm = keyof typeof ABC_PROTOCOL.arms;
type Grid<T> = Readonly<Record<string, readonly T[]>>;
export type PaperAbcBook = Readonly<{
	version: 1;
	arm: Arm;
	configHash: string;
	revision: number;
	closeAt: number;
	candles: Grid<Candle>;
	pockets: Readonly<Record<string, PaperAbcProductState>>;
	equity: Readonly<Record<string, number>>;
	exposure: Readonly<Record<string, number>>;
}>;
export type PaperAbcStep = Readonly<{
	previous: PaperAbcBook | null;
	arm: Arm;
	closedBatch: Grid<Candle>;
	indicators: Grid<IndicatorSnapshot | null>;
}>;
