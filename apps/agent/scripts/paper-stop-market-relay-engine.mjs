import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify, isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	continuousBatch,
	decodePublicPilot,
	initialStopMarketRelay,
	marketRelayPublication,
	resolveStopMarketRelay,
	validateMarketGrid,
} from "@dodash/models";
import { applyDayInputs } from "./paper-stop-day-inputs.mjs";
import {
	checkMarketReplayStep,
	marketWindowPrefix,
	replayMarketPrefix,
} from "./paper-stop-market-replay-engine.mjs";
import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

const { products, intervalMs, warmup } = ABC_PROTOCOL;
const digest = (v) =>
	createHash("sha256").update(JSON.stringify(v)).digest("hex");
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
function snapshot(value) {
	try {
		const copy = structuredClone(value);
		check(same(copy, JSON.parse(JSON.stringify(copy))));
		return copy;
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}
// Only injected, canonical decimal candles (one synthetic print). Reconstruct the
// exact prior wire row from C; reject aliases that decode to the same number.
function wire(id, c) {
	return {
		t: c.start,
		T: c.start + intervalMs - 1,
		s: id.slice(0, -4),
		i: "5m",
		o: String(c.open),
		h: String(c.high),
		l: String(c.low),
		c: String(c.close),
		v: String(c.volume),
		n: 1,
	};
}
function canonicalHash(candles) {
	return digest(
		products.map((id) => candles[id].slice(-2).map((c) => wire(id, c))),
	);
}
function market(previous, pairs, expected) {
	try {
		check(
			Array.isArray(pairs) &&
				pairs.length === products.length &&
				digest(pairs) === expected,
		);
		const close = previous.closeAt + intervalMs;
		const rows = products.map((id, i) => {
			const history = previous.candles[id],
				pair = pairs[i];
			check(
				history.length === warmup && Array.isArray(pair) && pair.length === 2,
			);
			return [...history.slice(0, -1).map((c) => wire(id, c)), ...pair];
		});
		const window = decodePublicPilot(close + 60000, rows);
		check(typeof window !== "string");
		const batch = continuousBatch(
			window.series.map(({ productId, candles }) => {
				check(same(candles.slice(0, -1), previous.candles[productId]));
				return { productId, candles: candles.slice(-2) };
			}),
		);
		check(
			validateMarketGrid(
				{ products, firstClose: previous.closeAt, endAt: close },
				batch,
				close,
			) === "BATCH_READY",
		);
		check(
			canonicalHash(
				Object.fromEntries(
					batch.series.map((row) => [row.productId, row.candles]),
				),
			) === expected,
		);
		return { window, batch };
	} catch {
		throw Error("INVALID_SOURCE");
	}
}
function advance(state, event) {
	check(
		["START", "BEGIN", "RESERVE", "BOOK", "RESULT", "PUBLISH"].includes(
			event.type,
		),
	);
	if (event.type === "START" || event.type === "RESULT")
		check(event.hash === digest(event.step), "INVALID_STEP");
	if (event.type === "PUBLISH")
		check(event.hash === digest(event.book), "INVALID_BOOK");
	const next = resolveStopMarketRelay(state, event);
	check(!["failed", "halted"].includes(next.status), next.code);
	if (event.type === "RESULT")
		check(
			canonicalHash(event.step.book.candles) === event.token.connectorHash,
			"INVALID_STEP",
		);
	return next;
}
function project(events, status) {
	check(
		Array.isArray(events) &&
			events.length <= 263 &&
			events[0]?.type === "START",
	);
	const state = events.reduce(advance, initialStopMarketRelay());
	check(state.status === status, "INVALID_SEQUENCE");
	return state;
}
let engine;
function nativeEngine() {
	engine ??= load();
	return engine;
}
async function load() {
	const base = await loadShadowEngine();
	const { marketRelayFill } = await import(
		"../../../packages/backtest/src/depth-settlement.ts"
	);
	const { stepMarketRelayAbcBook } = await import(
		"../../../packages/backtest/scripts/abc-book.ts"
	);
	return { ...base, marketRelayFill, stepMarketRelayAbcBook };
}
export async function relayFill(state, quote) {
	const frame = snapshot(quote);
	const { marketRelayFill } = await nativeEngine();
	return marketRelayFill(state, frame);
}
// On the live path reduce journal metadata only: no 1→12 replay, fixture
// or clock. The guarded C14 adapter also authenticates the single C13 result.
export async function computeRelayCandidate(input, connector) {
	const events = snapshot(input);
	check(events.at(-1)?.type === "BEGIN", "INVALID_SEQUENCE");
	const state = project(events, "computing");
	const previous = state.book;
	const { window, batch } = market(
		previous,
		snapshot(connector),
		state.token.connectorHash,
	);
	const { stepPaperAbcBook, stepMarketRelayAbcBook, enduranceIndicators } =
		await nativeEngine();
	const inputs = await enduranceIndicators(batch, {
		control: { cursor: previous.revision },
		books: { A: { candles: previous.candles } },
	});
	// A sale on/after D cannot affect the decision at D. It belongs to the
	// publication merge, then to the guarded advance at D+1 interval only.
	const received = state.fill?.lastTradeAt;
	const guarded = received > previous.closeAt + 1 && received < batch.close;
	const step = guarded
		? (request) => stepMarketRelayAbcBook(request, { events })
		: stepPaperAbcBook;
	const result = await applyDayInputs(step, previous, batch, inputs);
	checkMarketReplayStep(result, window, previous.revision + 1);
	return result;
}
export function relayPublication(input) {
	const state = project(snapshot(input), "ready");
	check(!state.inFlight, "INVALID_SEQUENCE");
	const book = marketRelayPublication(state);
	check(book, "CONFLICT");
	return structuredClone(book);
}

// Offline only. Reconstruct the parent from all 12 windows, then recompute each
// candidate at BEGIN (not RESULT), when its original generation was current.
async function compare(dir, events, payloads) {
	const proof = marketWindowPrefix.evidence(dir);
	const start = events[0],
		{ sourceHash, checkpointHash, traceHash, bookHash } = proof.expected;
	check(
		start.type === "START" &&
			start.hash === bookHash &&
			start.sourceHash === sourceHash &&
			start.traceHash === traceHash &&
			start.checkpointHash === checkpointHash,
	);
	check(proof.data.source.start === Date.UTC(2026, 11, 26, 12, 1));
	check(same(await replayMarketPrefix(proof), start.step));
	let state = initialStopMarketRelay(),
		candidate = null,
		prior = proof.data.source.responses;
	for (const [index, event] of events.entries()) {
		const payload = payloads[index];
		if (event.type === "BEGIN") {
			check(
				Array.isArray(payload) &&
					products.every((_, i) => same(prior[i].at(-1), payload[i]?.[0])),
			);
			candidate = await computeRelayCandidate(
				events.slice(0, index + 1),
				payload,
			);
			prior = payload;
		} else check(payload === null);
		if (event.type === "BOOK") {
			const { fill, ...quote } = event;
			check(same(fill, await relayFill(state, quote)));
		}
		if (event.type === "RESULT") {
			check(
				candidate &&
					same(candidate, event.step) &&
					digest(candidate) === event.hash,
			);
			candidate = null;
		}
		if (event.type === "PUBLISH") {
			const book = marketRelayPublication(state);
			check(book && same(book, event.book) && digest(book) === event.hash);
		}
		state = advance(state, event);
	}
	check(
		state.status === "verifying" &&
			state.revision === 14 &&
			events.at(-1)?.type === "PUBLISH",
	);
	return digest(state.book);
}
const maxBytes = 40 * 1024 * 1024;
export async function verifyRelay(dir, events, payloads, signal) {
	try {
		check(
			Array.isArray(events) &&
				events.length <= 263 &&
				Array.isArray(payloads) &&
				payloads.length === events.length,
		);
		const text = JSON.stringify(snapshot({ events, payloads }));
		check(Buffer.byteLength(text) <= maxBytes);
		const expected = events.at(-1)?.hash;
		const job = promisify(execFile)(
			process.execPath,
			["--no-experimental-fetch", fileURLToPath(import.meta.url), dir],
			{ env: {}, timeout: 240000, maxBuffer: 4096, signal },
		);
		job.child.stdin.on("error", () => job.child.kill());
		job.child.stdin.end(text);
		const { stdout } = await job;
		check(/^[0-9a-f]{64}$/.test(stdout) && stdout === expected);
		return stdout;
	} catch {
		throw Error("MISMATCH");
	}
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		check(process.argv.length === 3 && typeof globalThis.fetch === "undefined");
		const chunks = [];
		let bytes = 0;
		for await (const chunk of process.stdin) {
			bytes += chunk.length;
			check(bytes <= maxBytes);
			chunks.push(chunk);
		}
		const { events, payloads } = JSON.parse(
			Buffer.concat(chunks).toString("utf8"),
		);
		process.stdout.write(await compare(process.argv[2], events, payloads));
	} catch {
		process.exitCode = 1;
	}
}
