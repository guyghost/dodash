import { expect, it } from "vitest";
import { resolveCloudHoldoutTick } from "./paper-holdout-cloud.js";

it.each([
	[5, "BREAKOUT"],
	[22, "ABC"],
] as const)(
	"V1 — cron UTC du %i janvier 2027, y compris expiration et retard",
	(day, study) => {
		const end = Date.UTC(2027, 0, day);
		const tick = (scheduled: number, now = scheduled) =>
			resolveCloudHoldoutTick(scheduled, now);
		expect(tick(end)).toBe(study);
		expect(tick(end + 59_999)).toBe(study);
		expect(tick(end + 300_000, end + 302_000)).toBe(study);
		expect(
			tick(Date.UTC(2027, 0, day, 15, 55), Date.UTC(2027, 0, day, 16)),
		).toBe(study);
		expect(tick(Date.UTC(2027, 0, day, 16, 55))).toBe(study);
		expect(tick(Date.UTC(2027, 0, day, 17))).toBe("SKIP");
		expect(tick(end, Date.UTC(2027, 0, day + 1))).toBe("SKIP");
		for (const other of [
			Date.UTC(2026, 0, day),
			Date.UTC(2028, 0, day),
			Date.UTC(2027, 1, day),
			end - 300_000,
			end + 299_999,
			end + 60_000,
		])
			expect(tick(other)).toBe("SKIP");
	},
);

it("V1 — refus d'horloge ou d'événement invalide, futur ou d'une autre étude", () => {
	const end = Date.UTC(2027, 0, 5);
	for (const invalid of [NaN, Infinity, -1, 1.2, Number.MAX_SAFE_INTEGER]) {
		expect(resolveCloudHoldoutTick(invalid, end)).toBe("INVALID");
		expect(resolveCloudHoldoutTick(end, invalid)).toBe("INVALID");
	}
	expect(resolveCloudHoldoutTick(end, end - 1)).toBe("INVALID");
	expect(resolveCloudHoldoutTick(end, Date.UTC(2027, 0, 22))).toBe("SKIP");
});
