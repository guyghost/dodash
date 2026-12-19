import {
	ABC_CONTINUOUS,
	resolveContinuousFreshness,
} from "./paper-abc-continuous.js";
import {
	ABC_DASHBOARD,
	DASHBOARD_INITIAL_CURSOR,
} from "./paper-abc-dashboard.js";
import type {
	PaperAbcMonitorCode,
	PaperAbcMonitorContext,
	PaperAbcMonitorEvent,
	PaperAbcMonitorEvidence,
	PaperAbcMonitorHistoryEntry,
} from "./paper-abc-monitor.types.js";

export type * from "./paper-abc-monitor.types.js";

export const ABC_MONITOR = Object.freeze({
	runId: ABC_DASHBOARD.runId,
	initialCursor: DASHBOARD_INITIAL_CURSOR,
	total: ABC_DASHBOARD.count,
});
const { firstClose, intervalMs } = ABC_CONTINUOUS;
const closeAt = (revision: number) =>
	revision === 0 ? null : firstClose + (revision - 1) * intervalMs;

/** Le curseur est un nombre de lots validés, jamais l'index sélectionné sur le graphique. */
export function paperAbcMonitorEvidence(
	cursor: number = ABC_MONITOR.initialCursor,
	simulationId = 1,
): PaperAbcMonitorEvidence {
	return {
		source: "SYNTHETIC",
		runId: ABC_MONITOR.runId,
		version: ABC_DASHBOARD.version,
		simulationId,
		cursor,
		lastClose: closeAt(cursor),
		revisions: { A: cursor, B: cursor, C: cursor },
		state: cursor === ABC_MONITOR.total ? "ended" : "waiting",
	};
}

function valid(
	e: PaperAbcMonitorEvidence,
	now: number,
	previous?: PaperAbcMonitorContext,
) {
	if (
		e?.source !== "SYNTHETIC" ||
		e.version !== ABC_DASHBOARD.version ||
		e.runId !== ABC_MONITOR.runId ||
		!Number.isSafeInteger(e.simulationId) ||
		e.simulationId <= 0 ||
		!Number.isSafeInteger(e.cursor) ||
		e.cursor < 0 ||
		e.cursor > ABC_MONITOR.total ||
		e.lastClose !== closeAt(e.cursor) ||
		!Number.isSafeInteger(now) ||
		now < 0 ||
		now > 8_640_000_000_000_000 ||
		(e.lastClose !== null && e.lastClose > now) ||
		(previous &&
			(previous.simulationId !== e.simulationId ||
				previous.cursor > e.cursor ||
				previous.now > now)) ||
		!e.revisions ||
		Object.keys(e.revisions).length !== 3
	)
		return false;
	const { A, B, C } = e.revisions;
	return (
		[A, B, C].every(
			(n) => Number.isSafeInteger(n) && n >= 0 && n <= e.cursor,
		) &&
		Math.max(A, B, C) === e.cursor &&
		(e.state === "halted" ||
			(e.state === "waiting" && e.cursor < ABC_MONITOR.total) ||
			(e.state === "ended" && e.cursor === ABC_MONITOR.total))
	);
}

const labels = {
	HEALTHY: ["healthy", "info"],
	WAITING: ["waiting", "info"],
	ENDED: ["ended", "info"],
	LATE: ["warning", "warning"],
	LAG_LIMIT: ["critical", "critical"],
	UNSYNCHRONIZED: ["critical", "critical"],
	INVALID_EVIDENCE: ["failed", "critical"],
	HALTED: ["halted", "critical"],
} as const;
function diagnose(
	e: PaperAbcMonitorEvidence,
	now: number,
	common: number,
	nextClose: number | null,
): PaperAbcMonitorCode {
	if (e.state === "halted") return "HALTED";
	if (common !== e.cursor) return "UNSYNCHRONIZED";
	if (nextClose === null) return "ENDED";
	const freshness = resolveContinuousFreshness(
		{ state: "waiting", cursor: e.cursor, stopped: false },
		now,
	);
	if (freshness === "LAG_LIMIT") return "LAG_LIMIT";
	if (now >= nextClose + 300_000) return "LATE";
	return !common || now >= nextClose ? "WAITING" : "HEALTHY";
}

function append(
	history: PaperAbcMonitorContext["history"],
	entry: PaperAbcMonitorHistoryEntry,
) {
	return [...history.slice(-19), entry];
}
function record(
	code: PaperAbcMonitorCode,
	simulationId: number,
	at: number,
	due: number | null,
	previous?: PaperAbcMonitorContext,
): Pick<PaperAbcMonitorContext, "incident" | "history"> {
	const active = previous?.incident;
	const history = previous?.history ?? [];
	if (labels[code][1] === "info") {
		if (!active) return { incident: null, history };
		return {
			incident: null,
			history: append(history, {
				type: "RESOLVED",
				simulationId,
				at,
				key: active.key,
				code: active.code,
			}),
		};
	}
	const family = code === "LATE" || code === "LAG_LIMIT" ? "DELAY" : code;
	const key = `${simulationId}:${family}:${due ?? "-"}`;
	const same = active?.key === key;
	if (same && active.code === code) return { incident: active, history };
	const incident = { key, code, openedAt: same ? active.openedAt : at };
	return {
		incident,
		history: append(history, {
			type: !active ? "OPENED" : same ? "ESCALATED" : "REPLACED",
			simulationId,
			at,
			code,
			key,
			...(active && !same && { previousKey: active.key }),
		}),
	};
}

export function resolvePaperAbcMonitor({
	evidence,
	now,
	previous,
}: {
	evidence: PaperAbcMonitorEvidence;
	now: number;
	previous?: PaperAbcMonitorContext;
}): PaperAbcMonitorContext {
	if (previous && ["failed", "halted", "ended"].includes(previous.status))
		return previous;
	const ok = valid(evidence, now, previous);
	// En cas d'erreur ne jamais afficher la date ou l'identité non validée.
	const observation = ok
		? evidence
		: (previous?.evidence ?? paperAbcMonitorEvidence(0));
	const at = ok ? now : (previous?.now ?? ABC_CONTINUOUS.startAt);
	const {
		cursor,
		simulationId,
		revisions: { A, B, C },
	} = observation;
	const common = Math.min(A, B, C);
	const nextClose =
		ok && observation.state === "waiting"
			? firstClose + cursor * intervalMs
			: null;
	const code = ok
		? diagnose(observation, at, common, nextClose)
		: "INVALID_EVIDENCE";
	const [status, severity] = labels[code];
	return {
		evidence: observation,
		simulationId,
		cursor,
		now: at,
		status,
		code,
		severity,
		comparable: ok && common > 0 && common === cursor,
		lastClose: closeAt(common),
		nextClose,
		delayMs: nextClose === null ? 0 : Math.max(0, at - nextClose),
		...record(code, simulationId, at, nextClose, previous),
	};
}

export function initialPaperAbcMonitor(
	simulationId = 1,
): PaperAbcMonitorContext {
	const evidence = paperAbcMonitorEvidence(
		ABC_MONITOR.initialCursor,
		simulationId,
	);
	return resolvePaperAbcMonitor({
		evidence,
		now: evidence.lastClose! + 60_000,
	});
}

export function canSimulate(
	context: PaperAbcMonitorContext,
	type: PaperAbcMonitorEvent["type"],
): boolean {
	if (type === "RESET_DEMO") return true;
	if (context.status === "failed" || context.status === "halted") return false;
	if (context.status === "ended") return type === "RESTART_DEMO";
	switch (type) {
		case "LOAD_DEMO":
		case "SIMULATE_STOP":
			return true;
		case "SIMULATE_DELAY":
			return context.comparable && context.delayMs < 300_000;
		case "SIMULATE_MISSED_WAKE":
			return context.comparable && context.delayMs < 900_000;
		case "SIMULATE_DESYNC":
			return context.comparable;
		case "RESTORE_SYNC":
			return context.status !== "healthy";
		default:
			return false;
	}
}

export function availablePaperAbcMonitorEvents(
	context: PaperAbcMonitorContext,
) {
	const controls = [
		"SIMULATE_DELAY",
		"SIMULATE_MISSED_WAKE",
		"SIMULATE_DESYNC",
		"SIMULATE_STOP",
		"RESTORE_SYNC",
		"RESET_DEMO",
		"RESTART_DEMO",
	] as const;
	return controls.filter((type) => canSimulate(context, type));
}

export function advancePaperAbcMonitor(
	previous: PaperAbcMonitorContext,
	event: PaperAbcMonitorEvent,
): PaperAbcMonitorContext {
	if (!canSimulate(previous, event.type)) return previous;
	const { evidence, cursor, simulationId, now, nextClose } = previous;
	switch (event.type) {
		case "RESET_DEMO":
		case "RESTART_DEMO": {
			const fresh = initialPaperAbcMonitor(simulationId + 1);
			return {
				...fresh,
				history: append(previous.history, {
					type: event.type === "RESET_DEMO" ? "RESET" : "RESTARTED",
					at: now,
					simulationId,
					code: previous.code,
					key: previous.incident?.key ?? null,
				}),
			};
		}
		case "LOAD_DEMO":
			return resolvePaperAbcMonitor({
				previous,
				evidence: event.evidence ?? evidence,
				now: event.now ?? now,
			});
		case "SIMULATE_DELAY":
		case "SIMULATE_MISSED_WAKE":
			return resolvePaperAbcMonitor({
				previous,
				evidence,
				now: nextClose! + (event.type === "SIMULATE_DELAY" ? 300_000 : 900_000),
			});
		case "SIMULATE_STOP":
			return resolvePaperAbcMonitor({
				previous,
				now,
				evidence: { ...evidence, state: "halted" },
			});
		case "SIMULATE_DESYNC":
			return resolvePaperAbcMonitor({
				previous,
				now,
				evidence: {
					...evidence,
					revisions: { ...evidence.revisions, C: cursor - 1 },
				},
			});
		case "RESTORE_SYNC": {
			// La réserve ne contient que les lots déjà clos à l'heure simulée.
			const available = Math.min(
				ABC_MONITOR.total,
				Math.floor((now - firstClose) / intervalMs) + 1,
			);
			return resolvePaperAbcMonitor({
				previous,
				now,
				evidence: paperAbcMonitorEvidence(
					Math.max(cursor, available),
					simulationId,
				),
			});
		}
	}
}
