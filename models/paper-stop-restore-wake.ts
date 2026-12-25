import { resolveContainerDayTick } from "./paper-stop-container.js";
import { resolvePaperStopRestore } from "./paper-stop-restore.js";
import type { PaperStopRestoreState } from "./paper-stop-restore.types.js";

export const RESTORE_DELAY_MS = 120_000;

export function resolveRestoreTick(
	configured: unknown,
	scheduledTime: number,
	now: number,
) {
	return resolveContainerDayTick(24, configured, scheduledTime, now);
}

// Le journal lie RESERVE_12 à T ; lastAt est l'arrêt confirmé STOPPED_12.
export function resolveRestoreWake(
	configured: unknown,
	state: PaperStopRestoreState,
	alarmInfo: unknown,
	now: number,
) {
	return resolveRestoreDayWake(24, configured, state, alarmInfo, now);
}

export function resolveRestoreDayWake(
	day: 24 | 25,
	configured: unknown,
	state: PaperStopRestoreState,
	alarmInfo: unknown,
	now: number,
) {
	const at = typeof configured === "string" ? Number(configured) : NaN;
	if (
		(day !== 24 && day !== 25) ||
		resolveContainerDayTick(day, configured, at, at) !== "ADMIT"
	)
		return "DISARMED";
	const stoppedAt = state?.lastAt;
	if (
		state?.status !== "offline" ||
		state.code !== "OFFLINE" ||
		stoppedAt === null ||
		!Number.isSafeInteger(stoppedAt) ||
		stoppedAt < at ||
		stoppedAt >= at + 360_000 ||
		resolvePaperStopRestore(state, { type: "RECOVER", now: stoppedAt })
			.status !== "offline"
	)
		return "INVALID_STATE";
	return resolveRestoreAlarm(stoppedAt, alarmInfo, now);
}

export function resolveRestoreAlarm(
	stoppedAt: number,
	alarmInfo: unknown,
	now: number,
) {
	const due = stoppedAt + RESTORE_DELAY_MS;
	if (
		!alarmInfo ||
		typeof alarmInfo !== "object" ||
		Array.isArray(alarmInfo) ||
		!("scheduledTime" in alarmInfo) ||
		alarmInfo.scheduledTime !== due ||
		!("isRetry" in alarmInfo) ||
		typeof alarmInfo.isRetry !== "boolean" ||
		!("retryCount" in alarmInfo) ||
		typeof alarmInfo.retryCount !== "number" ||
		!Number.isSafeInteger(alarmInfo.retryCount) ||
		alarmInfo.retryCount < 0
	)
		return "WRONG_ALARM";
	if (alarmInfo.isRetry || alarmInfo.retryCount !== 0) return "RETRY";
	if (!Number.isSafeInteger(now) || now < due || now >= due + 60_000)
		return "OUTSIDE_WINDOW";
	return "ADMIT";
}
