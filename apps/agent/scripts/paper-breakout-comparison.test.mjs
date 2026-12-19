// Descriptive A0 rerun only (models/paper-optimization-campaign.md, §2–4).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { comparePaperReplayParity, projectSharpe } from "@dodash/models";
import { createStrategyRegistry } from "@dodash/strategies";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import { runReplay } from "../../../packages/backtest/scripts/parity-replay.ts";
import { runAgent } from "./parity-agent.ts";

vi.mock("agents", () => ({ Agent: class {} }));
const output = process.env.PAPER_BREAKOUT_REPORT;
const digest = (s) => createHash("sha256").update(s).digest("hex");
const fingerprint = (rows) =>
	digest(rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
const sum = (a) => a.reduce((x, y) => x + y, 0);

// A0 opens from flat and closes in full. Fail rather than silently attribute
// a partial exit, a reversal or a still-open trade to a completed round trip.
function stats(input, rows, products) {
	const { warmup, initialCapital, intervalMs, candles, broker } = input;
	const capital = initialCapital * products.length;
	const anchor = candles[products[0]][warmup - 1].start + intervalMs;
	const curve = [{ at: anchor, equity: capital }];
	const cost = (1 + broker.feeBps / 10000) * (1 + broker.slippageBps / 10000);
	const book = new Map(
		products.map((id) => [id, { positionQuantity: 0, realizedPnl: 0 }]),
	);
	const results = [];
	let peak = capital,
		maxDrawdown = 0,
		fees = 0,
		turnover = 0,
		exposure = 0,
		entries = 0,
		filled = 0,
		expired = 0,
		cancelled = 0;
	for (let i = 0; i < rows.length; i += products.length) {
		const at = curve.at(-1).at + intervalMs;
		let equity = 0;
		for (const [j, id] of products.entries()) {
			const r = rows[i + j];
			if (r.productId !== id || r.closeAt !== at) throw Error("GRID");
			const prev = book.get(id);
			const fills = r.settlements.filter((s) => s.outcome === "FILLED");
			if (
				fills.length > 1 ||
				(r.dueAt !== null && i + products.length === rows.length)
			)
				throw Error("UNSUPPORTED_SETTLEMENT");
			if (fills.length) {
				const [f] = fills;
				fees += f.fee;
				turnover += f.price * f.quantity;
				if (prev.positionQuantity === 0) {
					expect(Math.abs(r.positionQuantity)).toBeCloseTo(f.quantity, 9);
					entries++;
				} else {
					expect(r.positionQuantity).toBe(0);
					expect(f.quantity).toBeCloseTo(Math.abs(prev.positionQuantity), 9);
					results.push(r.realizedPnl - prev.realizedPnl);
				}
			}
			for (const s of r.settlements) {
				if (s.outcome === "EXPIRED") expired++;
				else if (s.outcome === "CANCELLED") cancelled++;
				else if (s.parentClose < at) filled++;
			}
			equity += r.equity;
			exposure +=
				Math.abs(r.positionQuantity) *
				candles[id][warmup + curve.length - 1].close;
			book.set(id, r);
		}
		curve.push({ at, equity });
		peak = Math.max(peak, equity);
		maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
	}
	for (const r of book.values()) expect(r.positionQuantity).toBe(0);
	expect(entries).toBe(results.length);
	const pnl = curve.at(-1).equity - capital;
	expect(sum(results)).toBeCloseTo(pnl, 7);
	const wins = results.filter((x) => x > 0),
		loss = -sum(results.filter((x) => x < 0));
	const limits = filled + expired + cancelled;
	const buyHoldPnl = sum(
		products.map(
			(id) =>
				initialCapital *
				(candles[id].at(-1).close / (candles[id][warmup - 1].close * cost) - 1),
		),
	);
	return {
		capital,
		pnl,
		totalReturn: pnl / capital,
		realized: sum(results),
		unrealized: 0,
		fees,
		closed: results.length,
		wins: wins.length,
		winRate: entries ? wins.length / entries : null,
		expectancy: entries ? pnl / entries : null,
		profitFactor: loss ? sum(wins) / loss : null,
		maxDrawdown,
		turnover: turnover / capital,
		meanGrossExposure: exposure / (curve.length - 1) / capital,
		limits: {
			filled,
			expired,
			cancelled,
			fillRate: limits ? filled / limits : null,
			expiryRate: limits ? expired / limits : null,
			cancelRate: limits ? cancelled / limits : null,
		},
		sharpe: projectSharpe(curve, { kind: "CALENDAR_365", intervalMs }),
		buyHoldPnl,
	};
}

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
	const rows = bars
		.slice(1)
		.map(({ start, close }, i) => ({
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
		expect(input.strategies.ids).toEqual([
			"breakout",
			"ema-cross",
			"rsi-reversion",
		]);
		const subset = createStrategyRegistry(
			input.strategies.ids
				.filter((id) => id !== "breakout")
				.map((id) => input.strategies.get(id)),
		);
		if (!subset.ok) throw Error(subset.error.code);
		const arms = {};
		for (const [name, strategies] of [
			["A0_5M_LIVE", input.strategies],
			["A0_5M_NO_BRK", subset.value],
		]) {
			const configHash =
				strategies === input.strategies
					? input.configHash
					: digest(
							JSON.stringify({
								base: input.configHash,
								strategyIds: strategies.ids,
							}),
						);
			const arm = { ...input, strategies, configHash };
			const manifest = { ...baseline.manifest, configHash };
			const agent = await runAgent(arm);
			const replay = await runReplay(
				arm,
				"PAPER_WAKE",
				"SETTLEMENT_CLOSE",
				"PREVIOUS_MARK",
				"STOP_FIRST",
			);
			const trace = (rows, version) => ({
				rows,
				manifest,
				orchestration: "SYNCHRONIZED",
				version,
			});
			const result = comparePaperReplayParity({
				manifest,
				agent: trace(agent, baseline.versions.agent),
				replay: trace(replay, baseline.versions.replay),
			});
			expect(result.status, JSON.stringify(result.first)).toBe("MATCH");
			expect(result.compared).toBe(19196);
			const traceHashes = {
				agent: fingerprint(agent),
				replay: fingerprint(replay),
			};
			if (strategies === input.strategies)
				expect(traceHashes).toEqual(baseline.traceHashes);
			for (const rows of [agent, replay])
				expect(
					[
						...new Set(rows.flatMap((r) => r.signals.map((s) => s.strategyId))),
					].sort(),
				).toEqual(strategies.ids);
			const portfolio = stats(arm, replay, input.products);
			expect(portfolio.pnl).toBeCloseTo(result.agent.pnl, 7);
			expect(portfolio.fees).toBeCloseTo(result.agent.fees, 7);
			expect(portfolio.closed * 2).toBe(result.agent.filled);
			const byProduct = Object.fromEntries(
				input.products.map((id) => [
					id,
					stats(
						arm,
						replay.filter((r) => r.productId === id),
						[id],
					),
				]),
			);
			expect(sum(Object.values(byProduct).map((x) => x.pnl))).toBeCloseTo(
				portfolio.pnl,
				7,
			);
			arms[name] = {
				ids: strategies.ids,
				configHash,
				traceHashes,
				parity: result.status,
				compared: result.compared,
				orders: result.agent,
				portfolio,
				byProduct,
			};
		}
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
