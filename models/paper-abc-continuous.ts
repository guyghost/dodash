import type {
	ContinuousBatch,
	ContinuousControl,
	ContinuousEvent,
	ContinuousResult,
	ContinuousSeries,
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

type Candle = ContinuousSeries["candles"][number];
const values = ({ start, open, high, low, close, volume }: Candle) => [
	start,
	open,
	high,
	low,
	close,
	volume,
];
// Clé canonique sans perte comme P1.7a, réservée à la comparaison interne.
export function continuousBatch(
	series: readonly ContinuousSeries[],
): ContinuousBatch {
	const close = (series[0]?.candles.at(-1)?.start ?? NaN) + intervalMs;
	const fingerprint = JSON.stringify(
		series.map((s) => [s.productId, s.candles.map(values)]),
	);
	return { close, series, fingerprint };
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

function validCandle(c: Candle, start: number) {
	return (
		!!c &&
		Object.keys(c).length === 6 &&
		c.start === start &&
		values(c).every(Number.isFinite) &&
		c.low > 0 &&
		c.volume >= 0 &&
		c.low <= Math.min(c.open, c.close) &&
		c.high >= Math.max(c.open, c.close)
	);
}
export function validateContinuousBatch(
	batch: ContinuousBatch,
	close: number,
	last?: ContinuousBatch | null,
) {
	if (
		close < firstClose ||
		close > endAt ||
		close % intervalMs !== 0 ||
		(last && last.close !== close - intervalMs)
	)
		return "INVALID_GRID";
	const length = close === firstClose ? warmup + 1 : 2;
	const from = close - length * intervalMs;
	let missing = false;
	if (!batch || !Array.isArray(batch.series) || batch.series.length !== 4)
		return "INVALID_GRID";
	for (const [i, product] of products.entries()) {
		const row = batch.series[i];
		if (
			row?.productId !== product ||
			Object.keys(row).length !== 2 ||
			!Array.isArray(row.candles)
		)
			return "INVALID_GRID";
		const candles = row.candles;
		if (candles.length === length - 1) missing = true;
		else if (candles.length !== length) return "INVALID_GRID";
		for (let n = 0; n < candles.length; n++)
			if (!validCandle(candles[n], from + n * intervalMs))
				return "INVALID_GRID";
		if (
			last &&
			JSON.stringify(values(last.series[i]!.candles.at(-1)!)) !==
				JSON.stringify(values(candles[0]))
		)
			return "INVALID_GRID";
	}
	if (batch.fingerprint !== continuousBatch(batch.series).fingerprint)
		return "INVALID_GRID";
	if (missing) return "SOURCE_UNAVAILABLE";
	return batch.close === close && Object.keys(batch).length === 3
		? "BATCH_READY"
		: "INVALID_GRID";
}

function validBook(book: unknown, arm: PaperAbcArm, revision: number) {
	return (
		!!book &&
		typeof book === "object" &&
		"arm" in book &&
		book.arm === arm &&
		"revision" in book &&
		book.revision === revision
	);
}

export function validateContinuousStages(
	stages: ContinuousStages,
	batch: ContinuousBatch,
	cursor: number,
) {
	if (!validCursor(cursor) || batch.close !== next(cursor)) return "CONFLICT";
	if (!stages || Object.keys(stages).length !== 3) return "ARM_FAILED";
	for (const arm of ids) {
		const r = stages[arm];
		if (
			!r ||
			r.next == null ||
			!Array.isArray(r.decisions) ||
			r.decisions.length !== 4 ||
			!Array.isArray(r.operations)
		)
			return "ARM_FAILED";
		if (
			!validBook(r.next, arm, cursor + 1) ||
			r.arm !== arm ||
			r.runId !== ABC_CONTINUOUS.runId ||
			r.configHash !== arms[arm].configHash ||
			r.close !== batch.close ||
			r.fingerprint !== batch.fingerprint ||
			r.previousRevision !== cursor ||
			r.revision !== cursor + 1
		)
			return "CONFLICT";
		if (
			!products.every(
				(p, i) =>
					r.decisions[i]?.productId === p && r.decisions[i]?.decision != null,
			)
		)
			return "ARM_FAILED";
		const keys = new Set<string>();
		for (const op of r.operations) {
			if (
				!op ||
				!products.some((p) => p === op.product) ||
				typeof op.id !== "string" ||
				!op.id.length
			)
				return "ARM_FAILED";
			const key = `${op.product}:${op.id}`;
			if (keys.has(key)) return "CONFLICT";
			keys.add(key);
		}
	}
	return "ALL_STAGED";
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
