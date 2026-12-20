import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
	type ContinuousEffects,
	type ContinuousSnapshot,
	type ContinuousStages,
	continuousBatch,
	continuousStage,
	type PaperAbcArm,
	runPaperAbcContinuousWake,
} from "@dodash/models";
import {
	type PaperAbcBook,
	type PaperAbcStep,
	stepPaperAbcBook,
} from "../../../../packages/backtest/scripts/abc-book.js";
import type { AbcJournal } from "../abc-lab/journal.js";
import { enduranceCandles } from "./fixture.js";
import { enduranceIndicators } from "./indicators.js";
import oracle from "./oracle.json" with { type: "json" };
import { enduranceProof, hashCanonical } from "./proof.js";

const { products, firstClose, intervalMs } = ABC_CONTINUOUS;
const arms = ["A", "B", "C"] as const;
const limit = 144;
const genesis = {
	A: { arm: "A", revision: 0 },
	B: { arm: "B", revision: 0 },
	C: { arm: "C", revision: 0 },
};
type Inputs = Pick<PaperAbcStep, "indicators" | "closedBatch">;
type Result = Exclude<Awaited<ReturnType<typeof stepPaperAbcBook>>, "INVALID">;
export type WakeOptions = {
	action: "STEP" | "STOP" | "VERIFY_STOP";
	interrupt48: boolean;
	beforeCommit: (proofHash: string) => boolean;
	compute?: (
		batch: ContinuousBatch,
		previous: ContinuousSnapshot,
	) => Inputs | Promise<Inputs>;
};
export type WakeCode =
	| "COMMITTED"
	| "INTERRUPTED"
	| "RECONCILED"
	| "STOPPED"
	| "VERIFIED_STOP"
	| "MISMATCH"
	| "CONFLICT"
	| "STORAGE_UNAVAILABLE"
	| "RUNTIME_ERROR"
	| "BUDGET_LIMIT";
export type WakeResult = {
	code: WakeCode;
	cursor: number;
	snapshots: number;
	operations: number;
	snapshotBytes: number;
	proofHash: string;
};

function market(index: number) {
	const current = enduranceCandles(index);
	const previous = index === 0 ? null : enduranceCandles(index - 1);
	return continuousBatch(
		products.map((productId) => ({
			productId,
			candles: previous
				? [previous[productId]!.at(-1)!, ...current[productId]!]
				: current[productId]!,
		})),
	);
}

type SealedBook = PaperAbcBook & { proofHash: string };
// Keep the proof in the same sealed SQL transaction as the three books. The
// envelope is never part of the economic inputs or of the raw book fingerprint.
function economicBook(value: unknown): PaperAbcBook {
	const { proofHash: _proof, ...book } = value as SealedBook;
	return book;
}
function restored(snapshot: ContinuousSnapshot) {
	const { cursor } = snapshot.control;
	if (cursor === 0)
		return hashCanonical(snapshot.books) === hashCanonical(genesis);
	if (cursor > limit) return false;
	const expected = oracle.proofs[cursor - 1]!;
	const proofHash = hashCanonical(expected);
	const { A, B, C } = snapshot.books;
	return (
		arms.every(
			(arm) => (snapshot.books[arm] as SealedBook).proofHash === proofHash,
		) &&
		hashCanonical({
			A: economicBook(A),
			B: economicBook(B),
			C: economicBook(C),
		}) === expected.books &&
		snapshot.last?.fingerprint === market(cursor - 1).fingerprint
	);
}

function prepare(
	arm: PaperAbcArm,
	cursor: number,
	batch: ContinuousBatch,
	result: Result,
) {
	return continuousStage(arm, cursor, batch, {
		// Pin the expected digest only after the step. Commit requires the independently
		// calculated digest to match all three envelopes before any economic write.
		next: { ...result.next, proofHash: hashCanonical(oracle.proofs[cursor]) },
		decisions: result.decisions.map((decision, i) => {
			const productId = products[i];
			if (
				!productId ||
				productId !== decision.productId ||
				decision.closeAt !== batch.close
			)
				throw Error("INVALID_DECISION");
			return { productId, decision };
		}),
		operations: result.operations.map((payload) => ({
			id: payload.id,
			product: payload.product,
			payload,
		})),
	});
}

/** One admission owns one ephemeral P1.7c actor. The shell controls access,
 * attempts and real deadlines; only durable economic state selects the close. */
export async function runEnduranceWake(
	journal: AbcJournal,
	options: WakeOptions,
): Promise<WakeResult> {
	let cursor = 0,
		snapshots = 0,
		snapshotBytes = 0;
	function report(code: WakeCode, proofHash = "", operations = 0): WakeResult {
		return { code, cursor, snapshots, operations, snapshotBytes, proofHash };
	}
	try {
		if (oracle.version !== "P1.7f-v1" || oracle.proofs.length !== limit)
			return report("MISMATCH");
		journal.initialize(genesis);
		const before = journal.read();
		if (before === "CONFLICT") return report("CONFLICT");
		cursor = before.control.cursor;
		if (!restored(before)) return report("CONFLICT");
		const { action } = options;
		const step = action === "STEP";
		if (
			(step ? cursor >= limit : cursor !== limit) ||
			before.control.state !==
				(action === "VERIFY_STOP" ? "halted" : "waiting") ||
			before.control.stopped !== (action === "VERIFY_STOP")
		)
			return report("CONFLICT");
		const now = firstClose + intervalMs * cursor + 60_000;
		let actual: Inputs | undefined;
		const results: Partial<Record<PaperAbcArm, Result>> = {};
		let staged: ContinuousStages | undefined;
		let rejection: WakeCode | undefined;
		let proofHash = "";
		let interrupted = false,
			lostAck = false;
		const effects: ContinuousEffects = {
			now: () => now,
			read: (expected) => journal.read(expected),
			stop: (state, code) =>
				rejection === "MISMATCH"
					? journal.stop("halted", "CONFLICT")
					: journal.stop(state, code),
			fetch: async (close) => {
				if (!step || close !== now - 60_000) throw Error("INVALID_CLOSE");
				return market(cursor);
			},
			indicators: async (batch, previous) => {
				actual = await (options.compute ?? enduranceIndicators)(
					batch,
					previous,
				);
				snapshots = products.reduce(
					(n, id) =>
						n + actual!.indicators[id]!.filter((v) => v !== null).length,
					0,
				);
				// A non-finite Tau value must never be serialized as a legitimate null.
				try {
					hashCanonical(actual);
				} catch {
					rejection = "MISMATCH";
					throw Error("MISMATCH");
				}
				return actual;
			},
			stage: async (arm, previous, batch, inputs, index) => {
				if (index !== cursor) throw Error("INVALID_CURSOR");
				const result = await stepPaperAbcBook({
					arm,
					previous: cursor === 0 ? null : economicBook(previous),
					...(inputs as Inputs),
				});
				if (result === "INVALID") throw Error("INVALID_STEP");
				results[arm] = result;
				return prepare(arm, cursor, batch, result);
			},
			commit: (previous, batch, stages) => {
				staged = stages;
				try {
					const { A, B, C } = results;
					if (!actual || !A || !B || !C) throw Error("MISSING_STAGE");
					const proof = enduranceProof({ ...actual, results: { A, B, C } });
					proofHash = hashCanonical(proof);
					if (
						!arms.every(
							(arm) => (stages[arm].next as SealedBook).proofHash === proofHash,
						)
					)
						throw Error("MISMATCH");
				} catch {
					rejection = "MISMATCH";
					return "CONFLICT";
				}
				// The final budget check and journal transaction are synchronous.
				if (!options.beforeCommit(proofHash)) {
					rejection = "BUDGET_LIMIT";
					return "STOPPED";
				}
				if (cursor === 47 && options.interrupt48) {
					interrupted = true;
					return "COMMIT_UNKNOWN";
				}
				const committed = journal.commit(previous, batch, stages);
				if (cursor === 95 && committed === "COMMIT_OK") {
					lostAck = true;
					return "COMMIT_UNKNOWN";
				}
				return committed;
			},
		};
		const result = await runPaperAbcContinuousWake(
			effects,
			action === "STOP" ? "STOP" : "TICK",
		);
		if (result.code === "STORAGE_UNAVAILABLE")
			return report("STORAGE_UNAVAILABLE");
		if (rejection) return report(rejection);
		if (result.code === "CONFLICT") return report("CONFLICT");
		const after = journal.read(staged);
		if (after === "CONFLICT" || !restored(after)) return report("CONFLICT");
		snapshotBytes = new TextEncoder().encode(JSON.stringify(after)).length;
		cursor = after.control.cursor;
		if (!step) {
			if (
				result.code !== (action === "STOP" ? "STOPPED" : "HALTED") ||
				!after.control.stopped ||
				after.control.state !== "halted" ||
				cursor !== limit ||
				snapshots !== 0 ||
				staged
			)
				return report("CONFLICT");
			return report(
				action === "STOP" ? "STOPPED" : "VERIFIED_STOP",
				(after.books.A as SealedBook).proofHash,
			);
		}
		if (interrupted) {
			if (
				result.code !== "WAIT" ||
				hashCanonical(before) !== hashCanonical(after)
			)
				return report("CONFLICT");
			return report("INTERRUPTED", proofHash);
		}
		if (result.code === "STOPPED") return report("STOPPED");
		if (!staged || result.code !== "COMMIT_OK") return report("RUNTIME_ERROR");
		if (
			after.control.state !== "waiting" ||
			cursor !== before.control.cursor + 1
		)
			return report("CONFLICT");
		const operations = arms.reduce(
			(n, arm) => n + staged![arm].operations.length,
			0,
		);
		return report(lostAck ? "RECONCILED" : "COMMITTED", proofHash, operations);
	} catch {
		return report("STORAGE_UNAVAILABLE");
	}
}
