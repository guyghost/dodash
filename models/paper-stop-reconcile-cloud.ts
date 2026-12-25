import { resolveContainerDayTick } from "./paper-stop-container.js";
import type {
	ReconciliationTrialEvent as Event,
	ReconciliationTrialState as State,
} from "./paper-stop-reconcile-cloud.types.js";
import { isRestoreBootId } from "./paper-stop-restore.js";
import {
	RESTORE_DELAY_MS,
	resolveRestoreAlarm,
} from "./paper-stop-restore-wake.js";

const minute = 60_000;
const processLimit = 5 * minute;
const trialLimit = 25 * minute;
export function resolveReconciliationTick(
	configured: unknown,
	scheduledTime: number,
	now: number,
) {
	const day =
		typeof configured === "string" &&
		Number(configured) >= Date.UTC(2026, 11, 26)
			? 26
			: 25;
	return resolveContainerDayTick(day, configured, scheduledTime, now);
}
export function resolveReconciliationWake(
	configured: unknown,
	state: State,
	alarmInfo: unknown,
	now: number,
) {
	const at = typeof configured === "string" ? Number(configured) : NaN;
	if (resolveReconciliationTick(configured, at, at) !== "ADMIT")
		return "DISARMED";
	const stop = state?.lastAt;
	if (
		stop == null ||
		!Number.isSafeInteger(stop) ||
		state.at !== at ||
		state.startedAt !== null ||
		!isRestoreBootId(state.boot12) ||
		state.boot14 !== null
	)
		return "INVALID_STATE";
	// Chaque arrêt inclut au plus une minute d'admission et moins de cinq minutes de calcul.
	if (state.status === "waiting13") {
		if (
			state.code !== "WAITING_13" ||
			state.boot13 !== null ||
			stop < at ||
			stop >= at + minute + processLimit
		)
			return "INVALID_STATE";
	} else if (state.status === "waiting14") {
		if (
			state.code !== "WAITING_14" ||
			!isRestoreBootId(state.boot13) ||
			state.boot13 === state.boot12 ||
			stop < at + RESTORE_DELAY_MS ||
			stop >= at + RESTORE_DELAY_MS + 2 * (minute + processLimit)
		)
			return "INVALID_STATE";
	} else return "INVALID_STATE";
	if (now >= at + trialLimit) return "OUTSIDE_WINDOW";
	return resolveRestoreAlarm(stop, alarmInfo, now);
}
export function initialReconciliationTrial(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		at: null,
		lastAt: null,
		startedAt: null,
		boot12: null,
		boot13: null,
		boot14: null,
	});
}
// La coquille rejoue les preuves P2.1k/m/n avant de livrer chaque confirmation.
// Aucun accusé de réception tardif ne peut servir de nouvelle réservation.
const sequence: Readonly<Partial<Record<State["status"], Event["type"]>>> = {
	idle: "RESERVE_12",
	running12: "STOPPED_12",
	waiting13: "RESERVE_13",
	running13: "AUTHORIZE_SETTLEMENT",
	settling: "SETTLED",
	saved13: "STOPPED_13",
	waiting14: "RESERVE_14",
	running14: "SAVE_14",
	saved14: "STOPPED_14",
};
const order = Object.values(sequence);
export function resolveReconciliationTrial(state: State, event: Event): State {
	const { status, at, startedAt, lastAt } = state;
	if (status === "failed" || status === "ended" || status === "halted")
		return state;
	const { type, now } = event;
	function move(
		status: State["status"],
		code: State["code"],
		patch: Partial<State> = {},
	): State {
		return Object.freeze({ ...state, ...patch, status, code, lastAt: now });
	}
	function fail(code: State["code"]) {
		return move("failed", code);
	}
	if (type === "RESERVE_12") {
		if (
			status !== "idle" ||
			!Number.isSafeInteger(event.at) ||
			resolveReconciliationTick(String(event.at), event.at, now) !== "ADMIT"
		)
			return state;
		return move("running12", "RESERVED_12", { at: event.at, startedAt: now });
	}
	if (type === "RESERVE_13" || type === "RESERVE_14") {
		if (
			sequence[status] !== type ||
			resolveReconciliationWake(String(at), state, event.alarmInfo, now) !==
				"ADMIT"
		)
			return state;
		return type === "RESERVE_13"
			? move("running13", "RESERVED_13", { startedAt: now })
			: move("running14", "RESERVED_14", { startedAt: now });
	}
	const index = order.indexOf(type);
	if (index >= 0 && index < order.indexOf(sequence[status]!)) return state;
	if (!Number.isSafeInteger(now) || now < (lastAt ?? 0))
		return Object.freeze({ ...state, status: "failed", code: "INVALID_TIME" });
	if (type === "HALT") return move("halted", "HALTED");
	if (type === "FAIL") return fail("FAIL");
	if (
		sequence[status] !== type ||
		at === null ||
		startedAt === null ||
		lastAt === null
	)
		return fail("INVALID_SEQUENCE");
	if (now >= at + trialLimit || now >= startedAt + processLimit)
		return fail("EXPIRED");
	switch (type) {
		case "STOPPED_12":
			return isRestoreBootId(event.bootId)
				? move("waiting13", "WAITING_13", {
						startedAt: null,
						boot12: event.bootId,
					})
				: fail("INVALID_BOOT");
		case "AUTHORIZE_SETTLEMENT":
			if (!isRestoreBootId(event.bootId) || event.bootId === state.boot12)
				return fail("INVALID_BOOT");
			if (event.verdict !== "MATCH")
				return fail(
					event.verdict === "NO_OVERLAP" ? "NO_OVERLAP" : "INVALID_TRACE",
				);
			return move("settling", "AUTHORIZED", { boot13: event.bootId });
		case "SETTLED":
			return event.bootId === state.boot13
				? move("saved13", "SAVED_13")
				: fail("INVALID_BOOT");
		case "STOPPED_13":
			return move("waiting14", "WAITING_14", { startedAt: null });
		case "SAVE_14":
			return isRestoreBootId(event.bootId) &&
				event.bootId !== state.boot12 &&
				event.bootId !== state.boot13
				? move("saved14", "SAVED_14", { boot14: event.bootId })
				: fail("INVALID_BOOT");
		case "STOPPED_14":
			return move("ended", "MATCH", { startedAt: null });
		default:
			return fail("INVALID_SEQUENCE");
	}
}
