import { describe, expect, it } from "vitest";
import {
	ABC_ENDURANCE_NO_ALLOWANCES as exhausted,
	ABC_ENDURANCE_PAID_RATES as rates,
	estimatePaperAbcEndurance as estimate,
	summarizePaperAbcEndurance as summarize,
	type EnduranceSample,
	type EnduranceCoverage,
} from "./paper-abc-endurance.metrics.js";

const plan = {
	rates,
	allowances: exhausted,
	workerRequests: 160,
	rowsRead: 1_000_000,
	logBytes: 100_000_000,
	retentionMonths: 12,
};
function series() {
	const samples: EnduranceSample[] = [];
	const coverage: EnduranceCoverage = {
		version: "v1",
		commits: 144,
		decisions: 1728,
		snapshots: 580,
		parity: true,
		recovery: true,
		pause: true,
		stop: true,
		cleanup: true,
		unexpectedErrors: 0,
		indexesIncluded: true,
		remotePeakBytes: 32_000_000,
		retentionMonths: 1,
		elapsedMs: 900_000,
	};
	function add(revision: number, kind: EnduranceSample["kind"]) {
		const normal = kind === "NOMINAL";
		samples.push({
			version: "v1",
			invocation: `run-${samples.length}`,
			revision,
			kind,
			workerCpuMs: 10,
			doCpuMs: normal ? 2000 : 5000,
			doDurationMs: normal ? 3000 : 6000,
			clientMs: normal ? 4000 : 7000,
			rowsRead: normal ? 80 : 100,
			rowsWritten: normal ? 25 : 40,
			logBytes: 1000,
			dbBytes: 500_000 + (revision - 1) * 20_000,
			rowBytes: 100_000,
			stateBytes: 300_000,
		});
	}
	for (let i = 1; i <= 144; i++) {
		if (i === 48) add(i, "INCIDENT");
		add(i, i === 1 ? "INITIAL" : i === 96 ? "INCIDENT" : "NOMINAL");
	}
	add(144, "CONTROL");
	add(144, "CONTROL");
	return { rates, allowances: exhausted, coverage, samples };
}

describe("P1.7f V3 — conservative F2 marginal cost", () => {
	it("includes Worker CPU, logs, DO, SQL/index writes and a year of decimal GB-months", () => {
		const { verdict, cost, usage } = estimate(plan);
		expect(verdict).toBe("PASS");
		expect(usage).toMatchObject({
			workerCpuMs: 3_200_000,
			doRequests: 152,
			rowsWritten: 25_000,
		});
		expect(usage?.storageGbMonths).toBeCloseTo(
			((16 * 1024 ** 2) / 1e9) * 12,
			12,
		);
		expect(usage?.doGbSeconds).toBeCloseTo(3600 * 0.128, 12);
		expect(cost?.byUnit.logBytes).toBeCloseTo(0.035, 12);
		expect(cost?.usd).toBeCloseTo(
			(160 * 0.3) / 1e6 +
				3.2 * 0.02 +
				0.035 +
				(152 * 0.15) / 1e6 +
				(460.8 * 12.5) / 1e6 +
				0.001 +
				0.025 +
				((0.2 * 16 * 1024 ** 2) / 1e9) * 12,
			12,
		);
		expect(cost?.usd).toBe(cost?.grossUsd);
	});
	it("applies only the remaining shared quota in each unit; missing is not free", () => {
		const full = estimate(plan);
		const allowances = {
			...full.usage!,
			rowsWritten: 1000,
			workerRequests: 500,
		};
		const result = estimate({ ...plan, allowances });
		expect(result.cost?.usd).toBeCloseTo(0.024, 12);
		expect(result.cost?.grossUsd).toBe(full.cost?.grossUsd);
		for (const overrides of [
			{ allowances: {} },
			{ rates: { ...rates, workerCpuMs: NaN } },
			{ workerRequests: 144 },
			{ retentionMonths: 0 },
		])
			expect(estimate({ ...plan, ...overrides })).toMatchObject({
				verdict: "INCOMPLETE",
				cost: null,
			});
		expect(estimate({ ...plan, logBytes: 3_000_000_000 }).verdict).toBe("FAIL");
	});
});

describe("P1.7f V3 — measured capacity is distinct from parity", () => {
	it("uses upper ranks, separates controls and incidents and compares first/last 32 nominal samples", () => {
		const input = series();
		const nominal = input.samples.filter((s) => s.kind === "NOMINAL");
		for (const [i, s] of nominal.entries()) s.workerCpuMs = i + 1;
		const { verdict, metrics } = summarize(input);
		expect(verdict).toBe("PASS");
		expect(metrics.nominal.workerCpuMs).toEqual({
			count: 142,
			median: 71,
			p95: 135,
			p99: 141,
			max: 142,
		});
		expect(metrics.first32.workerCpuMs.max).toBe(32);
		expect(metrics.last32.workerCpuMs.median).toBe(126);
		expect(metrics).toMatchObject({
			initial: { count: 1 },
			incidents: { count: 2 },
			controls: { count: 2 },
			repetitions: 1,
		});
		expect(input.samples.filter((s) => s.kind === "NOMINAL")).toEqual(nominal);
	});
	it("projects a single startup, observed growth and late-block sensitivity without billing DO CPU twice", () => {
		const input = series();
		for (const s of input.samples)
			if (s.revision > 112) s.dbBytes! += (s.revision - 112) * 10_000;
		const projection = summarize(input).projection!;
		expect(projection.observed.dbBytes).toBe(
			Math.ceil(500_000 + (8063 * (143 * 20_000 + 32 * 10_000)) / 143),
		);
		expect(projection.last32.bytesPerBatch).toBe(30_000);
		expect(projection.observed.hibernating.usage).toMatchObject({
			workerCpuMs: 8064 * 10,
			rowsRead: 100 + 8063 * 80,
			rowsWritten: 40 + 8063 * 25,
		});
		expect(projection.observed.hibernating.usage.doGbSeconds).toBe(
			(6 + 8063 * 3) * 0.128,
		);
		expect(projection.observed.alwaysAwake.usage.doGbSeconds).toBe(
			28 * 86400 * 0.128,
		);
		expect(
			projection.observed.alwaysAwake.cost?.byUnit.doGbSeconds,
		).toBeCloseTo(3.87072, 8);
		expect(projection.f2.alwaysAwake.usage.doGbSeconds).toBeCloseTo(
			900 * 0.128,
			10,
		);
		expect(projection.f2.hibernating.usage.rowsWritten).toBe(142 * 25 + 5 * 40);
	});
	it("does not infer remote memory, index coverage, missing CPU or version identity from other samples", () => {
		const input = series();
		input.coverage.remotePeakBytes = null;
		expect(summarize(input)).toMatchObject({
			verdict: "INCOMPLETE",
			metrics: { remotePeakBytes: null, parity: true },
			missing: ["remotePeakBytes"],
		});
		input.coverage.indexesIncluded = false;
		input.samples[10]!.workerCpuMs = null;
		input.samples[31]!.version = "v2";
		const result = summarize(input);
		expect(result.missing).toEqual(
			expect.arrayContaining(["indexesIncluded", "workerCpuMs", "identity"]),
		);
		expect(result.metrics.nominal.workerCpuMs.count).toBe(141);
		expect(result.projection).toBeNull();
		const partial = series();
		partial.samples.splice(47, 1);
		expect(summarize(partial).missing).toContain("series");
	});
	it.each(["doDurationMs", "doCpuMs"] as const)(
		"fails at nominal p95 threshold %s, not one rank below",
		(field) => {
			const input = series();
			const nominal = input.samples.filter((s) => s.kind === "NOMINAL");
			for (const sample of nominal.slice(-7))
				sample[field] = field === "doCpuMs" ? 10_000 : 15_000;
			expect(summarize(input).verdict).toBe("PASS");
			nominal.at(-8)![field] = nominal.at(-1)![field]!;
			expect(summarize(input).verdict).toBe("FAIL");
		},
	);
	it("does not let missing state sizes hide billing overruns or absent log volume become free", () => {
		const input = series();
		input.samples[0]!.logBytes = null;
		const partial = summarize(input);
		expect(partial.verdict).toBe("INCOMPLETE");
		expect(partial.projection?.f2.alwaysAwake.cost).toBeNull();
		input.samples[0]!.logBytes = 3_000_000_000;
		input.samples[0]!.stateBytes = null;
		expect(summarize(input)).toMatchObject({
			verdict: "FAIL",
			failures: ["budget"],
			missing: ["stateBytes"],
		});
	});
	it("FAIL outranks missing telemetry at individual, cumulative and proof limits", () => {
		const input = series();
		input.coverage.remotePeakBytes = null;
		const first = input.samples[0]!;
		for (const change of [
			{ workerCpuMs: 20_000 },
			{ doCpuMs: 20_000 },
			{ clientMs: 30_000 },
			{ dbBytes: 16 * 1024 ** 2 },
			{ rowBytes: 1_950_000 },
			{ rowsWritten: 25_000 - (142 * 25 + 4 * 40) },
		]) {
			expect(
				summarize({
					...input,
					samples: [{ ...first, ...change }, ...input.samples.slice(1)],
				}).verdict,
			).toBe("FAIL");
		}
		for (const change of [
			{ cleanup: false },
			{ parity: false },
			{ unexpectedErrors: 1 },
			{ elapsedMs: 2_700_001 },
		])
			expect(
				summarize({ ...input, coverage: { ...input.coverage, ...change } })
					.verdict,
			).toBe("FAIL");
	});
});
