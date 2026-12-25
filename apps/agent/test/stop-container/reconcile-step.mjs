import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	continuousBatch,
	decodePublicPilot,
	STOP_RECONCILED_HASH,
	STOP_RESTORE_SNAPSHOTS,
	validateMarketGrid,
} from "@dodash/models";
import { applyDayInputs } from "../../scripts/paper-stop-day-inputs.mjs";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";

const { products, intervalMs, arms } = ABC_PROTOCOL;

// Keep the raw collector history and the incremental connector in sync.
export function syntheticStopStep(state) {
	const revision = state.revision + 1;
	const close = state.book.closeAt + intervalMs;
	const rows = state.history.map((history) => {
		const last = history.at(-1);
		return [
			...history,
			{
				...last,
				t: state.book.closeAt,
				T: close - 1,
				o: last.c,
				h: last.c,
				l:
					revision === 15 && (last.s === "ETH" || last.s === "XRP")
						? String(Number(last.c) * 0.999)
						: last.c,
			},
		];
	});
	// The same +60 s observation time as the collector, relative to revision 12.
	const window = decodePublicPilot(
		state.start + (revision - 12) * intervalMs,
		rows,
	);
	if (typeof window === "string") throw Error("INVALID_GRID");
	const batch = continuousBatch(
		window.series.map(({ productId, candles }) => ({
			productId,
			candles: candles.slice(-2),
		})),
	);
	const grid = {
		products,
		firstClose: close - (revision - 1) * intervalMs,
		endAt: close,
	};
	if (validateMarketGrid(grid, batch, close, state.last) !== "BATCH_READY")
		throw Error("INVALID_GRID");
	return { batch, history: rows.map((series) => series.slice(1)) };
}

export async function advanceReconciliation(id, snapshot) {
	if (
		(id !== "control" && id !== "crossing") ||
		typeof snapshot !== "string" ||
		Buffer.byteLength(snapshot) > 1048576 ||
		createHash("sha256").update(snapshot).digest("hex") !==
			(id === "control"
				? STOP_RESTORE_SNAPSHOTS[13].snapshotHash
				: STOP_RECONCILED_HASH)
	)
		throw Error("INVALID_SNAPSHOT");
	const state = JSON.parse(snapshot);
	const { batch, history } = syntheticStopStep(state);
	// The shadow loader resolves the TypeScript graph before the second import.
	const { stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	const step =
		id === "control"
			? stepPaperAbcBook
			: (await import("../../../../packages/backtest/scripts/abc-book.ts"))
					.stepReconciledAbcBook;
	const inputs = await enduranceIndicators(batch, {
		control: { cursor: state.revision },
		books: { A: { candles: state.book.candles } },
	});
	const { book, decisions } = await applyDayInputs(
		step,
		state.book,
		batch,
		inputs,
	);
	if (
		book.arm !== "C" ||
		book.configHash !== arms.C.configHash ||
		book.revision !== 14 ||
		Object.keys(book.pockets).length !== products.length ||
		decisions.length !== products.length ||
		!products.every((productId, i) => {
			const p = book.pockets[productId],
				row = decisions[i];
			return (
				p?.productId === productId &&
				p.arm === "C" &&
				p.configHash === book.configHash &&
				p.revision === 14 &&
				p.closeAt === batch.close &&
				row?.productId === productId &&
				row.closeAt === batch.close &&
				p.lastTradeAt === state.book.pockets[productId].lastTradeAt &&
				row.lastTradeAt === p.lastTradeAt &&
				p.previousIndicators.candleClosedAt === state.book.closeAt &&
				same(book.candles[productId].at(-1), batch.series[i].candles[1])
			);
		}) ||
		!same(JSON.parse(JSON.stringify(book)), book)
	)
		throw Error("INVALID_STEP");
	return JSON.stringify({ ...state, revision: 14, book, last: batch, history });
}
