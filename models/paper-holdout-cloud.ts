import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import type { PaperHoldoutStudy } from "./paper-holdout-schedule.js";

const validClock = (time: number) =>
	Number.isSafeInteger(time) && time >= 0 && time <= 8_640_000_000_000_000;

// Le cron se répète chaque année. Les deux clôtures UTC figent aussi l'année.
export function resolveCloudHoldoutTick(
	scheduledTime: number,
	now: number,
): PaperHoldoutStudy | "SKIP" | "INVALID" {
	if (!validClock(scheduledTime) || !validClock(now) || scheduledTime > now)
		return "INVALID";
	const hour = 3_600_000;
	for (const [study, grid] of [
		["BREAKOUT", BREAKOUT_HOLDOUT],
		["ABC", ABC_HOLDOUT],
	] as const) {
		const elapsed = scheduledTime - grid.endAt;
		if (
			elapsed >= 0 &&
			elapsed < 17 * hour &&
			// A cron expression selects a UTC minute, not a specific millisecond.
			Math.floor(elapsed / 60_000) % 5 === 0 &&
			now < grid.endAt + 24 * hour
		)
			// À partir de 16 h, P1.6a peut encore constater l'expiration hors ligne.
			return study;
	}
	return "SKIP";
}
