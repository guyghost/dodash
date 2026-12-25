import type { ReconciliationTrialEvent } from "./paper-stop-reconcile-cloud.types.js";

const at = Date.UTC(2026, 11, 26, 12);
const boot12 = "00000000-0000-4000-8000-000000000012",
	boot13 = "00000000-0000-4000-8000-000000000013",
	boot14 = "00000000-0000-4000-8000-000000000014";
const alarm = (scheduledTime: number) => ({
	scheduledTime,
	isRetry: false,
	retryCount: 0,
});
export const trialEvents = [
	{ type: "RESERVE_12", at, now: at },
	{ type: "STOPPED_12", bootId: boot12, now: at + 10_000 },
	{ type: "RESERVE_13", now: at + 130_000, alarmInfo: alarm(at + 130_000) },
	{
		type: "AUTHORIZE_SETTLEMENT",
		bootId: boot13,
		now: at + 135_000,
		verdict: "MATCH",
	},
	{ type: "SETTLED", bootId: boot13, now: at + 140_000 },
	{ type: "STOPPED_13", now: at + 145_000 },
	{ type: "RESERVE_14", now: at + 265_000, alarmInfo: alarm(at + 265_000) },
	{ type: "SAVE_14", bootId: boot14, now: at + 270_000 },
	{ type: "STOPPED_14", now: at + 275_000 },
] as const satisfies readonly ReconciliationTrialEvent[];
