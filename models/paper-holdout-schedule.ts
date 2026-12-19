import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import type {
	PaperHoldoutControl,
	PaperHoldoutInspection,
	PaperHoldoutScheduleInput,
	PaperHoldoutStudy,
} from "./paper-holdout-schedule.types.js";

export type * from "./paper-holdout-schedule.types.js";

const digest = (value: unknown): value is string =>
	typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

export function isPaperHoldoutControl(
	value: unknown,
): value is PaperHoldoutControl {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).length !== 2 ||
		!("state" in value) ||
		!("sha256" in value)
	)
		return false;
	switch (value.state) {
		case "COMPLETE":
			return digest(value.sha256);
		case "EXPIRED":
			return value.sha256 === null;
		case "WAITING": // RESET conserve une éventuelle empreinte confirmée.
		case "FAILED":
		case "HALTED":
			return value.sha256 === null || digest(value.sha256);
		default:
			return false;
	}
}

type Decision = PaperHoldoutControl["state"] | "INSPECT" | "CAPTURE";

export function resolvePaperHoldoutSchedule({
	study,
	now,
	archive,
	control,
}: {
	study: PaperHoldoutStudy;
	now: number;
	archive: PaperHoldoutInspection | null;
	control: PaperHoldoutControl;
}): Decision {
	if (
		(study !== "BREAKOUT" && study !== "ABC") ||
		!isPaperHoldoutControl(control) ||
		!Number.isSafeInteger(now) ||
		now < 0 ||
		now > 8_640_000_000_000_000
	)
		return "FAILED";
	if (control.state === "FAILED" || control.state === "HALTED")
		return control.state;
	const grid = study === "ABC" ? ABC_HOLDOUT : BREAKOUT_HOLDOUT;
	if (now < grid.endAt) return "WAITING";
	if (archive === null) return "INSPECT";
	if (archive.type === "ARCHIVE_VALID") {
		return digest(archive.sha256) &&
			(control.sha256 === null || control.sha256 === archive.sha256)
			? "COMPLETE"
			: "FAILED";
	}
	if (archive.type !== "ARCHIVE_ABSENT" || control.sha256 !== null)
		return "FAILED";
	const limit =
		grid.endAt + (5_000 - grid.warmup - grid.count) * grid.intervalMs;
	return now >= limit || control.state === "EXPIRED" ? "EXPIRED" : "CAPTURE";
}

export function resolvePaperHoldoutCommand({
	study,
	event,
	control,
}: PaperHoldoutScheduleInput) {
	if (
		(study !== "BREAKOUT" && study !== "ABC") ||
		!isPaperHoldoutControl(control)
	)
		return "FAILED";
	if (event === "TICK") return "TICK";
	if (event === "STOP") return control.state === "FAILED" ? "FAILED" : "HALTED";
	if (event !== "RESET") return "FAILED";
	return control.state === "FAILED" || control.state === "HALTED"
		? "WAITING"
		: control.state;
}
