import { spawnSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	loadParityInput,
	type ParityRun,
} from "../../../packages/backtest/scripts/parity-input.js";
import { runAgent, runAgentRecovery } from "./parity-agent.js";

vi.mock("agents", () => ({ Agent: class {} }));

// Le chargeur vérifie toute l'archive. L'adaptateur ne reçoit que le préfixe.
const hasProlog =
	spawnSync("swipl", ["--version"], { stdio: "ignore" }).status === 0;
describe.skipIf(!hasProlog)("P0.5 interpréteur paper", () => {
	let sample: ParityRun;
	function prefix(input: ParityRun, length: number): ParityRun {
		return {
			...input,
			candles: Object.fromEntries(
				input.products.map((id) => [id, input.candles[id]!.slice(0, length)]),
			),
		};
	}
	beforeAll(async () => {
		sample = prefix(await loadParityInput("PRODUCT"), 400);
	}, 120000);
	it("V1/V2 : échauffement sans ordre, dernier parent réservé sans exécution future", async () => {
		const rows = await runAgent(sample);
		expect(rows).toHaveLength(800);
		const first = rows.find((row) => row.dueAt !== null)!;
		expect(first.order?.type).toBe("LIMIT");
		expect(first.reservation).toBeGreaterThan(0);
		expect(first.dueAt).toBe(first.closeAt + sample.intervalMs);
		expect(first.positionQuantity).toBe(0);
		expect(first.cash).toBe(sample.initialCapital);
		expect(first.grossExposure).toBeNull();
		const cut = sample.candles[first.productId]!.findIndex(
			(c) => c.start === first.closeAt,
		);
		const short = await runAgent(prefix(sample, cut));
		expect(short).toEqual(rows.filter((row) => row.closeAt <= first.closeAt));
	});
	it("V3/V5 : relit les commits SQLite après admission et après fill, sans double règlement", async () => {
		const continuous = await runAgent(sample);
		const recovery = await runAgentRecovery(sample);
		expect(recovery.admissions).toBeGreaterThan(0);
		expect(recovery.commits).toBeGreaterThan(0);
		expect(recovery.rows).toEqual(continuous);
		const filled = continuous
			.flatMap((r) => r.settlements)
			.filter((s) => s.outcome === "FILLED");
		expect(new Set(filled.map((s) => s.clientOrderId)).size).toBe(
			filled.length,
		);
		expect(
			filled.some(
				(s) =>
					s.executedAt === s.parentClose + sample.intervalMs &&
					s.protection !== null,
			),
		).toBe(true);
		for (const fill of filled) {
			const immediate = fill.executedAt === fill.parentClose + 1;
			expect(fill.fee).toBeCloseTo(
				(fill.quantity! * fill.price! * (immediate ? 6 : 1)) / 10000,
				9,
			);
		}
	});
	it("V4 : la réservation est publiée par la machine multi, le refus ne réserve rien", async () => {
		const scope = "PORTFOLIO";
		const multi = await runAgent({ ...sample, scope });
		const first = multi.find((row) => row.reservation > 0)!;
		expect(first.grossExposure).toBe(first.reservation);
		const capped = await runAgent({
			...sample,
			scope,
			portfolioRisk: {
				...sample.portfolioRisk,
				maxGrossExposure: 1,
			} as ParityRun["portfolioRisk"],
		});
		const rejection = capped.find((row) => row.admission === "REJECTED");
		expect(rejection).toMatchObject({
			rejection: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
			reservation: 0,
			dueAt: null,
			grossExposure: 0,
		});
	});
	it("V1 : refuse une fenêtre désalignée et restaure l’horloge", async () => {
		const clock = Date.now;
		const id = sample.products[0]!;
		const snapshots = [...sample.snapshots[id]!];
		snapshots[sample.warmup] = snapshots[sample.warmup + 1]!;
		await expect(
			runAgent({
				...sample,
				snapshots: { ...sample.snapshots, [id]: snapshots },
			}),
		).rejects.toThrow("INPUT");
		expect(Date.now).toBe(clock);
	});
});
