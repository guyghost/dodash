import { fork } from "node:child_process";
import { once } from "node:events";
import { createClientOrderId } from "@dodash/domain";
import {
	ABC_PROTOCOL,
	continuousBatch,
	multiProductPortfolioMachine,
	STOP_DAY,
} from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { createActor } from "xstate";
import { createAutonomousEngine } from "./paper-stop-autonomous-engine.mjs";
import {
	autonomousBook,
	autonomousCandles,
} from "./paper-stop-autonomous-fixture.mjs";
import { autonomousBatch } from "./paper-stop-autonomous-market.mjs";

import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

it("V2: a detached parent cannot leave the candidate process or its Tau workers running", async () => {
	const child = fork(
		new URL("./paper-stop-autonomous-engine-worker.mjs", import.meta.url),
		[],
		{
			execArgv: ["--no-experimental-fetch"],
			env: {},
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "advanced",
		},
	);
	onTestFinished(() => {
		if (child.exitCode === null && child.signalCode === null)
			child.kill("SIGKILL");
	});
	// With a parent-initiated IPC disconnect Node reports exit, not close.
	const closed = once(child, "exit");
	const reply = once(child, "message");
	child.send({ kind: "CANDIDATE", id: 1, quotes: [], batch: series(1)[0] });
	const [message] = await reply;
	expect(message.result.book.revision).toBe(1);
	child.disconnect();
	expect(await closed).toEqual([1, null]);
}, 60000);
function run() {
	const engine = createAutonomousEngine();
	onTestFinished(() => engine.close());
	return engine;
}
function quote(book, id, slotAt, cross = true) {
	const p = book.pockets[id];
	const raw = autonomousBook(
		{
			productId: id,
			stop: p.protection.stopLossPrice,
			quantity: p.portfolio.positionQuantity,
		},
		slotAt,
		cross,
	);
	return {
		productId: id,
		slotAt,
		sentAt: slotAt + 5,
		receivedAt: slotAt + 20,
		raw,
	};
}
// Independent counterfactual reservations exercise the broker only. This
// modified book never enters the engine or obtains a guarded native step.
function reservation(book, id, side, quantity) {
	const p = book.pockets[id],
		start = p.closeAt - 300000;
	const decisionId = `${p.runId}:decision:${start}`;
	const key = createClientOrderId(
		"parity",
		`${p.runId}:${start}`,
		decisionId,
		0,
	);
	p.pending = {
		productId: id,
		side,
		quantity,
		type: "LIMIT",
		limitPrice: p.previousMark.price,
		clientOrderId: key.value,
		decisionId,
		strategyIds: ["probe"],
	};
	if (side === "BUY") book.exposure[id] += quantity * p.previousMark.price;
}
function admits(book, amount) {
	const { products, portfolioRisk: limits } = ABC_PROTOCOL;
	const actor = createActor(multiProductPortfolioMachine, {
		input: { products, limits },
	}).start();
	try {
		actor.send({ type: "PORTFOLIO_STARTED" });
		for (const productId of products)
			actor.send({
				type: "PRODUCT_EXPOSURE_REPORTED",
				productId,
				grossExposure: book.exposure[productId],
				dailyPnl: book.pockets[productId].lastDailyPnl,
			});
		actor.send({
			type: "RISK_PROPOSED",
			productId: "SOL-USD",
			proposedGrossExposure: amount,
		});
		return actor.getSnapshot().context.lastDecision.approved;
	} finally {
		actor.stop();
	}
}
it("V2: an unexpired linked parent is removed before a full stop; a separate reservation still constrains the risk gate", async () => {
	const engine = run(),
		sol = "SOL-USD",
		btc = "BTC-USD";
	const { syntheticCandles } = await import(
		"../test/abc-lab/indicators-fixture.ts"
	);
	const open = syntheticCandles(0),
		fill = syntheticCandles(1);
	await advance(
		engine,
		continuousBatch(
			ABC_PROTOCOL.products.map((productId) => ({
				productId,
				candles: open[productId],
			})),
		),
	);
	const book = await advance(
		engine,
		continuousBatch(
			ABC_PROTOCOL.products.map((productId) => ({
				productId,
				candles: [open[productId].at(-1), fill[productId][0]],
			})),
		),
	);
	const { autonomousSale } = await import(
		"../../../packages/backtest/src/autonomous-economy.ts"
	);
	const hit = quote(book, sol, book.closeAt + 120000),
		free = autonomousSale(book, hit);
	reservation(book, sol, "SELL", book.pockets[sol].portfolio.positionQuantity);
	reservation(book, btc, "BUY", 0.01);
	const held = autonomousSale(book, hit);
	expect(held.fill).toEqual(free.fill);
	expect(held.book.pockets[sol].pending).toBeNull();
	expect(held.book.pockets[btc]).toEqual(book.pockets[btc]);
	expect(held.book.exposure[btc]).toBeGreaterThan(0);
	const proposal =
		ABC_PROTOCOL.portfolioRisk.maxGrossExposure - held.book.exposure[btc] / 2;
	expect(admits(free.book, proposal)).toBe(true);
	expect(admits(held.book, proposal)).toBe(false);
	expect(() =>
		autonomousSale(book, quote(book, sol, book.closeAt + 300000)),
	).toThrow("UNSUPPORTED_BOOK");
	book.pockets[sol].pending.clientOrderId = "ambiguous";
	expect(() => autonomousSale(book, hit)).toThrow("UNSUPPORTED_BOOK");
}, 60000);
function series(count) {
	let prior = null;
	return Array.from({ length: count }, (_, i) => {
		const raw = autonomousCandles(STOP_DAY.startAt, i + 1),
			batch = autonomousBatch(STOP_DAY.startAt, i + 1, raw, prior);
		prior = raw;
		return batch;
	});
}
async function advance(engine, batch) {
	return engine.publish(await engine.candidate(batch));
}
it("V2: close interrupts an isolated pending calculation; no retry or late publication", async () => {
	const engine = run();
	const rejected = expect(engine.candidate(series(1)[0])).rejects.toThrow(
		"STOP",
	);
	await Promise.all([engine.close(), rejected]);
	await expect(engine.candidate(series(1)[0])).rejects.toThrow();
	expect(engine.parent()).toBeNull();
});
it("V2: concurrent Tau and sequential native snapshots, operations and decisions serialize identically", async () => {
	const engine = run(),
		{ stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	let previous = null;
	for (const [cursor, batch] of series(2).entries()) {
		const computed = await engine.candidate(batch),
			inputs = await enduranceIndicators(batch, {
				control: { cursor },
				books: { A: previous },
			});
		const {
			next: book,
			decisions,
			operations,
			omitted: omissions,
		} = await stepPaperAbcBook({ previous, arm: "C", ...inputs });
		expect(JSON.stringify(computed)).toBe(
			JSON.stringify({ book, decisions, operations, omissions }),
		);
		previous = await engine.publish(computed);
	}
}, 60000);
it("V2: never accept a book supplied by a caller or a recalculated decision substitution", async () => {
	const engine = run();
	const [batch] = series(1);
	const step = await engine.candidate(batch);
	step.decisions[0].cash += 1;
	await expect(engine.publish(step)).rejects.toThrow("MISMATCH");
	expect(engine.parent()).toBeNull();
}, 60000);
it("V2: first 201 + connectors, native intents and fills, pre-close sale, concurrent pair at midnight and ordinary resumption", async () => {
	const engine = run(),
		midnight = Date.UTC(2027, 2, 12),
		sol = "SOL-USD",
		eth = "ETH-USD",
		xrp = "XRP-USD";
	const batches = series(18).map((batch) =>
		continuousBatch(
			batch.series.map(({ productId, candles }) => ({
				productId,
				candles: candles.map((c) => ({
					...c,
					start: c.start - STOP_DAY.startAt + midnight - 16 * 300000,
				})),
			})),
		),
	);
	let book;
	for (const batch of batches.slice(0, 11)) book = await advance(engine, batch);
	expect(book.pockets[sol].pending.type).toBe("LIMIT");
	expect(book.pockets[sol].portfolio.positionQuantity).toBe(0);
	expect(book.exposure[sol]).toBeGreaterThan(0);
	book = await advance(engine, batches[11]);
	const before = await engine.book(
		quote(book, sol, book.closeAt + 115000, false),
	);
	expect(before.fill).toBeNull();
	expect(before.book).toEqual(book);
	const hit = quote(book, sol, book.closeAt + 120000);
	const first = await engine.book(hit);
	const price = hit.raw.levels[0].reduce((sum, b) => sum + Number(b.px), 0) / 2;
	expect(first.fill.price).toBeCloseTo(price, 10);
	expect(first.fill.fee).toBeCloseTo(price * first.fill.quantity * 0.0006, 10);
	expect(engine.parent()).toEqual(first.book);
	for (const batch of batches.slice(12, 15))
		book = await advance(engine, batch);
	expect(book.pockets[sol].lastTradeAt).toBe(first.fill.lastTradeAt);
	const snapshot = engine.parent(),
		one = await engine.book(quote(book, eth, midnight));
	for (const p of Object.values(one.book.pockets))
		expect(p.dailyRiskWindow).toEqual({
			utcDayStart: midnight,
			openingEquity: book.equity[p.productId],
		});
	const { autonomousSale, autonomousPublication } = await import(
		"../../../packages/backtest/src/autonomous-economy.ts"
	);
	const shallow = quote(book, xrp, midnight + 5000);
	shallow.raw.levels[0].pop();
	expect(() => autonomousSale(one.book, shallow)).toThrow("INSUFFICIENT_DEPTH");
	expect(one.book.pockets[eth].portfolio.cash).toBe(one.fill.cash);
	expect(one.book.pockets[xrp].portfolio.positionQuantity).toBeGreaterThan(0);
	const pending = engine.candidate(batches[15]);
	const two = await engine.book(quote(book, xrp, midnight + 65000));
	expect(engine.parent()).toEqual(snapshot);
	const step = await pending;
	expect(step.book.pockets[eth].portfolio.positionQuantity).toBeGreaterThan(0);
	const conflict = structuredClone(step);
	conflict.decisions[0].admission = "APPROVED";
	expect(() => autonomousPublication(snapshot, two.book, conflict)).toThrow(
		"CONFLICT",
	);
	const unsupported = structuredClone(step);
	unsupported.book.pockets[eth].protection = null;
	expect(() => autonomousPublication(snapshot, two.book, unsupported)).toThrow(
		"UNSUPPORTED_BOOK",
	);
	book = await engine.publish(step);
	for (const { fill } of [one, two]) {
		const p = book.pockets[fill.productId];
		expect(p.fees).toBe(fill.fees);
		expect(p.lastTradeAt).toBe(fill.lastTradeAt);
		expect(p.lastDailyPnl).toBeCloseTo(
			fill.cash - snapshot.equity[fill.productId],
			9,
		);
		expect(p.protection).toBeNull();
	}
	const { stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	const inputs = await enduranceIndicators(batches[16], {
		control: { cursor: 16 },
		books: { A: book },
	});
	expect(await stepPaperAbcBook({ previous: book, arm: "C", ...inputs })).toBe(
		"INVALID",
	);
	for (const batch of batches.slice(16)) book = await advance(engine, batch);
	expect(book.revision).toBe(18);
	expect(book.pockets[xrp].fees).toBe(two.fill.fees);
}, 120000);
