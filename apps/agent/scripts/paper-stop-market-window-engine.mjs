import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify, isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	continuousBatch,
	decodePublicPilot,
	initialStopMarketWindow,
	resolveStopMarketWindow,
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
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const file = (dir) => join(dir, "engine-13.json");
function check(condition, code = "INVALID_JOURNAL") {
	if (!condition) throw Error(code);
}
export const marketWindowSourceHash = marketWindowPrefix.sourceHash;
export async function computeMarketWindow(start, responses, dir) {
	const { sourceHash, checkpointHash, bookHash, traceHash } =
		await marketWindowPrefix.compute(start, responses, dir);
	const { trace, expected } = marketWindowPrefix.evidence(dir);
	check(same(expected, { sourceHash, checkpointHash, bookHash, traceHash }));
	return { step: trace[11], ...expected };
}

// Decode a full public window without requesting another warmup. Compare the
// raw overlap first: n, decimal spelling and wire identity are lost on decode.
function connector(data, raw) {
	try {
		const responses = structuredClone(raw),
			{ source, batches } = data;
		check(
			Array.isArray(responses) &&
				responses.length === products.length &&
				same(responses, JSON.parse(JSON.stringify(responses))),
		);
		const rows = products.map((_, i) => {
			const pair = responses[i],
				prior = source.responses[i];
			check(
				Array.isArray(pair) &&
					pair.length === 2 &&
					Buffer.byteLength(JSON.stringify(pair)) <= 262144 &&
					same(prior.at(-1), pair[0]),
			);
			return [...prior.slice(-warmup), pair[1]];
		});
		const start = source.start + intervalMs;
		const window = decodePublicPilot(start, rows);
		check(typeof window !== "string");
		const batch = continuousBatch(
			window.series.map(({ productId, candles }) => ({
				productId,
				candles: candles.slice(-2),
			})),
		);
		const last = batches.at(-1),
			endAt = last.close + intervalMs;
		check(
			validateMarketGrid(
				{ products, firstClose: batches[0].close, endAt },
				batch,
				endAt,
				last,
			) === "BATCH_READY",
		);
		return {
			batch,
			window,
			responses,
			nextSourceHash: digest({ start, responses }),
		};
	} catch {
		throw Error("INVALID_SOURCE");
	}
}
export function marketWindowNextHash(dir, nextResponses) {
	return connector(marketWindowPrefix.evidence(dir).data, nextResponses)
		.nextSourceHash;
}

function bind(proof, input, terminal = "SETTLED") {
	try {
		const events = structuredClone(input);
		check(
			Array.isArray(events) &&
				events.length <= 389 &&
				same(events, JSON.parse(JSON.stringify(events))),
		);
		const { data, expected, trace } = proof;
		const published = events.find((e) => e.type === "PUBLISHED");
		check(
			events[0].type === "START" &&
				events[0].now === data.source.start &&
				events.at(-1).type === terminal,
		);
		check(
			events.find((e) => e.type === "GRID_VERIFIED")?.hash ===
				expected.sourceHash &&
				published?.hash === expected.bookHash &&
				published.traceHash === expected.traceHash &&
				published.checkpointHash === expected.checkpointHash &&
				same(published.book, trace[11].book),
		);
		let state = initialStopMarketWindow();
		for (const event of events) {
			state = resolveStopMarketWindow(state, event);
			check(!["failed", "halted"].includes(state.status));
		}
		check(state.status === (terminal === "SEAL" ? "pricing" : "waiting"));
		return events;
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}

export async function settleWindow(dir, input) {
	const proof = marketWindowPrefix.evidence(dir);
	const events = bind(proof, input, "SEAL");
	try {
		await replayMarketPrefix(proof);
		const { settleMarketWindow } = await import(
			"../../../packages/backtest/src/depth-settlement.ts"
		);
		return await settleMarketWindow(events);
	} catch (error) {
		throw Error(
			error?.message === "MISMATCH" ? "MISMATCH" : "INVALID_SETTLEMENT",
		);
	}
}
async function advance(step12, events, { window, batch }) {
	const previous = step12.book;
	const { stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	const { settleMarketWindow } = await import(
		"../../../packages/backtest/src/depth-settlement.ts"
	);
	const { book, fills } = await settleMarketWindow(events.slice(0, -1));
	const settlement = events.at(-1);
	check(
		same(fills, settlement.fills) && digest(book) === settlement.hash,
		"INVALID_SETTLEMENT",
	);
	let step = stepPaperAbcBook;
	if (fills.length) {
		const { stepMarketWindowAbcBook } = await import(
			"../../../packages/backtest/scripts/abc-book.ts"
		);
		step = (input) => stepMarketWindowAbcBook(input, { events, step12 });
	} else check(same(book, previous), "INVALID_SETTLEMENT");
	// The indicators see only the authenticated rolling candles and the new
	// close. Never pass a caller's corrected portfolio into either step path.
	const inputs = await enduranceIndicators(batch, {
		control: { cursor: 12 },
		books: { A: { candles: previous.candles } },
	});
	const result = await applyDayInputs(step, previous, batch, inputs);
	checkMarketReplayStep(result, window, 13);
	return result;
}
function read(dir) {
	try {
		const proof = marketWindowPrefix.evidence(dir);
		const stat = lstatSync(file(dir));
		check(
			stat.isFile() &&
				stat.nlink === 1 &&
				(stat.mode & 0o777) === 0o600 &&
				stat.size > 0 &&
				stat.size <= 54 * 1024 * 1024,
		);
		const text = readFileSync(file(dir), "utf8"),
			record = JSON.parse(text);
		check(JSON.stringify(record) === text);
		const { events, responses, step } = record;
		check(same(record, { events, responses, step }));
		const next = connector(proof.data, responses);
		checkMarketReplayStep(step, next.window, 13);
		return {
			proof,
			events: bind(proof, events),
			next,
			step,
			recordHash: digest(record),
		};
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}
export async function advanceMarketWindow(dir, input, nextResponses) {
	const proof = marketWindowPrefix.evidence(dir);
	const events = bind(proof, input),
		next = connector(proof.data, nextResponses);
	let step;
	try {
		const original = await replayMarketPrefix(proof);
		step = await advance(original, events, next);
	} catch (error) {
		throw Error(
			["MISMATCH", "INVALID_SETTLEMENT", "INVALID_JOURNAL"].includes(
				error?.message,
			)
				? error.message
				: "INVALID_STEP",
		);
	}
	try {
		const record = { events, responses: next.responses, step };
		writeFileSync(file(dir), JSON.stringify(record), {
			mode: 0o600,
			flag: "wx",
			flush: true,
		});
		check(read(dir).recordHash === digest(record));
	} catch {
		throw Error("INVALID_JOURNAL");
	}
	return { step, bookHash: digest(step), nextSourceHash: next.nextSourceHash };
}

async function compare(dir) {
	const { proof, events, next, step, recordHash } = read(dir);
	// Resume from the saved publication, then independently reconstruct the entire
	// prefix and repeat settlement and C13. Compare every economic field both times.
	const original = await replayMarketPrefix(proof);
	const resumed = await advance(proof.trace[11], events, next);
	check(same(resumed, step), "MISMATCH");
	const full = await advance(original, events, next);
	check(same(full, step), "MISMATCH");
	return { recordHash, resumedHash: digest(resumed), fullHash: digest(full) };
}
export async function verifyMarketWindow(dir, input, nextSourceHash) {
	const { events, step, recordHash, next } = read(dir);
	check(same(events, input));
	check(next.nextSourceHash === nextSourceHash, "MISMATCH");
	let result;
	try {
		const { stdout } = await promisify(execFile)(
			process.execPath,
			["--no-experimental-fetch", fileURLToPath(import.meta.url), dir],
			{ env: {}, timeout: 240000, maxBuffer: 4096 },
		);
		result = JSON.parse(stdout);
	} catch {
		throw Error("INVALID_JOURNAL");
	}
	if (result?.error === "MISMATCH") throw Error("MISMATCH");
	check(!result?.error && read(dir).recordHash === recordHash);
	const expected = { resumedHash: digest(step), fullHash: digest(step) };
	check(same(result, { recordHash, ...expected }), "MISMATCH");
	return expected;
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		check(process.argv.length === 3 && typeof globalThis.fetch === "undefined");
		process.stdout.write(JSON.stringify(await compare(process.argv[2])));
	} catch (error) {
		process.stdout.write(
			JSON.stringify({
				error: error?.message === "MISMATCH" ? "MISMATCH" : "INVALID_JOURNAL",
			}),
		);
	}
}
