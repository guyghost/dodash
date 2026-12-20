import {
	ABC_EXPERIMENT,
	ABC_EXPERIMENT_LOCAL_ID,
	type ContinuousBatch,
	type ContinuousStages,
	continuousStage,
	type ExperimentSnapshot,
	experimentClose,
	type PaperAbcArm,
	validateExperimentBatch,
	validateExperimentStages,
	validExperimentSnapshot,
} from "@dodash/models";
import {
	type PaperAbcBook,
	type PaperAbcStep,
	stepPaperAbcBook,
} from "../../../../packages/backtest/scripts/abc-book.js";
import { enduranceIndicators } from "../abc-endurance/indicators.js";

const { products } = ABC_EXPERIMENT;
export type ExperimentReference = (
	batch: ContinuousBatch,
	snapshot: ExperimentSnapshot,
) => PaperAbcStep["indicators"];

/** One disposable calculation. Only the caller may publish all three books. */
export async function stageExperiment(
	snapshot: ExperimentSnapshot,
	batch: ContinuousBatch,
	reference?: ExperimentReference,
): Promise<ContinuousStages> {
	if (
		!validExperimentSnapshot(snapshot) ||
		snapshot.control.state !== "waiting"
	)
		throw Error("CONFLICT");
	const {
		control: { cursor },
		last,
		books,
	} = snapshot;
	const close = experimentClose(cursor);
	if (
		close === null ||
		validateExperimentBatch(batch, close, last) !== "BATCH_READY"
	)
		throw Error("INVALID_GRID");
	const previous = (arm: PaperAbcArm) => {
		if (cursor === 0) return null;
		const book = books[arm] as PaperAbcBook;
		if (
			book.closeAt !== last?.close ||
			book.configHash !== ABC_EXPERIMENT.arms[arm].configHash
		)
			throw Error("CONFLICT");
		return book;
	};
	const prior = { A: previous("A"), B: previous("B"), C: previous("C") };
	// The connector belongs to the market proof, never to a second economic step.
	const inputs = reference
		? {
				closedBatch: Object.fromEntries(
					batch.series.map(({ productId, candles }) => [
						productId,
						cursor ? candles.slice(1) : candles,
					]),
				),
				indicators: reference(batch, snapshot),
			}
		: await enduranceIndicators(batch, snapshot);
	async function stage(arm: PaperAbcArm) {
		const result = await stepPaperAbcBook({
			arm,
			previous: prior[arm],
			...inputs,
		});
		if (result === "INVALID" || result.next.closeAt !== close)
			throw Error("ARM_FAILED");
		const decisions = result.decisions.map((decision, i) => {
			const productId = products[i];
			if (
				!productId ||
				productId !== decision.productId ||
				decision.closeAt !== close
			)
				throw Error("ARM_FAILED");
			return { productId, decision };
		});
		const operations = result.operations.map((payload) => ({
			product: payload.product,
			id: payload.id,
			payload,
		}));
		return {
			...continuousStage(arm, cursor, batch, {
				next: result.next,
				decisions,
				operations,
			}),
			runId: ABC_EXPERIMENT_LOCAL_ID,
		};
	}
	const [A, B, C] = await Promise.all([stage("A"), stage("B"), stage("C")]);
	const stages = { A, B, C };
	const status = validateExperimentStages(stages, batch, cursor);
	if (status !== "ALL_STAGED") throw Error(status);
	return stages;
}
