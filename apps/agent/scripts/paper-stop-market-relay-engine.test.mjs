import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialStopMarketRelay, resolveStopMarketRelay } from "@dodash/models";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	computeRelayCandidate,
	relayFill,
	relayPublication,
	verifyRelay,
} from "./paper-stop-market-relay-engine.mjs";
import {
	relayDigest as hash,
	relayConnector,
	relayQuote,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import * as replay from "./paper-stop-market-replay-engine.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const dir = mkdtempSync(join(tmpdir(), "relay-native-"));
let source;
beforeAll(async () => {
	const { bookHash, ...prefix } = await computeMarketWindow(
		T + 60000,
		windowCandles(T + 60000, 12),
		dir,
	);
	source = {
		type: "START",
		sessionId: "native",
		now: T + 73205,
		hash: bookHash,
		...prefix,
	};
}, 180000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function trial(name) {
	const events = [],
		payloads = [];
	let state = initialStopMarketRelay();
	function add(e, payload = null) {
		state = resolveStopMarketRelay(state, e);
		if (["failed", "halted"].includes(state.status))
			throw Error(`${e.type}:${state.code}`);
		events.push(e);
		payloads.push(payload);
	}
	add(source);
	async function observe(until) {
		while (state.nextAt !== null && state.nextAt < until) {
			const slotAt = state.nextAt,
				{ position } = state.observer;
			const key = {
				productId: position.productId,
				enteredAt: position.enteredAt,
				slotAt,
				revision: state.revision,
				generation: state.generation,
				parentHash: state.hash,
			};
			add({ type: "RESERVE", now: slotAt, ...key });
			const quote = {
				type: "BOOK",
				...key,
				now: slotAt + 50,
				raw: relayQuote(name, slotAt, position),
				sentAt: slotAt + 5,
				receivedAt: slotAt + 50,
			};
			add({ ...quote, fill: await relayFill(state, quote) });
		}
	}
	async function begin() {
		const now = state.closeAt + 360000;
		await observe(now);
		const connector = relayConnector(name, state.revision + 1);
		add({ type: "BEGIN", now, connectorHash: hash(connector) }, connector);
		return connector;
	}
	async function publish() {
		const connector = await begin(),
			{ token } = state;
		const step = await computeRelayCandidate(events, connector);
		const resultAt = state.closeAt + 363000,
			publishedAt = state.closeAt + 369264;
		await observe(resultAt);
		add({ type: "RESULT", now: resultAt, token, step, hash: hash(step) });
		// The final old-generation BOOK can still revoke this RESULT.
		await observe(publishedAt);
		const book = relayPublication(events);
		add({ type: "PUBLISH", now: publishedAt, book, hash: hash(book), token });
		return { step, book };
	}
	return { events, payloads, begin, publish };
}

it("pre-close sale is already reflected in native C13, without a historical C replay", async () => {
	const spy = vi
		.spyOn(replay, "replayMarketPrefix")
		.mockRejectedValue(Error("unexpected prefix"));
	try {
		const run = trial("before"),
			{ step, book } = await run.publish();
		const sale = run.events.find((e) => e.fill).fill;
		expect(sale.lastTradeAt).toBe(T + 295050);
		expect(step.book).toEqual(book);
		expect(book.pockets[sale.productId]).toMatchObject({
			fees: sale.fees,
			lastTradeAt: sale.lastTradeAt,
			portfolio: { cash: sale.cash, positionQuantity: 0 },
		});
		expect(spy).not.toHaveBeenCalled();
	} finally {
		spy.mockRestore();
	}
}, 60000);

it("replaces a computed closure after RESULT, then authenticates C14 with one depth fee", async () => {
	const run = trial("reversal"),
		{ step, book } = await run.publish();
	const sale = run.events.find((e) => e.fill).fill;
	const sold = book.pockets[sale.productId],
		prior = source.step.book.pockets[sale.productId];
	expect(step.operations.map((o) => o.kind)).toEqual([
		"SETTLEMENT",
		"ADMISSION",
	]);
	expect(step.book.pockets[sale.productId].lastTradeAt).toBe(T + 300001);
	expect(sold.lastTradeAt).toBe(T + 365050);
	expect(sold.fees).toBe(prior.fees + sale.fee);
	expect(sold.portfolio.cash).toBe(sale.cash);
	expect(sold.previousIndicators).toEqual(
		step.book.pockets[sale.productId].previousIndicators,
	);
	const ready = run.events.slice(0, -1);
	expect(() => relayPublication(ready.slice(0, -1))).toThrow(
		"INVALID_SEQUENCE",
	);
	const substituted = structuredClone(ready);
	const candidate = substituted.find((e) => e.type === "RESULT");
	candidate.step.book.candles["BTC-USD"].at(-1).volume++;
	candidate.hash = hash(candidate.step);
	expect(() => relayPublication(substituted)).toThrow("INVALID_STEP");
	const conflict = structuredClone(ready);
	const omitted = conflict.find((e) => e.type === "RESULT");
	omitted.step.omissions.push("unexpected");
	omitted.hash = hash(omitted.step);
	expect(() => relayPublication(conflict)).toThrow("CONFLICT");
	const next = await run.publish();
	expect(next.book.pockets[sale.productId].fees).toBe(sold.fees);
	expect(next.step.operations.map((o) => o.order.type)).toEqual([
		"LIMIT",
		"LIMIT",
	]);
	expect(await verifyRelay(dir, run.events, run.payloads)).toBe(
		hash(next.book),
	);
	const altered = structuredClone(run.events);
	altered[0].traceHash = "0".repeat(64);
	await expect(verifyRelay(dir, altered, run.payloads)).rejects.toThrow(
		"MISMATCH",
	);
}, 180000);

it("rejects recomputed hashes on revised overlaps and noncanonical new rows", async () => {
	const run = trial("control");
	const connector = await run.begin();
	for (const change of [
		(p) => {
			p[0][0].n++;
		},
		(p) => {
			p[1][0].o = `0${p[1][0].o}`;
		},
		(p) => {
			p[2][1].T++;
		},
		(p) => {
			p[3][1].l = "0";
		},
		(p) => {
			p[0][1].n = 2;
		},
	]) {
		const altered = structuredClone(connector);
		change(altered);
		const events = structuredClone(run.events);
		events.at(-1).connectorHash = hash(altered);
		await expect(computeRelayCandidate(events, altered)).rejects.toThrow(
			"INVALID_SOURCE",
		);
	}
}, 30000);
