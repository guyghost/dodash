// Wire-only test, not admission. This process runs without fetch in a new
// private directory. No TCP listener, external endpoint or container start.
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { Readable } from "node:stream";
import { continuousBatch, STOP_DAY } from "@dodash/models";
import {
	createAccounts,
	digest,
	emptyBook,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createEngineClient, enginePort } from "./engine.mjs";
import {
	qualificationBatch,
	qualificationQuote,
} from "./qualification-inputs.mjs";
import { createEngineServer } from "./server.mjs";
import { endpoint } from "./wire.mjs";

assert.equal(globalThis.fetch, undefined);
const socketPath = "./engine.sock";
const server = createEngineServer().listen(socketPath);
await once(server, "listening");
const run = "PAPER-C-20270131-v1",
	owner = "offline-owner",
	hash = digest("offline-wire-only");
const frames = [],
	trace = [];
function post(url, { method, headers, body, signal }) {
	assert.equal(url, endpoint);
	const {
		kind,
		seq,
		generation,
		parentHash,
		run: id,
		owner: name,
		manifestHash,
	} = JSON.parse(body);
	assert.deepEqual(
		[id, name, manifestHash, seq],
		[run, owner, hash, frames.length + 1],
	);
	frames.push([kind, generation, parentHash]);
	trace.push(`send ${kind}`);
	return new Promise((resolve, reject) => {
		const req = request(
			{ socketPath, path: "/v1", method, headers, signal, agent: false },
			(res) => {
				// Return on flushHeaders(), not after buffering the candidate. A BOOK
				// on another connection can now overtake this native calculation.
				trace.push(`headers ${kind}`);
				res.once("end", () => trace.push(`end ${kind}`));
				resolve({
					status: res.statusCode,
					headers: new Map(Object.entries(res.headers)),
					body: Readable.toWeb(res),
				});
			},
		);
		req.once("error", reject);
		req.end(body);
	});
}
const port = enginePort({
	get running() {
		return server.listening;
	},
	getTcpPort(number) {
		assert.equal(number, 8080);
		return { fetch: post };
	},
	async destroy() {
		const closed = once(server, "close");
		server.close();
		server.closeAllConnections();
		await closed;
	},
});
const engine = createEngineClient({
	run,
	owner,
	manifestHash: hash,
	generation: 1,
	...port,
});
function matches(book, generation) {
	return engine.matches({
		run,
		owner,
		hash,
		generation,
		revision: book?.revision ?? 0,
		bookHash: book ? digest(book) : emptyBook,
	});
}
// Change only the timestamps of the 201 / 2 / 2 synthetic input candles.
function batch(revision) {
	const input = qualificationBatch(revision);
	const shift = STOP_DAY.startAt + revision * STOP_DAY.intervalMs - input.close;
	return continuousBatch(
		input.series.map(({ productId, candles }) => ({
			productId,
			candles: candles.map((c) => ({ ...c, start: c.start + shift })),
		})),
	);
}
try {
	const sol = "SOL-USD",
		accounts = createAccounts();
	assert.ok(matches(null, 1));
	let book;
	for (const revision of [1, 2]) {
		const step = await engine.candidate(batch(revision));
		book = await engine.publish(step);
		accounts.publication(step, book, false);
		assert.ok(matches(book, revision + 1));
	}
	const miss = await engine.book(qualificationQuote(book, false));
	assert.equal(miss.fill, null);
	assert.ok(matches(book, 3));
	const hit = qualificationQuote(book, true);
	const third = batch(3),
		slotAt = third.close + STOP_DAY.wakeDelayMs + 5000;
	const quote = {
		...hit,
		slotAt,
		sentAt: slotAt + 5,
		receivedAt: slotAt + 20,
		raw: { ...hit.raw, time: slotAt },
	};
	trace.length = 0;
	const [candidate, sale] = await Promise.all([
		engine.candidate(third),
		engine.book(quote),
	]);
	assert.deepEqual(trace, [
		"send CANDIDATE",
		"headers CANDIDATE",
		"send BOOK",
		"headers BOOK",
		"end BOOK",
		"end CANDIDATE",
	]);
	accounts.sale({ ...sale, raw: quote.raw }, quote);
	assert.equal(
		sale.fill.quantity,
		book.pockets[sol].portfolio.positionQuantity,
	);
	assert.ok(matches(sale.book, 4));
	assert.equal(digest(engine.parent()), digest(book));
	// The pending native close also sells SOL. Only the earlier proven BOOK
	// settlement survives the merge, with one full fee and no reopened quantity.
	assert.equal(
		candidate.decisions.find((d) => d.productId === sol).order.side,
		"SELL",
	);
	const merged = await engine.publish(candidate);
	accounts.publication(candidate, merged, true);
	assert.equal(merged.pockets[sol].lastTradeAt, quote.receivedAt);
	assert.equal(merged.pockets[sol].fees, sale.fill.fees);
	assert.equal(merged.exposure[sol], 0);
	assert.ok(matches(merged, 5));
	assert.equal(digest(engine.parent()), digest(merged));
	assert.deepEqual(frames.slice(5), [
		["CANDIDATE", 3, digest(book)],
		["BOOK", 3, digest(book)],
		["PUBLISH", 4, digest(sale.book)],
	]);
	const { entries, ordinaryExits, stops } = accounts.summary(merged);
	await engine.close();
	assert.ok(!server.listening && !matches(merged, 5));
	console.log(
		JSON.stringify({
			environment: "OFFLINE",
			authorization: "NOT_AUTHORIZED",
			run,
			revision: merged.revision,
			entries,
			ordinaryExits,
			stops,
		}),
	);
} finally {
	await engine.close();
}
