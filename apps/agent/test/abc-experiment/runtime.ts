import {
	ABC_EXPERIMENT,
	ABC_EXPERIMENT_LOCAL_ID,
	type ExperimentEffects,
} from "@dodash/models";
import { type ExperimentReference, stageExperiment } from "./steps.js";
import type { ExperimentStorage } from "./storage.js";

// There is no market transport or trigger in this local adapter.
export function localExperimentEffects(
	storage: ExperimentStorage,
	now: () => number,
	responses: ExperimentEffects["responses"],
	reference?: ExperimentReference,
): ExperimentEffects {
	return {
		manifest: ABC_EXPERIMENT,
		localId: () => ABC_EXPERIMENT_LOCAL_ID,
		now,
		responses,
		initialize: (clock) => storage.initialize(clock),
		read: (expected) => storage.read(expected),
		stop: (state) => storage.stop(state),
		stage: (previous, batch) => stageExperiment(previous, batch, reference),
		commit: (previous, batch, stages, clock) =>
			storage.commit(previous, batch, stages, clock),
	};
}
