// P1.5b — observe real A0 allocations, never substitute a trading decision.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { loadParityInput } from "../../../packages/backtest/scripts/parity-input.ts";
import { fingerprint, replayMirror } from "./breakout-arms.mjs";

vi.mock("agents", () => ({ Agent: class {} }));
const allocations = vi.hoisted(() => new Map());
vi.mock("@dodash/allocator", async (importOriginal) => {
	const original = await importOriginal();
	return {
		...original,
		allocateSignals(input) {
			const result = original.allocateSignals(input);
			if (result.ok)
				for (const order of result.value.orders) {
					const key = `${order.productId}:${order.clientOrderId}`;
					if (allocations.has(key)) throw Error("duplicate allocation");
					const signals = input.signals.filter(
						(s) => s.productId === order.productId && s.side === order.side,
					);
					expect(signals.map((s) => s.strategyId).sort()).toEqual(
						order.strategyIds,
					);
					allocations.set(key, {
						strategy: order.strategyIds.join("+"),
						reason: signals
							.map((s) => s.reasonCode)
							.sort()
							.join("+"),
						type: order.type,
						side: order.side,
					});
				}
			return result;
		},
	};
});
function tradesFrom(rows) {
	const parents = new Map(),
		open = new Map(),
		trades = [];
	for (const row of rows) {
		const { productId, positionQuantity, realizedPnl, order, closeAt } = row;
		if (order && row.admission === "APPROVED")
			parents.set(`${productId}:${order.clientOrderId}`, closeAt);
		const fills = row.settlements.filter((s) => s.outcome === "FILLED");
		if (!fills.length) continue;
		expect(fills).toHaveLength(1);
		const [fill] = fills;
		const key = `${productId}:${fill.clientOrderId}`;
		const prior = row.settlements.some(
			(s) => s.outcome === "CANCELLED" && s.reason === "PRIOR_STOP",
		);
		const source = allocations.get(key);
		if (!prior) {
			expect(parents.get(key)).toBe(fill.parentClose);
			expect(source?.strategy).toBeTruthy();
		}
		expect(fill.executedAt).toBeGreaterThan(0);
		const entry = open.get(productId);
		if (!entry) {
			expect(prior).toBe(false);
			expect(Math.abs(positionQuantity)).toBe(fill.quantity);
			expect(source.side).toBe(positionQuantity > 0 ? "BUY" : "SELL");
			open.set(productId, { source, fill, positionQuantity, realizedPnl });
			continue;
		}
		expect(positionQuantity).toBe(0);
		expect(fill.quantity).toBe(entry.fill.quantity);
		const direction = entry.positionQuantity > 0 ? "LONG" : "SHORT";
		const gross = (fill.price - entry.fill.price) * entry.positionQuantity;
		const fees = entry.fill.fee + fill.fee;
		const net = realizedPnl - entry.realizedPnl;
		expect(gross - fees).toBeCloseTo(net, 8);
		const heldMs = fill.executedAt - entry.fill.executedAt;
		expect(heldMs).toBeGreaterThan(0);
		const minutes = heldMs / 60000;
		trades.push({
			productId,
			direction,
			strategy: entry.source.strategy,
			entryAt: entry.fill.executedAt,
			exitAt: fill.executedAt,
			heldMs,
			duration:
				minutes < 15
					? "<15"
					: minutes < 30
						? "15-30"
						: minutes < 60
							? "30-60"
							: ">=60",
			reason: prior ? "PRIOR_STOP" : source.reason,
			path: prior ? "MARKET_PRIOR_STOP" : source.type,
			gross,
			fees,
			net,
		});
		open.delete(productId);
	}
	expect(open.size).toBe(0);
	return trades;
}
function stats(trades) {
	const n = trades.length,
		wins = trades.filter((t) => t.net > 0).length,
		losses = trades.filter((t) => t.net < 0).length;
	const sum = (fn) => trades.reduce((a, t) => a + fn(t), 0);
	const net = sum((t) => t.net),
		loss = sum((t) => Math.max(-t.net, 0));
	return {
		n,
		wins,
		losses,
		winRate: wins / n,
		gross: sum((t) => t.gross),
		fees: sum((t) => t.fees),
		net,
		expectancy: net / n,
		profitFactor: loss ? sum((t) => Math.max(t.net, 0)) / loss : null,
	};
}
function summarize(trades) {
	const report = { total: stats(trades) };
	for (const fields of [
		["productId"],
		["strategy"],
		["duration"],
		["reason"],
		["path"],
		["productId", "strategy"],
		["strategy", "reason"],
		["productId", "reason"],
	]) {
		const groups = Object.groupBy(trades, (t) =>
			fields.map((f) => t[f]).join("/"),
		);
		report[fields.join("/")] = Object.fromEntries(
			Object.entries(groups).map(([key, group]) => [key, stats(group)]),
		);
	}
	return report;
}
test("joint contributors count once and zero losses have no finite profit factor", () => {
	const t = {
		strategy: "a+b",
		productId: "BTC",
		reason: "stop",
		path: "MARKET",
		duration: "<15",
		gross: 2,
		fees: 1,
		net: 1,
	};
	const r = summarize([t, { ...t, net: -2, gross: -1 }]);
	expect(r.strategy["a+b"]).toEqual(r.total);
	expect(r.total).toMatchObject({ profitFactor: 0.5, expectancy: -0.5, n: 2 });
	expect(stats([t]).profitFactor).toBeNull();
});
const output = process.env.PAPER_DIRECTION_REPORT;
test.skipIf(!output)(
	"P1.5b — reconcile every A0 round trip with its parent and actual allocation",
	async () => {
		allocations.clear();
		const ref = JSON.parse(
			readFileSync(
				new URL(
					"../../../docs/analysis/evidence-paper-breakout-comparison-2026-12-19.json",
					import.meta.url,
				),
				"utf8",
			),
		).arms.A0_5M_LIVE;
		const input = await loadParityInput("PORTFOLIO");
		const rows = await replayMirror(input);
		const traceHash = fingerprint(rows);
		expect(traceHash).toBe(ref.traceHashes.replay);
		const trades = tradesFrom(rows);
		const total = stats(trades);
		expect(total.n).toBe(ref.portfolio.closed);
		expect(total.net).toBeCloseTo(ref.portfolio.realized, 8);
		expect(total.fees).toBeCloseTo(ref.portfolio.fees, 8);
		const result = { traceHash, rows: rows.length, total };
		for (const side of ["LONG", "SHORT"])
			result[side] = summarize(trades.filter((t) => t.direction === side));
		expect(result.LONG.total).toMatchObject({ n: 80, wins: 49, losses: 31 });
		expect(result.SHORT.total).toMatchObject({ n: 82, wins: 43, losses: 39 });
		expect(result.SHORT.total.net).toBeCloseTo(-18.996249918942496, 8);
		writeFileSync(
			output,
			`${JSON.stringify({ ...result, trades }, null, 2)}\n`,
			{ flag: "wx" },
		);
	},
	120000,
);
