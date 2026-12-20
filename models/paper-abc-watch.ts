import { ABC_REHEARSAL_ID } from "./paper-abc-activation.proofs.js";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import {
	ABC_EXPERIMENT,
	ABC_EXPERIMENT_LOCAL_ID,
} from "./paper-abc-experiment.calendar.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";
import type {
	WatchEvidence,
	WatchIncidentCode,
	WatchRun,
	WatchSnapshot,
} from "./paper-abc-watch.types.js";

export type * from "./paper-abc-watch.types.js";

// Only the explicitly registered identity selects a calendar. Never take dates
// from the evidence or authorize the experiment's non-local run ID.
const calendars = [
	[ABC_CONTINUOUS.runId, ABC_CONTINUOUS],
	[ABC_REHEARSAL_ID, ABC_PILOT],
	[ABC_EXPERIMENT_LOCAL_ID, ABC_EXPERIMENT],
] as const;
function approvedCalendar(run: WatchRun) {
	if (run?.approved !== true || run.private !== true) return;
	return calendars.find(
		([id, calendar]) =>
			run.runId === id &&
			run.version === calendar.version &&
			run.mode === calendar.mode,
	)?.[1];
}
const terminal = (s: WatchSnapshot) =>
	s.state === "failed" || s.state === "halted" || s.state === "ended";
const quiet = (s: WatchSnapshot): WatchSnapshot =>
	s.effect === "NONE" ? s : { ...s, effect: "NONE" };

export function initialPaperAbcWatch(): WatchSnapshot {
	return {
		state: "idle",
		code: "DISABLED",
		incident: null,
		effect: "NONE",
		now: 0,
		cursor: 0,
		sequence: 0,
	};
}

export function enablePaperAbcWatch(
	expectedRun: WatchRun | null,
	previous: WatchSnapshot,
): WatchSnapshot {
	if (terminal(previous)) return quiet(previous);
	if (expectedRun === null)
		return { ...previous, state: "idle", code: "DISABLED", effect: "NONE" };
	if (!approvedCalendar(expectedRun))
		return {
			...previous,
			state: "failed",
			code: "INVALID_CONFIG",
			effect: "NONE",
		};
	return previous.state === "idle"
		? { ...previous, state: "waiting", code: "WAITING", effect: "NONE" }
		: quiet(previous);
}

export function resetPaperAbcWatch(previous: WatchSnapshot): WatchSnapshot {
	if (previous.state !== "failed" && previous.state !== "halted")
		return quiet(previous);
	// Le RESET n'est pas une résolution. Garder les bornes et le compteur durable.
	return {
		...previous,
		state: "idle",
		code: "DISABLED",
		effect: "NONE",
		incident: null,
	};
}

export function failPaperAbcWatch(previous: WatchSnapshot): WatchSnapshot {
	return { ...previous, state: "failed", code: "WRITE_FAILED", effect: "NONE" };
}

const severity = {
	LATE: "warning",
	LAG_LIMIT: "critical",
	UNSYNCHRONIZED: "critical",
	UNAVAILABLE: "critical",
	STOPPED: "halted",
	ENGINE_FAILED: "failed",
	INVALID_EVIDENCE: "failed",
} as const;

function alert(
	runId: string,
	previous: WatchSnapshot,
	code: WatchIncidentCode,
	now: number,
	cursor = previous.cursor,
): WatchSnapshot {
	const family = code === "LATE" || code === "LAG_LIMIT" ? "DELAY" : code;
	const active = previous.incident;
	if (active?.family === family) {
		const escalation = active.code === "LATE" && code === "LAG_LIMIT";
		return {
			...previous,
			state: severity[code],
			code,
			now,
			cursor,
			incident: active.code === code ? active : { ...active, code },
			effect: escalation ? "ESCALATED" : "NONE",
		};
	}
	const sequence = previous.sequence + 1;
	return {
		state: severity[code],
		code,
		now,
		cursor,
		sequence,
		incident: {
			id: `${runId}:${family}:${sequence}`,
			family,
			code,
			openedAt: now,
			cursor,
		},
		effect: active ? "REPLACED" : "INCIDENT_OPENED",
	};
}

function coherent(
	expectedRun: WatchRun,
	{
		firstClose,
		intervalMs,
		count,
	}: Pick<typeof ABC_CONTINUOUS, "firstClose" | "intervalMs" | "count">,
	e: Exclude<WatchEvidence, string | null>,
	previous: WatchSnapshot,
	now: number,
) {
	if (
		e?.runId !== expectedRun.runId ||
		e.version !== expectedRun.version ||
		!e.control ||
		!e.revisions
	)
		return false;
	const { cursor, state, stopped } = e.control;
	const { A, B, C } = e.revisions;
	const revision = (n: number) =>
		Number.isSafeInteger(n) && n >= 0 && n <= count;
	return (
		revision(cursor) &&
		cursor >= previous.cursor &&
		e.lastClose ===
			(cursor === 0 ? null : firstClose + (cursor - 1) * intervalMs) &&
		(e.lastClose === null || e.lastClose <= now) &&
		Object.keys(e.revisions).length === 3 &&
		[A, B, C].every(revision) &&
		stopped === (state === "failed" || state === "halted") &&
		(state === "waiting" ||
			state === "ended" ||
			state === "halted" ||
			state === "failed") &&
		(state === "ended") === (cursor === count)
	);
}

export function resolvePaperAbcWatch({
	expectedRun,
	previous,
	evidence,
	now,
}: {
	expectedRun: WatchRun;
	previous: WatchSnapshot;
	evidence: WatchEvidence;
	now: number;
}): WatchSnapshot {
	if (terminal(previous) || previous.state === "idle") return quiet(previous);
	const calendar = approvedCalendar(expectedRun);
	if (!calendar) return enablePaperAbcWatch(expectedRun, previous);
	if (
		!Number.isSafeInteger(now) ||
		now < previous.now ||
		now > 8_640_000_000_000_000
	)
		return alert(expectedRun.runId, previous, "INVALID_EVIDENCE", previous.now);
	if (evidence === "UNAVAILABLE")
		return alert(expectedRun.runId, previous, "UNAVAILABLE", now);
	if (!evidence || !coherent(expectedRun, calendar, evidence, previous, now))
		return alert(expectedRun.runId, previous, "INVALID_EVIDENCE", now);
	const { control, revisions } = evidence;
	const { cursor, state, stopped } = control;
	if (state === "failed")
		return alert(expectedRun.runId, previous, "ENGINE_FAILED", now, cursor);
	if (stopped || state === "halted")
		return alert(expectedRun.runId, previous, "STOPPED", now, cursor);
	if (
		revisions.A !== cursor ||
		revisions.B !== cursor ||
		revisions.C !== cursor
	)
		return alert(expectedRun.runId, previous, "UNSYNCHRONIZED", now, cursor);
	if (state !== "ended") {
		const expectedClose = calendar.firstClose + cursor * calendar.intervalMs;
		if (now >= expectedClose + 900_000)
			return alert(expectedRun.runId, previous, "LAG_LIMIT", now, cursor);
		if (now >= expectedClose + 300_000)
			return alert(expectedRun.runId, previous, "LATE", now, cursor);
		// La disponibilité du lecteur ne prouve pas une nouvelle transaction.
		if (previous.incident && cursor === previous.cursor)
			return alert(
				expectedRun.runId,
				previous,
				previous.incident.code,
				now,
				cursor,
			);
	}
	const complete = state === "ended";
	return {
		now,
		cursor,
		sequence: previous.sequence,
		incident: null,
		effect: previous.incident ? "RESOLVED" : "NONE",
		state: complete ? "ended" : cursor === 0 ? "waiting" : "healthy",
		code: complete ? "COMPLETE" : cursor === 0 ? "WAITING" : "ON_TIME",
	};
}
