import { describe, expect, it } from "vitest";
import fixture from "../apps/dashboard/src/abc/demo.json" with { type: "json" };
import {
	ABC_DASHBOARD,
	DASHBOARD_INITIAL_CURSOR,
	type DashboardBatch,
	type DashboardData,
	type DashboardInput,
	type DashboardStage,
	dashboardStage,
	resolvePaperAbcDashboard,
} from "./paper-abc-dashboard.js";
import type { ParityRow } from "./paper-replay-parity.types.js";

// Generated via the real book; only the public JSON is used by this test.
const data = fixture as unknown as DashboardData;
function sample(cursor = 3): DashboardInput {
	return structuredClone({
		manifest: data.manifest,
		batches: data.batches.slice(0, cursor),
		cursor,
	});
}
function ready(input: DashboardInput) {
	const result = resolvePaperAbcDashboard(input);
	if (result.status !== "READY") throw Error(result.status);
	return result.view;
}
const at = (input: DashboardInput, n: number, arm = "A") =>
	input.batches[n - 1]!.stages.find((s) => s.arm === arm)!;

describe("P1.7d V1 — C2 public trace", () => {
	it("whitelists public row fields and never forwards internal books or diagnostic metadata", () => {
		const input = sample();
		for (const n of [1, 2, 3]) {
			const stage = at(input, n, "B");
			const next = { ...stage, pockets: { private: true } };
			const decisions: ParityRow[] = stage.decisions.map((row) => ({
				...row,
				closeAt: stage.closeAt,
				grossExposure: 0,
				cash: 0,
				dailyPnl: 0,
				rejection: null,
				lastTradeAt: null,
				protection: null,
				order: row.order && {
					...row.order,
					type: row.dueAt === null ? "MARKET" : "LIMIT",
					limitPrice: null,
				},
				signals: row.signals.map((s) => ({
					...s,
					confidence: 0,
					suggestedSize: 0,
					reasonCode: "INTERNAL",
				})),
				settlements: row.settlements.map((s) => ({
					...s,
					reason: null,
					executedAt: null,
					protection: null,
				})),
			}));
			const omitted = stage.omitted.map((o) => ({
				...o,
				strategyIds: [o.strategyId],
			}));
			const result = { next, decisions, omitted };
			expect(dashboardStage("B", stage.marketHash, result)).toEqual(stage);
			expect(() => dashboardStage("A", stage.marketHash, result)).toThrow(
				"INVALID",
			);
		}
	});
	it("keeps 12 decisions per close, five pending entries, five passive fills and five settled exits distinct", () => {
		const first = ready(sample(1)),
			second = ready(sample(2)),
			third = ready(sample());
		for (const b of data.batches.slice(0, 3))
			expect(b.stages.flatMap((s) => s.decisions)).toHaveLength(12);
		for (const [arm, entries] of [
			["A", 3],
			["B", 1],
			["C", 1],
		] as const) {
			expect(first.arms[arm]).toMatchObject({
				capital: 40000,
				pending: entries,
				open: 0,
				fills: 0,
				fees: 0,
				pnl: 0,
				closed: 0,
				winRate: null,
				winRateReason: "NO_CLOSED",
				profitFactor: null,
				profitFactorReason: "NO_CLOSED",
			});
			expect(first.arms[arm].reservation).toBeGreaterThan(0);
			expect(second.arms[arm]).toMatchObject({
				pending: 0,
				open: entries,
				fills: entries,
				realized: 0,
				slippage: 0,
			});
			expect(third.arms[arm]).toMatchObject({
				pending: 0,
				open: 0,
				fills: entries * 2,
				closed: entries,
				wins: 0,
				winRate: 0,
				profitFactor: 0,
			});
		}
		expect(third.proposals).toHaveLength(4);
		expect(third.arms.A.omitted).toBe(0);
		expect(
			third.proposals.every(
				(o) =>
					o.side === "SELL" &&
					o.strategyId === "breakout" &&
					o.arm !== "A" &&
					o.closeAt === first.closeAt,
			),
		).toBe(true);
		expect(
			first.arms.B.strategies.find((s) => s.strategyId === "breakout"),
		).toMatchObject({ sell: 2, buy: 1, hold: 1, omitted: 2 });
		expect(third.coincidentBC).toBe(true);
		expect(third.arms.B.deltaVsA).toBe(
			third.arms.B.capital - third.arms.A.capital,
		);
	});
	it("reconciles signed long/short marks, initial peak, fill fees and buy/sell slippage without double deduction", () => {
		const second = ready(sample(2)).arms.A;
		const [eth, sol] = second.products.slice(1, 3);
		expect(eth!.positionQuantity).toBeLessThan(0);
		expect(sol!.positionQuantity).toBeGreaterThan(0);
		expect(second.pnl).toBeCloseTo(second.unrealized, 8);
		expect(second.fees).toBe(0.26353084181229935);
		const third = ready(sample()).arms.A;
		expect(third.fees).toBe(1.8562035383569189);
		expect(third.slippage).toBe(0.5308524413042159);
		expect(third.realized).toBeCloseTo(third.pnl, 8);
		expect(third.pnl).toBe(-49.68956507170515);
		expect(third.maxDrawdown).toBe(1 - third.capital / 40000);
		const detached = sample();
		at(detached, 3).decisions[1]!.settlements[0]!.clientOrderId = "unmatched";
		expect(ready(detached).arms.A.slippage).toBeNull();
	});
	it("counts a neutral exit in the denominator and reports no loss denominator separately", () => {
		const input = sample();
		const parent = at(input, 2).decisions[2]!;
		const exit = at(input, 3).decisions[2]!;
		const fill = exit.settlements[0]!;
		fill.price = parent.averagePrice;
		fill.fee = 0;
		exit.equity = 10000;
		exit.realizedPnl = 0;
		const product = ready(input).arms.A.products[2]!;
		expect(product).toMatchObject({
			closed: 1,
			wins: 0,
			winRate: 0,
			profitFactor: null,
			profitFactorReason: "NO_LOSSES",
		});
	});
	it("counts a risk refusal, never a fill or an omitted short", () => {
		const input = sample(1);
		const decision = at(input, 1).decisions[2]!;
		decision.admission = "REJECTED";
		decision.reservation = 0;
		decision.dueAt = null;
		expect(ready(input).arms.A).toMatchObject({
			rejected: 1,
			omitted: 0,
			pending: 2,
			fills: 0,
			fees: 0,
		});
	});
});

describe("P1.7d V2 — common prefix and invalid observations", () => {
	it("projects 96 of 144, without leaking future proposals, costs, strategy counts or divergence", () => {
		expect(data.manifest).toEqual(ABC_DASHBOARD);
		expect(data.batches).toHaveLength(144);
		for (const cursor of [3, DASHBOARD_INITIAL_CURSOR, 144]) {
			const view = ready({ ...data, cursor });
			expect(view).toEqual(ready(sample(cursor)));
			expect(view.curve).toHaveLength(cursor);
			expect(view.curve.at(-1)?.closeAt).toBe(view.closeAt);
			expect(view.proposals.every((p) => p.closeAt <= view.closeAt)).toBe(true);
			expect(JSON.parse(JSON.stringify(view))).toEqual(view);
			for (const arm of Object.values(view.arms)) {
				expect(arm.products.reduce((sum, p) => sum + p.capital, 0)).toBe(
					arm.capital,
				);
				expect(arm.products.reduce((sum, p) => sum + p.pnl, 0)).toBeCloseTo(
					arm.pnl,
					8,
				);
				expect(arm.pnl).toBeCloseTo(arm.realized + arm.unrealized, 8);
				expect(
					arm.products.filter((p) => p.productId === "BTC-USD"),
				).toHaveLength(1);
				expect(arm.capital).toBe(view.curve.at(-1)![arm.arm]);
			}
		}
		expect(ready({ ...data, cursor: 96 }).coincidentBC).toBe(false);
		expect(ready({ ...sample(), stopped: true })).toEqual({
			...ready(sample()),
			stopped: true,
		});
	});
	it("never compares a missing or lagging arm, even when inspecting an earlier common close", () => {
		expect(resolvePaperAbcDashboard(sample(0))).toEqual({ status: "EMPTY" });
		const input = sample();
		input.cursor = 1;
		at(input, 3).revision--;
		expect(resolvePaperAbcDashboard(input)).toEqual({
			status: "UNSYNCHRONIZED",
		});
		input.batches[2]!.stages = input.batches[2]!.stages.slice(1);
		expect(resolvePaperAbcDashboard(input)).toEqual({
			status: "UNSYNCHRONIZED",
		});
	});
	const invalid: Array<
		[
			string,
			(
				input: DashboardInput,
				stage: DashboardStage,
				batch: DashboardBatch,
			) => void,
		]
	> = [
		[
			"source",
			(i) => {
				i.manifest.source = "LIVE";
			},
		],
		[
			"version",
			(i) => {
				i.manifest.version = "v0";
			},
		],
		[
			"config",
			(i) => {
				i.manifest.configHashes = { ...i.manifest.configHashes, A: "other" };
			},
		],
		[
			"cursor",
			(i) => {
				i.cursor = 1.5;
			},
		],
		[
			"run",
			(_, s) => {
				s.runId = "other";
			},
		],
		[
			"revision",
			(_, s) => {
				s.revision++;
			},
		],
		[
			"market",
			(_, s) => {
				s.marketHash = "a".repeat(64);
			},
		],
		[
			"arm hash",
			(_, s) => {
				s.configHash = "other";
			},
		],
		[
			"hole",
			(i) => {
				i.batches = [i.batches[0]!, i.batches[2]!];
				i.cursor = 2;
			},
		],
		[
			"duplicate",
			(_, s, b) => {
				b.stages = [...b.stages, s];
			},
		],
		[
			"close",
			(_, s) => {
				s.closeAt++;
			},
		],
		[
			"duplicate asset",
			(_, s) => {
				s.decisions[2]!.productId = "BTC-USD";
			},
		],
		[
			"NaN",
			(_, s) => {
				s.decisions[2]!.equity = NaN;
			},
		],
		[
			"fee",
			(_, s) => {
				s.decisions[2]!.settlements[0]!.fee = Infinity;
			},
		],
		[
			"accounting",
			(_, s) => {
				s.decisions[1]!.realizedPnl += 1;
			},
		],
		[
			"missing fill",
			(_, s) => {
				s.decisions[2]!.settlements = [];
			},
		],
		[
			"forged omission",
			(_, s) => {
				s.omitted = data.batches[0]!.stages[1]!.omitted;
			},
		],
	];
	it.each(invalid)("rejects %s with no numeric output", (_, mutate) => {
		const input = sample();
		mutate(input, at(input, 3), input.batches[2]!);
		expect(resolvePaperAbcDashboard(input)).toEqual({ status: "INVALID" });
	});
});
