import { createHash } from "node:crypto";
import type {
	PaperAbcStep,
	stepPaperAbcBook,
} from "../../../../packages/backtest/scripts/abc-book.js";

// Plain JSON values only. Keys sort lexically, including decimal keys such as
// periodic returns. Array order and the shortest round-trippable numbers stand.
function canonical(value: unknown): string {
	if (
		value === null ||
		typeof value === "boolean" ||
		typeof value === "string" ||
		(typeof value === "number" && Number.isFinite(value))
	)
		return JSON.stringify(value);
	if (Array.isArray(value))
		return `[${Array.from(value, canonical).join(",")}]`;
	if (
		typeof value !== "object" ||
		(Object.getPrototypeOf(value) !== Object.prototype &&
			Object.getPrototypeOf(value) !== null)
	)
		throw Error("INVALID_PROOF");
	const entries = Object.keys(value)
		.sort()
		.map(
			(key) =>
				`${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
		);
	return `{${entries.join(",")}}`;
}

export function hashCanonical(value: unknown): string {
	return createHash("sha256").update(canonical(value)).digest("hex");
}

type Step = Exclude<Awaited<ReturnType<typeof stepPaperAbcBook>>, "INVALID">;
type Inputs = Pick<PaperAbcStep, "closedBatch" | "indicators"> & {
	results: Record<PaperAbcStep["arm"], Step>;
};

export function enduranceProof({ closedBatch, indicators, results }: Inputs) {
	const digest = (field: keyof Step) =>
		hashCanonical({
			A: results.A[field],
			B: results.B[field],
			C: results.C[field],
		});
	return {
		input: hashCanonical(closedBatch),
		indicators: hashCanonical(indicators),
		decisions: digest("decisions"),
		operations: digest("operations"),
		omissions: digest("omitted"),
		books: digest("next"),
	};
}
export type EnduranceProof = ReturnType<typeof enduranceProof>;
