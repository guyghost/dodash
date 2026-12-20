import type { DatabaseSync } from "node:sqlite";
import {
	createPaperAbcWatch,
	ABC_EXPERIMENT as grid,
	ABC_EXPERIMENT_LOCAL_ID as runId,
} from "@dodash/models";
import { createWatchJournal } from "../../scripts/abc-watch-storage.mjs";
import { ExperimentStorage } from "./storage.js";

export function createExperimentWatch(
	reader: DatabaseSync,
	alerts: DatabaseSync,
	now: () => number,
) {
	// ExperimentStorage installe le schéma sur une base vide, jamais depuis la veille.
	if (
		!reader
			.prepare(
				"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='experiment_control'",
			)
			.get()
	)
		throw Error("INVALID_READER");
	const store = new ExperimentStorage(reader);
	const journal = createWatchJournal(alerts, runId);
	const watch = createPaperAbcWatch({
		expectedRun: {
			runId,
			version: grid.version,
			mode: grid.mode,
			private: true,
			approved: true,
		},
		now,
		read: () => store.watch(),
		journal,
	});
	return { ...watch, events: journal.events };
}
