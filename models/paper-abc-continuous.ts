import { validateMarketGrid } from "./paper-abc-market-grid.js";

export { continuousBatch } from "./paper-abc-market-grid.js";

import { validateBookStages, validBook } from "./paper-abc-book-validation.js";
import type {
	ContinuousBatch,
	ContinuousControl,
	ContinuousEvent,
	ContinuousResult,
	ContinuousSnapshot,
	ContinuousStage,
	ContinuousStages,
} from "./paper-abc-continuous.types.js";
import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import type { PaperAbcArm } from "./paper-abc-parallel.types.js";

export type * from "./paper-abc-continuous.types.js";

const startAt = Date.UTC(2027, 1, 2);
const endAt = Date.UTC(2027, 2, 2);
const {
	intervalMs,
	warmup,
	arms,
	initialUsdPerProduct,
	portfolioRisk,
	broker,
} = ABC_PROTOCOL;
export const ABC_CONTINUOUS = Object.freeze({
	runId: "ABC-20270202-v1",
	mode: "PAPER_ONLY",
	transport: "SYNTHETIC",
	version: "P1.7c-v1",
	schema: 1,
	indicators: "C1-C2",
	source: "hyperliquid",
	startAt,
	endAt,
	intervalMs,
	warmup,
	archiveStart: startAt - warmup * intervalMs,
	firstClose: startAt + intervalMs,
	count: (endAt - startAt) / intervalMs,
	products: Object.freeze([
		"BTC-USD",
		"ETH-USD",
		"SOL-USD",
		"XRP-USD",
	] as const),
	arms,
	initialUsdPerProduct,
	portfolioRisk,
	broker,
});
const { products, firstClose, count } = ABC_CONTINUOUS;
const ids = ["A", "B", "C"] as const;
const time = (n: number) =>
	Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000;
const validCursor = (n: number) =>
	Number.isSafeInteger(n) && n >= 0 && n <= count;
const next = (cursor: number) =>
	validCursor(cursor) && cursor < count
		? firstClose + cursor * intervalMs
		: null;

/** Sonde indépendante du déclencheur : la dernière transaction, jamais un ping, fait foi. */
export function resolveContinuousFreshness(
	control: ContinuousControl,
	now: number,
) {
	if (!time(now) || !validCursor(control.cursor)) return "INVALID_GRID";
	if (control.stopped || control.state !== "waiting") return "DISABLED";
	const close = next(control.cursor);
	if (close === null || (control.cursor > 0 && now < close - intervalMs))
		return "INVALID_GRID";
	return now >= close + 900_000 ? "LAG_LIMIT" : "FRESH";
}

export function continuousStage(
	arm: PaperAbcArm,
	cursor: number,
	batch: ContinuousBatch,
	result: Pick<ContinuousStage, "next" | "decisions" | "operations">,
): ContinuousStage {
	return {
		...result,
		arm,
		runId: ABC_CONTINUOUS.runId,
		configHash: arms[arm].configHash,
		close: batch.close,
		fingerprint: batch.fingerprint,
		previousRevision: cursor,
		revision: cursor + 1,
	};
}

export function validateContinuousBatch(
	batch: ContinuousBatch,
	close: number,
	last?: ContinuousBatch | null,
) {
	return validateMarketGrid(ABC_CONTINUOUS, batch, close, last);
}
export function validateContinuousStages(
	stages: ContinuousStages,
	batch: ContinuousBatch,
	cursor: number,
) {
	if (!validCursor(cursor) || batch.close !== next(cursor)) return "CONFLICT";
	return validateBookStages(
		ABC_CONTINUOUS.runId,
		products,
		stages,
		batch,
		cursor,
	);
}

export function validContinuousSnapshot(s: ContinuousSnapshot) {
	const { control, books, last } = s;
	const cursor = control.cursor;
	return (
		validCursor(cursor) &&
		typeof control.stopped === "boolean" &&
		!!books &&
		Object.keys(books).length === 3 &&
		ids.every((arm) => validBook(books[arm], arm, cursor)) &&
		(cursor === 0
			? last === null
			: !!last &&
				validateContinuousBatch(last, startAt + cursor * intervalMs) ===
					"BATCH_READY") &&
		(control.state === "ended") === (cursor === count) &&
		JSON.stringify(s.manifest) === JSON.stringify(ABC_CONTINUOUS)
	);
}

export function continuousStop(
	code: ContinuousResult["code"],
): ContinuousResult {
	const failed =
		code === "ARM_FAILED" || code === "TIMEOUT" || code === "PREFLIGHT_FAILED";
	return {
		state: failed ? "failed" : "halted",
		code,
		nextClose: null,
		effect: "STOP",
	};
}
export function resolvePaperAbcContinuous({
	control,
	manifest,
	now,
	event,
	evidence,
}: {
	control: ContinuousControl;
	manifest: ContinuousSnapshot["manifest"];
	now: number;
	event: ContinuousEvent;
	evidence?: {
		last?: ContinuousBatch | null;
		batch?: ContinuousBatch;
		stages?: ContinuousStages;
		humanReset?: boolean;
		reconciled?: boolean;
	};
}): ContinuousResult {
	const { state, cursor } = control;
	const close = next(cursor);
	const stable = (
		state: ContinuousControl["state"],
		code: ContinuousResult["code"],
		nextClose: number | null = null,
	): ContinuousResult => ({ state, code, nextClose, effect: "NONE" });
	if (state === "failed" || state === "halted") {
		if (event === "RESET" && evidence?.humanReset && evidence.reconciled)
			return stable("idle", "RESET");
		return stable(state, state === "failed" ? "FAILED" : "HALTED");
	}
	if (state === "ended") return stable("ended", "ENDED");
	if (event === "STOP" || event === "STOPPED" || control.stopped)
		return continuousStop("STOPPED");
	// C1/C2 : seule l'initialisation synthétique hors machine fournit un livre waiting.
	if (event === "ARM") return continuousStop("PREFLIGHT_FAILED");
	if (state === "idle") return stable("idle", "DISABLED");
	if (
		state !== "waiting" ||
		!close ||
		JSON.stringify(manifest) !== JSON.stringify(ABC_CONTINUOUS) ||
		event === "CONFLICT"
	)
		return continuousStop("CONFLICT");
	if (event === "COMMIT_UNKNOWN")
		return {
			state: "recovering",
			code: event,
			nextClose: close,
			effect: "READ",
		};
	if (event === "COMMIT_OK" || event === "DUPLICATE")
		return stable(
			cursor + 1 === count ? "ended" : "waiting",
			event,
			next(cursor + 1),
		);
	const freshness = resolveContinuousFreshness(control, now);
	if (freshness === "LAG_LIMIT" || freshness === "INVALID_GRID")
		return continuousStop(freshness);
	if (event === "ARM_FAILED" || event === "TIMEOUT")
		return continuousStop(event);
	if (now < close + 60_000) return stable("waiting", "WAIT", close);
	if (event === "TICK")
		return {
			state: "fetching",
			code: "FETCH_DUE",
			nextClose: close,
			effect: "FETCH",
		};
	if (event === "SOURCE_UNAVAILABLE") return stable("waiting", event, close);
	const { last, batch, stages } = evidence ?? {};
	if (!batch || (cursor !== 0 && !last)) return continuousStop("INVALID_GRID");
	if (
		last &&
		batch.close === last.close &&
		batch.series?.[0]?.candles?.length === last.series[0]?.candles.length
	) {
		return batch.fingerprint === last.fingerprint &&
			validateContinuousBatch(batch, last.close) === "BATCH_READY"
			? stable("waiting", "DUPLICATE", close)
			: continuousStop("CONFLICT");
	}
	const grid = validateContinuousBatch(batch, close, last);
	if (grid === "SOURCE_UNAVAILABLE") return stable("waiting", grid, close);
	if (grid !== "BATCH_READY") return continuousStop(grid);
	if (event === "BATCH_READY")
		return {
			state: "applying",
			code: event,
			nextClose: close,
			effect: "STAGE",
		};
	if (event !== "ALL_STAGED" || !stages) return continuousStop("ARM_FAILED");
	const code = validateContinuousStages(stages, batch, cursor);
	return code === "ALL_STAGED"
		? { state: "committing", code, nextClose: close, effect: "COMMIT" }
		: continuousStop(code);
}

// Le stockage valide les reçus et les opérations. Vérifier aussi la progression et les livres relus.
export function reconcileContinuous(
	previous: ContinuousSnapshot,
	current: ContinuousSnapshot,
	batch: ContinuousBatch,
	staged: ContinuousStages,
	now: number,
): ContinuousResult {
	const delta = current.control.cursor - previous.control.cursor;
	const present =
		delta === 1 && current.last?.fingerprint === batch.fingerprint;
	const absent =
		delta === 0 && current.last?.fingerprint === previous.last?.fingerprint;
	if (
		(!present && !absent) ||
		!ids.every(
			(a) =>
				JSON.stringify(current.books[a]) ===
				JSON.stringify(present ? staged[a].next : previous.books[a]),
		)
	)
		return continuousStop("CONFLICT");
	if (current.control.stopped || current.control.state === "halted")
		return continuousStop("STOPPED");
	if (present)
		return resolvePaperAbcContinuous({ ...previous, now, event: "COMMIT_OK" });
	const result = resolvePaperAbcContinuous({ ...current, now, event: "TICK" });
	// Après rollback certain, le prochain réveil reconstruit les calculs depuis SQLite.
	return result.effect === "FETCH"
		? { ...result, state: "waiting", code: "WAIT", effect: "NONE" }
		: result;
}
