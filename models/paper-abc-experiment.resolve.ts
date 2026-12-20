import type {
	ContinuousBatch,
	ContinuousStages,
} from "./paper-abc-continuous.types.js";
import { resolvePaperAbcDispatch } from "./paper-abc-dispatch.js";
import {
	ABC_EXPERIMENT_LOCAL_ID,
	ABC_EXPERIMENT as grid,
	validateExperimentBatch,
	validExperimentManifest,
} from "./paper-abc-experiment.calendar.js";
import {
	type ExperimentSnapshot,
	experimentClose,
	experimentFreshness,
	validateExperimentStages,
	validExperimentSnapshot,
} from "./paper-abc-experiment.js";
import type {
	ExperimentControl,
	ExperimentEvent,
	ExperimentResult,
} from "./paper-abc-experiment.types.js";

export type * from "./paper-abc-experiment.types.js";
export function resolvePaperAbcExperiment({
	control,
	manifest,
	event,
	now,
	evidence,
}: {
	control: ExperimentControl;
	manifest: unknown;
	event: ExperimentEvent;
	now: number;
	evidence?: {
		localId?: string | null;
		tick?: boolean;
		humanReset?: boolean;
		reconciled?: boolean;
		snapshot?: ExperimentSnapshot;
		batch?: ContinuousBatch;
		stages?: ContinuousStages;
	};
}): ExperimentResult {
	const { state, cursor } = control;
	const result = (
		state: ExperimentControl["state"],
		code: ExperimentResult["code"],
		effect: ExperimentResult["effect"] = "NONE",
		revision = cursor,
	): ExperimentResult => ({
		state,
		code,
		effect,
		cursor: revision,
		nextClose: [
			"waiting",
			"recovering",
			"fetching",
			"applying",
			"committing",
		].includes(state)
			? experimentClose(revision)
			: null,
	});
	const stop = (code: ExperimentResult["code"]) =>
		result(
			code === "ARM_FAILED" || code === "TIMEOUT" ? "failed" : "halted",
			code,
			"STOP",
		);
	if (state === "ended") return result(state, "ENDED");
	if (state === "halted" || state === "failed") {
		if (event === "STOP") return result(state, "STOPPED", "STOP");
		if (
			event === "RESET" &&
			evidence?.humanReset === true &&
			evidence.reconciled === true
		)
			return result("idle", "RESET");
		return result(state, state === "halted" ? "HALTED" : "FAILED");
	}
	if (event === "STOP" || event === "STOPPED") return stop("STOPPED");
	if (event === "ARM") return result(state, "NOT_AUTHORIZED");
	if (event === "STORAGE_UNAVAILABLE") return result("recovering", event);
	if (event === "CONFLICT") return stop(event);
	if (
		!validExperimentManifest(manifest) ||
		!Number.isSafeInteger(now) ||
		now < 0 ||
		now > 8640000000000000
	)
		return ["idle", "checking", "blocked", "ready"].includes(state)
			? result("failed", "INVALID_CONFIG")
			: stop("INVALID_GRID");
	if (
		(state === "idle" && event === "PREPARE") ||
		(state === "blocked" && event === "RECHECK")
	)
		return result("checking", "CHECKING", "CHECK");
	if (
		(state === "checking" && event === "CHECKED") ||
		(state === "ready" && event === "SIMULATE")
	) {
		if (evidence?.localId !== ABC_EXPERIMENT_LOCAL_ID)
			return result("blocked", "MISSING_EVIDENCE");
		if (now >= grid.startAt) return result("failed", "EXPIRED");
		return event === "SIMULATE"
			? result("initializing", "INITIALIZING", "INIT")
			: result("ready", "READY");
	}
	if (state === "initializing") {
		if (event === "INIT_OK") return result("waiting", event, "NONE", 0);
		if (event === "INIT_UNKNOWN") return result("recovering", event, "READ");
		if (event === "EXPIRED") return result("failed", event);
	}
	if (
		(event === "RECOVER" && (state === "idle" || state === "recovering")) ||
		(event === "TICK" && state === "waiting")
	)
		return result("recovering", "RECOVERING", "READ");
	if (state === "recovering" && event === "RESTORED") {
		const s = evidence?.snapshot;
		if (!s || !validExperimentSnapshot(s) || s.control.cursor < cursor)
			return stop("CONFLICT");
		const c = s.control;
		if (c.state !== "waiting")
			return result(
				c.state,
				c.state === "ended"
					? "ENDED"
					: c.state === "failed"
						? "FAILED"
						: "HALTED",
				"NONE",
				c.cursor,
			);
		const { code: f } = resolvePaperAbcDispatch({ manifest, now, control: c });
		if (f === "INVALID_CONFIG" || f === "DISABLED" || f === "ENDED")
			return stop("CONFLICT");
		if (f === "INVALID_GRID" || f === "LAG_LIMIT")
			return result("halted", f, "STOP", c.cursor);
		if (!evidence?.tick)
			return result("waiting", "RECOVERED", "NONE", c.cursor);
		return f === "WAIT"
			? result("waiting", "WAIT", "NONE", c.cursor)
			: result("fetching", "FETCH_DUE", "FETCH", c.cursor);
	}
	if (state === "committing") {
		if (event === "COMMIT_UNKNOWN") return result("recovering", event, "READ");
		if (event === "COMMIT_OK" || event === "DUPLICATE")
			return result(
				cursor + 1 === grid.count ? "ended" : "waiting",
				event,
				"NONE",
				cursor + 1,
			);
	}
	if (
		event === "LAG_LIMIT" ||
		event === "INVALID_GRID" ||
		event === "ARM_FAILED" ||
		event === "TIMEOUT"
	)
		return stop(event);
	if (
		(state === "fetching" && event === "BATCH_READY") ||
		(state === "applying" && event === "ALL_STAGED") ||
		(state === "fetching" && event === "SOURCE_UNAVAILABLE")
	) {
		const fresh = experimentFreshness(cursor, now);
		if (fresh === "INVALID_GRID" || fresh === "LAG_LIMIT") return stop(fresh);
		if (fresh === "WAIT" || event === "SOURCE_UNAVAILABLE")
			return result(
				"waiting",
				fresh === "WAIT" ? "WAIT" : "SOURCE_UNAVAILABLE",
			);

		const { snapshot, batch, stages } = evidence ?? {};
		if (
			!snapshot ||
			!validExperimentSnapshot(snapshot) ||
			snapshot.control.cursor !== cursor ||
			snapshot.control.state !== "waiting"
		)
			return stop("CONFLICT");
		if (
			!batch ||
			validateExperimentBatch(
				batch,
				experimentClose(cursor)!,
				snapshot.last,
			) !== "BATCH_READY"
		)
			return stop("INVALID_GRID");
		if (state === "fetching") return result("applying", "BATCH_READY", "STAGE");
		const code = stages
			? validateExperimentStages(stages, batch, cursor)
			: "ARM_FAILED";
		return code === "ALL_STAGED"
			? result("committing", code, "COMMIT")
			: stop(code);
	}
	return result(state, "DISABLED");
}
