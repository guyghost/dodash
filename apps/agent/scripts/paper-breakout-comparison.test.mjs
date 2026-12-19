// Descriptive A0 rerun only (models/paper-optimization-campaign.md, §2–4).
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import { compareBreakoutArms } from "./breakout-arms.mjs";
import { stats } from "./breakout-stats.mjs";

vi.mock("agents", () => ({ Agent: class {} }));
const output = process.env.PAPER_BREAKOUT_REPORT;
test("A0 metrics use net round trips, including flat trades and marked drawdown", () => {
	const bars = [100, 90, 98, 95, 98, 103, 104].map((close, i) => ({
		start: i * 300000,
		close,
	}));
	const input = {
		warmup: 1,
		initialCapital: 100,
		intervalMs: 300000,
		candles: { X: bars },
		broker: { feeBps: 0, slippageBps: 0 },
	};
	const rows = bars.slice(1).map(({ start, close }, i) => ({
		productId: "X",
		closeAt: start + 300000,
		equity: close,
		positionQuantity: i % 2 === 0 ? 1 : 0,
		realizedPnl: [0, -2, -2, -2, -2, 4][i],
		dueAt: null,
		settlements: [
			{
				outcome: "FILLED",
				quantity: 1,
				fee: 0.5,
				price: close,
				parentClose: start,
			},
		],
	}));
	const result = stats(input, rows, ["X"]);
	expect(result).toMatchObject({
		closed: 3,
		wins: 1,
		pnl: 4,
		fees: 3,
		profitFactor: 3,
		winRate: 1 / 3,
		expectancy: 4 / 3,
	});
	expect(result.maxDrawdown).toBeCloseTo(0.1, 10);
	expect(() => stats(input, rows.slice(0, 3), ["X"])).toThrow();
});

test.skipIf(!output)(
	"P1.1 — A0 with and without breakout, synchronized paper mirror",
	async () => {
		const baseline = JSON.parse(
			readFileSync(
				new URL(
					"../../../docs/analysis/evidence-paper-replay-prior-stop-2026-12-19/PORTFOLIO-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK-STOP_FIRST.json",
					import.meta.url,
				),
				"utf8",
			),
		);
		const input = await loadParityInput("PORTFOLIO");
		expect(input.datasetHash).toBe(baseline.manifest.datasetHash);
		expect(input.configHash).toBe(baseline.manifest.configHash);
		const arms = await compareBreakoutArms(input, baseline);
		writeFileSync(
			output,
			`${JSON.stringify(
				{ scope: "DESCRIPTIVE_ONLY", reference: baseline.manifest, arms },
				null,
				2,
			)}\n`,
			{ flag: "wx" },
		);
	},
	300000,
);
