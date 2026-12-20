import { describe, expect, it } from "vitest";
import {
	experimentDailyReport,
	type ExperimentArmStats,
	type ExperimentReportStats,
} from "./paper-abc-experiment.report.js";

function prefix(day: number): ExperimentReportStats {
	const row = (
		arm: ExperimentArmStats["arm"],
		net: number,
	): ExperimentArmStats => ({
		arm,
		revision: day * 288,
		closeAt: Date.UTC(2027, 0, 23 + day),
		capital: 40_000 + net,
		realized: 0,
		unrealized: net,
		fees: 1,
		maxDrawdown: 0.01,
		closed: 0,
		wins: 0,
		open: 2,
		pending: 3,
	});
	return {
		A: row("A", day * day),
		B: row("B", -2 * day),
		C: row("C", day * 3),
	};
}
const input = (day: number) => ({
	day,
	cursor: 288 * day,
	current: prefix(day),
	previous: day === 1 ? null : prefix(day - 1),
});

describe("P1.9d V3 — UTC daily reports", () => {
	it("pins all seven midnight prefixes and carries open positions and pending orders through the last close", () => {
		const sums = { A: 0, B: 0, C: 0 };
		for (let day = 1; day <= 7; day++) {
			const request = input(day);
			const cursor = 288 * day;
			expect(experimentDailyReport({ day, cursor: cursor - 1 })).toEqual({
				status: "INCOMPLETE",
			});
			const report = experimentDailyReport(request);
			if (report.status !== "REPORT_READY") throw new Error(report.status);
			expect(report).toMatchObject({
				day,
				cursor,
				closeAt: Date.UTC(2027, 0, 23 + day),
			});
			expect(experimentDailyReport({ ...request, cursor: 2016 })).toEqual(
				report,
			);
			expect(request).toEqual(input(day));
			for (const arm of ["A", "B", "C"] as const) {
				const result = report.arms[arm];
				sums[arm] += result.dailyNet;
				expect(result).toMatchObject({
					open: 2,
					pending: 3,
					closed: 0,
					winRate: null,
					fees: 1,
					cumulativeNet: sums[arm],
				});
				expect(sums[arm]).toBe(request.current[arm].capital - 40_000);
			}
		}
		expect(sums).toEqual({ A: 49, B: -14, C: 21 });
	});
	it("reports net equity changes without charging accumulated fees again, and signed arm differences", () => {
		const request = input(2);
		Object.assign(request.current.A, {
			realized: 7,
			unrealized: -3,
			fees: 3,
			closed: 2,
			wins: 1,
		});
		expect(experimentDailyReport(request)).toMatchObject({
			status: "REPORT_READY",
			arms: {
				A: {
					capital: 40_004,
					realized: 7,
					unrealized: -3,
					dailyNet: 3,
					cumulativeNet: 4,
					fees: 3,
					maxDrawdown: 0.01,
					closed: 2,
					wins: 1,
					winRate: 0.5,
				},
			},
			deltas: {
				"B-A": { dailyNet: -5, cumulativeNet: -8 },
				"C-B": { dailyNet: 5, cumulativeNet: 10 },
				"C-A": { dailyNet: 0, cumulativeNet: 2 },
			},
		});
	});
	it("rejects invalid days, cursors and missing or extraneous boundaries", () => {
		for (const day of [0, -1, 1.5, 8, NaN])
			expect(experimentDailyReport({ day, cursor: 2016 })).toEqual({
				status: "INVALID",
			});
		for (const cursor of [-1, 2017, 288.5, Infinity])
			expect(experimentDailyReport({ ...input(1), cursor })).toEqual({
				status: "INVALID",
			});
		for (const request of [
			{ day: 1, cursor: 288 },
			{ ...input(1), previous: prefix(1) },
			{ ...input(2), previous: null },
			{ ...input(2), current: prefix(3), cursor: 864 },
			{ ...input(3), previous: prefix(1) },
		])
			expect(experimentDailyReport(request)).toEqual({ status: "INVALID" });
	});
	it("rejects a single divergent or malformed arm in either prefix", () => {
		const invalid: Partial<ExperimentArmStats>[] = [
			{ arm: "C" },
			{ revision: 287 },
			{ closeAt: Date.UTC(2027, 0, 24, 0, 5) },
			{ capital: NaN },
			{ realized: Infinity },
			{ unrealized: 22 },
			{ fees: -1 },
			{ maxDrawdown: 0 },
			{ maxDrawdown: 1.1 },
			{ open: 0 },
			{ pending: 5 },
			{ pending: 0.5 },
			{ closed: 1153 },
			{ wins: 1 },
			{ closed: 1, wins: 1 },
			{ closed: 1, wins: 0, realized: 1, unrealized: -3 },
		];
		for (const patch of invalid) {
			const current = prefix(1);
			Object.assign(current.B, patch);
			expect(experimentDailyReport({ ...input(1), current })).toEqual({
				status: "INVALID",
			});
			expect(experimentDailyReport({ ...input(2), previous: current })).toEqual(
				{ status: "INVALID" },
			);
		}
	});
	it("rejects cumulative counters that cannot follow the previous day", () => {
		const previous = prefix(1);
		Object.assign(previous.C, { closed: 3, wins: 2 });
		for (const patch of [
			{ closed: 2 },
			{ wins: 1 },
			{ wins: 3 },
			{ fees: 0.5 },
			{ maxDrawdown: 0.005 },
			{ open: 1 },
			{ realized: 1, unrealized: 5 },
		]) {
			const current = prefix(2);
			Object.assign(current.C, { closed: 3, wins: 2 }, patch);
			expect(experimentDailyReport({ ...input(2), current, previous })).toEqual(
				{ status: "INVALID" },
			);
		}
	});
});
