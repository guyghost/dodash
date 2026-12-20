import {
	type ContinuousBatch,
	type ContinuousEffects,
	type ContinuousSnapshot,
	continuousStage,
	continuousStop,
	decodePaperAbcPilotMarket,
	runPaperAbcContinuousWake,
} from "@dodash/models";
import {
	type PaperAbcBook,
	type PaperAbcStep,
	stepPaperAbcBook,
} from "../../../packages/backtest/scripts/abc-book.js";
import { enduranceIndicators } from "./abc-endurance/indicators.js";
import type { AbcJournal } from "./abc-lab/journal.js";

/** Single local C2 tick. No market client, initialization or ARM capability. */
export async function runLocalPilotWake(
	journal: AbcJournal,
	now: number,
	responses: readonly unknown[],
	beforeCommit?: () => void,
	reference?: (
		batch: ContinuousBatch,
		previous: ContinuousSnapshot,
	) => PaperAbcStep["indicators"],
) {
	let gridResult: "INVALID_GRID" | "STORAGE_UNAVAILABLE" | undefined;
	const effects: ContinuousEffects = {
		now: () => now,
		read: (expected) => journal.read(expected),
		stop: (state, code) => journal.stop(state, code),
		async fetch(_close, { control: { cursor }, last }) {
			const market = decodePaperAbcPilotMarket({
				cursor,
				previous: last,
				responses,
				now,
			});
			if (market !== "INVALID_GRID") return market;
			// The coordinator has already resolved STOP, lag and due time before fetch.
			// C2 has no INVALID_GRID fetch token: persist its modelled halt and
			// decline the batch without ever staging an economic mutation.
			const stop = continuousStop(market);
			try {
				journal.stop(stop.state === "failed" ? "failed" : "halted", stop.code);
				gridResult = "INVALID_GRID";
			} catch {
				gridResult = "STORAGE_UNAVAILABLE";
			}
			return "SOURCE_UNAVAILABLE";
		},
		indicators(batch, previous) {
			if (!reference) return enduranceIndicators(batch, previous);
			const { cursor } = previous.control;
			const closedBatch = Object.fromEntries(
				batch.series.map(({ productId, candles }) => [
					productId,
					cursor ? candles.slice(1) : candles,
				]),
			);

			return { closedBatch, indicators: reference(batch, previous) };
		},
		async stage(arm, book, batch, inputs, index) {
			const { closedBatch, indicators } = inputs as Pick<
				PaperAbcStep,
				"closedBatch" | "indicators"
			>;
			const prior = book as PaperAbcBook;
			if (prior.arm !== arm || prior.revision !== index)
				throw Error("INVALID_BOOK");
			const result = await stepPaperAbcBook({
				arm,
				previous: index === 0 ? null : prior,
				closedBatch,
				indicators,
			});
			if (result === "INVALID") throw Error("INVALID_STEP");

			return continuousStage(arm, index, batch, {
				next: result.next,
				decisions: result.decisions.map((decision, i) => {
					const productId = batch.series[i]?.productId;
					if (
						!productId ||
						decision.productId !== productId ||
						decision.closeAt !== batch.close
					)
						throw Error("INVALID_DECISION");
					return { productId, decision };
				}),
				operations: result.operations.map((payload) => ({
					product: payload.product,
					id: payload.id,
					payload,
				})),
			});
		},
		commit(previous, batch, stages) {
			beforeCommit?.();
			return journal.commit(previous, batch, stages);
		},
	};
	const { code } = await runPaperAbcContinuousWake(effects);
	return code === "SOURCE_UNAVAILABLE" && gridResult ? gridResult : code;
}
