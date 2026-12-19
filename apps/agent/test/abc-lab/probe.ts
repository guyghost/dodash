import { createHash } from "node:crypto";
import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
	type ContinuousEffects,
	type ContinuousSnapshot,
	type ContinuousStage,
	continuousBatch,
	continuousStage,
	type PaperAbcArm,
	resolveContinuousFreshness,
	runPaperAbcContinuousWake,
} from "@dodash/models";
import {
	type PaperAbcBook,
	stepPaperAbcBook,
} from "../../../../packages/backtest/scripts/abc-book.js";
import {
	matchesSyntheticReference,
	syntheticBatch,
	syntheticCandles,
} from "./indicators.js";
import type { AbcJournal } from "./journal.js";

const { products, firstClose, intervalMs } = ABC_CONTINUOUS;
const arms = ["A", "B", "C"] as const;
const hash = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const initial = (arm: PaperAbcArm) => ({ arm, revision: 0 });
export function fixtureBatch(index: number) {
	const fixture = syntheticCandles(index);
	const previous = index === 0 ? null : syntheticCandles(index - 1);
	return continuousBatch(
		products.map((productId) => ({
			productId,
			candles: previous
				? [previous[productId]!.at(-1)!, ...fixture[productId]!]
				: fixture[productId]!,
		})),
	);
}

function read(journal: AbcJournal) {
	const snapshot = journal.read();
	if (snapshot === "CONFLICT") throw Error("INVALID_STORAGE");
	return snapshot;
}

async function stage(
	arm: PaperAbcArm,
	book: unknown,
	batch: ContinuousBatch,
	inputs: unknown,
	cursor: number,
): Promise<ContinuousStage> {
	const previous = book as PaperAbcBook;
	if (previous.arm !== arm || previous.revision !== cursor)
		throw Error("INVALID_BOOK");
	const { closedBatch, indicators } = inputs as Awaited<
		ReturnType<typeof syntheticBatch>
	>;
	const result = await stepPaperAbcBook({
		arm,
		previous: cursor === 0 ? null : previous,
		closedBatch,
		indicators,
	});
	if (
		result === "INVALID" ||
		result.next.closeAt !== batch.close ||
		result.next.revision !== cursor + 1 ||
		result.next.arm !== arm
	)
		throw Error("INVALID_STEP");
	// Require the fixture to exercise both the veto and real settlement paths.
	const expected =
		arm === "A" ? ["ETH-USD", "SOL-USD", "XRP-USD"] : ["SOL-USD"];
	const admitted = result.operations
		.filter((op) => op.kind === "ADMISSION")
		.map((op) => op.product);
	const settled = result.operations
		.filter((op) => op.kind === "SETTLEMENT")
		.map((op) => op.product);
	if (
		hash(admitted) !== hash(cursor === 1 ? [] : expected) ||
		hash(settled) !== hash(cursor === 0 ? [] : expected) ||
		result.omitted.length !== (cursor === 0 && arm !== "A" ? 2 : 0)
	)
		throw Error("UNEXPECTED_OPERATIONS");
	return continuousStage(arm, cursor, batch, {
		next: result.next,
		decisions: result.decisions.map((decision, i) => {
			const productId = products[i];
			if (
				!productId ||
				decision.productId !== productId ||
				decision.closeAt !== batch.close
			)
				throw Error("INVALID_DECISION");
			return { productId, decision };
		}),
		operations: result.operations.map((op) => ({
			product: op.product,
			id: op.id,
			payload: op,
		})),
	});
}

// The caller never supplies a clock, a book, a URL or even a fixture index.
// Each invocation reconstructs the coordinator exclusively from SQLite.
export async function runAbcProbe(
	journal: AbcJournal,
	compute: (
		index: number,
	) =>
		| ReturnType<typeof syntheticBatch>
		| Awaited<ReturnType<typeof syntheticBatch>> = syntheticBatch,
) {
	journal.initialize({ A: initial("A"), B: initial("B"), C: initial("C") });
	const before = read(journal);
	const index = before.control.cursor;
	const now = firstClose + intervalMs * index + 60_000;
	if (index > 3 || before.control.state === "failed")
		throw Error("INVALID_CONTROL");
	const stale = resolveContinuousFreshness(before.control, now + 900_000);
	const stages: Partial<Record<PaperAbcArm, ContinuousStage>> = {};
	const effects: ContinuousEffects = {
		now: () => now,
		read: (expected) => journal.read(expected),
		stop: (state, code) => journal.stop(state, code),
		fetch: async (close) => {
			if (index >= 3 || close !== now - 60_000) throw Error("OUTSIDE_FIXTURE");
			return fixtureBatch(index);
		},
		indicators: async (batch) => {
			if (batch.fingerprint !== fixtureBatch(index).fingerprint)
				throw Error("INVALID_FIXTURE");
			const actual = await compute(index);
			if (!matchesSyntheticReference(index, actual))
				throw Error("INDICATOR_MISMATCH");
			if (hash(actual.closedBatch) !== hash(syntheticCandles(index)))
				throw Error("INVALID_SERIES");
			return actual;
		},
		stage: async (...args) => {
			const prepared = await stage(...args);
			stages[prepared.arm] = prepared;
			return prepared;
		},
		commit: (previous, batch, staged) =>
			journal.commit(previous, batch, staged),
	};
	const result = await runPaperAbcContinuousWake(
		effects,
		index === 3 && !before.control.stopped ? "STOP" : "TICK",
	);
	const after: ContinuousSnapshot = read(journal);
	const { batches, decisions, operations } = journal.counts();
	if (
		batches !== Math.min(index + 1, 3) ||
		decisions !== batches * 12 ||
		after.control.cursor !== batches
	)
		throw Error("INVALID_COUNTS");
	if (index < 3) {
		if (
			stale !== "LAG_LIMIT" ||
			after.control.state !== "waiting" ||
			!arms.every(
				(arm) =>
					stages[arm] && hash(stages[arm]?.next) === hash(after.books[arm]),
			)
		)
			throw Error("INVALID_COMMIT");
	} else if (
		!after.control.stopped ||
		after.control.state !== "halted" ||
		hash(before.books) !== hash(after.books)
	)
		throw Error("INVALID_STOP");
	const trace = arms.map((arm) => stages[arm]?.decisions ?? []);
	return {
		index,
		batches,
		decisions,
		operations,
		code: result.code,
		state: after.control.state,
		stale,
		trace: hash(trace),
		books: hash(after.books),
		snapshotBytes: new TextEncoder().encode(JSON.stringify(after)).length,
	};
}
