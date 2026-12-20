import type {
	ContinuousBatch,
	ContinuousStages,
} from "./paper-abc-continuous.types.js";
import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import type { PaperAbcArm } from "./paper-abc-parallel.types.js";

const { arms } = ABC_PROTOCOL;

const ids = ["A", "B", "C"] as const;
export function validBook(book: unknown, arm: PaperAbcArm, revision: number) {
	return (
		!!book &&
		typeof book === "object" &&
		"arm" in book &&
		book.arm === arm &&
		"revision" in book &&
		book.revision === revision
	);
}

export function validateBookStages(
	runId: string,
	products: readonly string[],
	stages: ContinuousStages,
	batch: ContinuousBatch,
	cursor: number,
) {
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
			r.runId !== runId ||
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
