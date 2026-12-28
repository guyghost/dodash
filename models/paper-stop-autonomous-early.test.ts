import { describe, expect, it } from "vitest";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import { autonomousCalendar } from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly as plan } from "./paper-stop-autonomous-early.js";
import { STOP_DAY } from "./paper-stop-day.js";

const first = Date.UTC(2026, 11, 28, 22),
	last = Date.UTC(2027, 0, 2, 22);
const day = 86400000;
function calendar(at: number) {
	const p = plan(at, []);
	if (p === "BLOCKED") throw Error("BLOCKED");
	return p;
}
describe("P2.1z10 V1 — single UTC slot", () => {
	it("freezes the full identity at the earliest durable acknowledgement", () => {
		const p = calendar(first);
		expect(Object.isFrozen(p)).toBe(true);
		expect(p).toEqual({
			run: "PAPER-C-EARLY-20261230-v1",
			qualifiedAt: first,
			startAt: Date.UTC(2026, 11, 30),
			endAt: Date.UTC(2026, 11, 31),
			archiveStart: Date.UTC(2026, 11, 29, 7, 20),
			firstDueAt: Date.UTC(2026, 11, 30, 0, 6),
			lastDueAt: Date.UTC(2026, 11, 31, 0, 1),
			leaseUntil: Date.UTC(2026, 11, 31, 0, 15),
		});
	});
	it("rounds only after the inclusive two-hour threshold including year rollover", () => {
		for (let threshold = first + day; threshold <= last; threshold += day) {
			const midnight = threshold + 7200000;
			expect(calendar(threshold - 1).startAt).toBe(midnight);
			expect(calendar(threshold).startAt).toBe(midnight);
			if (threshold < last)
				expect(calendar(threshold + 1).startAt).toBe(midnight + day);
		}
		expect(calendar(Date.UTC(2026, 11, 30, 22) + 1).run).toBe(
			"PAPER-C-EARLY-20270101-v1",
		);
		expect(calendar(last)).toMatchObject({
			run: "PAPER-C-EARLY-20270103-v1",
			leaseUntil: Date.UTC(2027, 0, 4, 0, 15),
		});
		for (const at of [
			first - 1,
			last + 1,
			last + day,
			last - 0.5,
			NaN,
			Infinity,
		])
			expect(plan(at, [])).toBe("BLOCKED");
	});
	it("blocks inclusive boundaries, malformed reservations and even a repeated holdout without fallback", () => {
		const { archiveStart, leaseUntil } = calendar(first);
		const point = (t: number) => ({ archiveStart: t, lastDueAt: t });
		for (const conflict of [
			point(archiveStart),
			point(leaseUntil),
			point(NaN),
			{ archiveStart, lastDueAt: archiveStart - 1 },
			{
				archiveStart: BREAKOUT_HOLDOUT.startAt,
				lastDueAt: BREAKOUT_HOLDOUT.endAt,
			},
		])
			expect(plan(first, [conflict])).toBe("BLOCKED");
		expect(
			plan(first, [point(archiveStart - 1), point(leaseUntil + 1)]),
		).toEqual(calendar(first));
		expect(plan(first, new Array(1))).toBe("BLOCKED");
	});
	it("does not open an early slot to any historical protocol or move STOP_DAY", () => {
		const { startAt } = calendar(last);
		expect(autonomousCalendar("EARLY", startAt, [], last)).toBe(true);
		expect(autonomousCalendar("EARLY", startAt + day, [], last)).toBe(false);
		for (const mode of ["DAY", "CONTINUOUS"] as const)
			expect(autonomousCalendar(mode, startAt)).toBe(false);
		expect(STOP_DAY.startAt).toBe(Date.UTC(2027, 0, 31));
		expect(autonomousCalendar("DAY", STOP_DAY.startAt)).toBe(true);
		expect(autonomousCalendar("EARLY", STOP_DAY.startAt, [], first)).toBe(
			false,
		);
	});
});
