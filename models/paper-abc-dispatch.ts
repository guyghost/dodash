import type { ContinuousControl } from "./paper-abc-continuous.types.js";
import {
	ABC_EXPERIMENT as grid,
	validExperimentManifest,
} from "./paper-abc-experiment.calendar.js";
import {
	experimentClose,
	experimentFreshness,
	EXPERIMENT_PUBLICATION_DELAY_MS as publicationDelayMs,
} from "./paper-abc-experiment.js";
import { initialPaperAbcPilot } from "./paper-abc-pilot.js";

function validConfig(manifest: unknown, now: number) {
	return (
		Number.isSafeInteger(now) &&
		now >= 0 &&
		now <= 8_640_000_000_000_000 &&
		validExperimentManifest(manifest)
	);
}

/** Une seule échéance pour le curseur durable ; jamais de rattrapage par l’horloge. */
export function resolvePaperAbcDispatch({
	manifest,
	now,
	control,
}: {
	manifest: unknown;
	now: number;
	control: ContinuousControl;
}) {
	if (!validConfig(manifest, now))
		return { code: "INVALID_CONFIG", dueAt: null } as const;
	const { state, cursor, stopped } = control;
	if (
		!Number.isSafeInteger(cursor) ||
		cursor < 0 ||
		cursor > grid.count ||
		(cursor === grid.count) !== (state === "ended")
	)
		return { code: "INVALID_GRID", dueAt: null } as const;
	if (state === "ended") return { code: "ENDED", dueAt: null } as const;
	if (state !== "waiting" || stopped !== false)
		return { code: "DISABLED", dueAt: null } as const;
	const code = experimentFreshness(cursor, now);
	if (code === "INVALID_GRID" || code === "LAG_LIMIT")
		return { code, dueAt: null } as const;
	return {
		code,
		dueAt: experimentClose(cursor)! + publicationDelayMs,
	} as const;
}

/** Diagnostic hors ligne du candidat attendu, sans reçu ni capacité d’armement. */
export function preparePaperAbcDispatch(manifest: unknown, now: number) {
	const code = !validConfig(manifest, now)
		? "INVALID_CONFIG"
		: now >= grid.startAt
			? "EXPIRED"
			: "MISSING_EVIDENCE";
	const {
		runId,
		intervalMs,
		archiveStart,
		startAt,
		endAt,
		count,
		products,
		warmup,
	} = grid;
	const posts = count * products.length;
	return {
		state: code === "MISSING_EVIDENCE" ? "blocked" : "failed",
		code,
		arm: "NOT_AUTHORIZED",
		runId,
		candidate: JSON.stringify(grid),
		missing: initialPaperAbcPilot().missing,
		intervalMs,
		archiveStart,
		startAt,
		endAt,
		firstDueAt: grid.firstClose + publicationDelayMs,
		lastDueAt: endAt + publicationDelayMs,
		// Volumes nominaux, raccords inclus, sans tentative supplémentaire.
		volumes: {
			batches: count,
			posts,
			rows: products.length * (warmup + 1 + 2 * (count - 1)),
			decisions: posts * Object.keys(grid.arms).length,
		},
	} as const;
}
