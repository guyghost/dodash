import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const root = new URL("../../packages/backtest/", import.meta.url).href;
const hook = registerHooks({
	resolve(s, c, next) {
		return next(
			c.parentURL?.startsWith(root) && s.startsWith(".") && s.endsWith(".js")
				? s.slice(0, -3) + ".ts"
				: s,
			c,
		);
	},
});
const { ABC_PROTOCOL, resolvePaperStopOvershoot } = await import(
	"../../models/dist/index.js"
);
const { replayAbcEconomic } = await import(
	"../../packages/backtest/scripts/parity-replay.ts"
);
hook.deregister();
const { input, rows } = await replayAbcEconomic(
	"C",
	ABC_PROTOCOL.arms.C.configHash,
);
const base = JSON.parse(
	readFileSync("docs/analysis/evidence-paper-asset-entry-2026-12-20.json"),
);
const c = base.arms.C,
	h = createHash("sha256");
for (const row of rows) h.update(JSON.stringify(row) + "\n");
const trace = h.digest("hex");
assert.equal(trace, c.traceHashes.replay);
assert.equal(input.datasetHash, base.reference.datasetHash);
assert.equal(rows.length, 19196);
const read = (k) =>
	JSON.parse(readFileSync(`docs/analysis/evidence-paper-${k}-2026-12-20.json`));
const audit = read("risk-allocation-audit"),
	exits = read("exit-cost");
for (const a of [audit, exits]) assert.equal(a.trace, trace);
const sum = (a) => a.reduce((s, v) => s + v, 0),
	near = (a, b) => assert(Math.abs(a - b) < 1e-7);
const stops = [];
for (const e of exits.exits.filter((x) => x.reason === "PAPER_STOP_LOSS")) {
	const t = c.trades.find((x) => x.key === e.key),
		a = audit.trades.find((x) => x.key === e.key);
	const at = e.at - 1,
		b = input.candles[e.id].find((x) => x.start === at - input.intervalMs);
	const r = rows.find((x) => x.productId === e.id && x.closeAt === b.start);
	const f = rows
		.find((x) => x.productId === e.id && x.closeAt === at)
		.settlements.find((x) => x.executedAt === e.at);
	assert.equal(e.type, "MARKET");
	assert.equal(r.protection.enteredAt, t.entryAt);
	assert(t.entryAt <= b.start);
	const stop = r.protection.stopLossPrice,
		q = t.positionQuantity,
		s = Math.sign(q),
		size = Math.abs(q);
	near(r.positionQuantity, q);
	near(b.close, f.referencePrice);
	near(f.price, t.exitPrice);
	near(f.quantity, size);
	near(f.price, b.close * (1 - s * 0.0002));
	near(f.fee, size * f.price * 0.0006);
	const move = q * (stop - b.close),
		slip = q * (b.close - f.price),
		base = q * (stop - t.entryPrice);
	near(base - move - slip - f.fee - t.entryFee, e.net);
	stops.push({
		key: e.key,
		id: e.id,
		side: e.side,
		entryAt: t.entryAt,
		entry: t.entryPrice,
		quantity: size,
		budget: a.budget,
		stop,
		bar: b,
		exitAt: e.at,
		fill: f.price,
		touched: s * (stop - (s > 0 ? b.low : b.high)) >= 0,
		gap: s * (stop - b.open) > 0,
		base,
		move,
		slip,
		entryFee: t.entryFee,
		exitFee: f.fee,
		net: e.net,
	});
}
assert.equal(stops.length, 35);
assert.equal(new Set(stops.map((x) => x.key)).size, 35);
assert.equal(stops.filter((x) => x.touched).length, 33);
assert.equal(c.trades.length, 113);
near(sum(c.trades.map((t) => t.pnl)), c.portfolio.pnl);
const modes = ["C", "TRIGGER", "STRESS", "EXTREME"];
for (const t of stops) {
	const result = resolvePaperStopOvershoot(t);
	assert.equal(result.kind, t.touched ? "TOUCHED" : "UNCHANGED");
	t.scenarios = {};
	for (const mode of modes) {
		const price = result.prices[mode],
			fee = t.quantity * price * 0.0006;
		const net =
			(t.side === "LONG" ? 1 : -1) * t.quantity * (price - t.entry) -
			t.entryFee -
			fee;
		if (mode === "C" || !t.touched) {
			near(price, t.fill);
			near(fee, t.exitFee);
			near(net, t.net);
		}
		t.scenarios[mode] = { price, fee, net, delta: net - t.net };
	}
}
const episodes = Object.entries(Object.groupBy(stops, (t) => t.exitAt)).filter(
	([, ts]) => ts.length > 1,
);
assert.deepEqual(episodes.map(([, ts]) => ts.length).sort(), [2, 2, 3]);
const summary = {};
for (const mode of modes) {
	const group = (ts) => sum(ts.map((t) => t.scenarios[mode].net));
	const delta = (ts) => sum(ts.map((t) => t.scenarios[mode].delta));
	const days = Object.groupBy(stops, (t) =>
		new Date(t.bar.start).toISOString().slice(0, 10),
	);
	const dayDelta = Object.fromEntries(
		Object.entries(days).map(([d, ts]) => [d, delta(ts)]),
	);
	const best = Math.max(0, ...Object.values(dayDelta));
	summary[mode] = {
		portfolio: c.portfolio.pnl + delta(stops),
		stopNet: group(stops),
		delta: delta(stops),
		worst: Math.min(...stops.map((t) => t.scenarios[mode].net)),
		overBudget: stops.filter((t) => -t.scenarios[mode].net > t.budget).length,
		byProduct: Object.fromEntries(
			input.products.map((id) => [id, delta(stops.filter((t) => t.id === id))]),
		),
		episodes: Object.fromEntries(
			episodes.map(([at, ts]) => [
				new Date(Number(at)).toISOString(),
				group(ts),
			]),
		),
		dayDelta,
		withoutBest: delta(stops) - best,
	};
}
console.log(
	JSON.stringify(
		{ trace, datasetHash: input.datasetHash, summary, stops },
		null,
		2,
	),
);
