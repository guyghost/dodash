import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify, isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	continuousBatch,
	decodePaperStopShadow,
	initialStopMarketReplay,
	initialStopMarketWindow,
	resolvePaperStopShadow,
	resolveStopMarketReplay,
	resolveStopMarketWindow,
	validateMarketGrid,
} from "@dodash/models";
import { dayIndicatorInputs } from "./paper-stop-day-engine.mjs";
import { applyDayInputs } from "./paper-stop-day-inputs.mjs";
import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

const { products, intervalMs, warmup, arms } = ABC_PROTOCOL;
const configHash = arms.C.configHash;
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const names = ["source", "11", "12", "trace"];
const file = (dir, name) => join(dir, `engine-${name}.json`);
function requireValid(value, code = "INVALID_JOURNAL") {
	if (!value) throw Error(code);
}

// Validate every full window and connector before starting the first indicator.
function decode(start, responses, protocol = "P2.1s") {
	try {
		const source = structuredClone({ start, responses });
		const initial =
			protocol === "P2.1u"
				? resolveStopMarketWindow(initialStopMarketWindow(), {
						type: "START",
						now: start,
					})
				: resolveStopMarketReplay(initialStopMarketReplay(), {
						type: "START",
						now: start,
					});
		requireValid(initial.status === "collecting");
		const endAt = initial.closeAt;
		const grid = { products, firstClose: endAt - 11 * intervalMs, endAt };
		requireValid(
			Array.isArray(source.responses) &&
				source.responses.length === products.length &&
				products.every((_, i) => {
					const rows = source.responses[i];
					return (
						Array.isArray(rows) &&
						rows.length === warmup + 12 &&
						Buffer.byteLength(JSON.stringify(rows)) <= 262144
					);
				}),
		);
		requireValid(same(JSON.parse(JSON.stringify(source)), source));
		const windows = decodePaperStopShadow(start, source.responses);
		requireValid(Array.isArray(windows) && windows.length === 12);
		const batches = [];
		for (const [i, window] of windows.entries()) {
			for (const [index, { candles }] of window.series.entries())
				if (i)
					requireValid(
						same(
							candles.slice(0, -1),
							windows[i - 1].series[index].candles.slice(1),
						),
					);
			const batch =
				i === 0
					? window
					: continuousBatch(
							window.series.map(({ productId, candles }) => ({
								productId,
								candles: candles.slice(-2),
							})),
						);
			requireValid(
				validateMarketGrid(
					grid,
					batch,
					grid.firstClose + i * intervalMs,
					batches.at(-1),
				) === "BATCH_READY",
			);
			batches.push(batch);
		}
		return { source, sourceHash: digest(source), windows, batches, protocol };
	} catch {
		throw Error("INVALID_SOURCE");
	}
}
export function marketReplaySourceHash(start, responses) {
	return decode(start, responses).sourceHash;
}

function checkStep(step, window, revision) {
	const { book, decisions } = step;
	requireValid(
		book.arm === "C" &&
			book.version === 1 &&
			book.configHash === configHash &&
			book.revision === revision &&
			book.closeAt === window.close &&
			decisions.length === products.length,
		"INVALID_STEP",
	);
	for (const [i, id] of products.entries()) {
		const row = decisions[i],
			p = book.pockets[id];
		requireValid(
			row.productId === id &&
				p.productId === id &&
				row.closeAt === window.close &&
				p.closeAt === window.close &&
				p.arm === "C" &&
				p.configHash === configHash &&
				p.revision === revision &&
				same(book.candles[id], window.series[i].candles.slice(1)) &&
				same(row.protection, p.protection) &&
				p.enteredAt === (p.protection?.enteredAt ?? null) &&
				row.positionQuantity === p.portfolio.positionQuantity &&
				row.averagePrice === p.portfolio.averagePrice &&
				row.cash === p.portfolio.cash &&
				row.equity === book.equity[id] &&
				row.lastTradeAt === p.lastTradeAt &&
				row.realizedPnl === p.realizedPnl &&
				row.dailyPnl === p.lastDailyPnl &&
				Number.isFinite(p.fees) &&
				Number.isFinite(book.exposure[id]),
			"INVALID_STEP",
		);
	}
	requireValid(same(step, JSON.parse(JSON.stringify(step))), "INVALID_STEP");
}
function positions(start, step) {
	const plan = resolvePaperStopShadow({
		now: start,
		publishedAt: start,
		rows: step.decisions,
	});
	requireValid(
		plan.status === "FLAT" || plan.status === "OBSERVE",
		"INVALID_STEP",
	);
	const result = Object.fromEntries(products.map((id) => [id, null]));
	for (const { productId, ...position } of plan.positions)
		result[productId] = position;
	return result;
}
// runShadowBook exposes only the last decisions. Keep its ordinary C step,
// with the same causal market windows and all intermediate economic evidence.
async function* steps(data, prior = null) {
	const { stepPaperAbcBook } = await loadShadowEngine();
	let cursor = prior?.revision ?? 0;
	const inputs = dayIndicatorInputs(
		data.batches.slice(cursor),
		cursor,
		prior?.candles,
	);
	for await (const input of inputs) {
		const step = await applyDayInputs(
			stepPaperAbcBook,
			prior,
			data.batches[cursor],
			input,
		);
		checkStep(step, data.windows[cursor], cursor + 1);
		prior = step.book;
		cursor++;
		yield step;
	}
	requireValid(cursor === 12, "INVALID_STEP");
}
function privateDir(dir) {
	const stat = lstatSync(dir);
	requireValid(stat.isDirectory() && (stat.mode & 0o777) === 0o700);
}
function save(dir, name, value) {
	try {
		writeFileSync(file(dir, name), JSON.stringify(value), {
			mode: 0o600,
			flag: "wx",
			flush: true,
		});
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}
function read(dir, name) {
	const path = file(dir, name),
		stat = lstatSync(path);
	requireValid(
		stat.isFile() &&
			stat.nlink === 1 &&
			(stat.mode & 0o777) === 0o600 &&
			stat.size > 0 &&
			stat.size <= 4194304,
	);
	const text = readFileSync(path, "utf8"),
		value = JSON.parse(text);
	requireValid(JSON.stringify(value) === text);
	return value;
}
function checkpoint({ sourceHash, protocol }, step) {
	return { protocol, configHash, sourceHash, step };
}
function hashes(data, trace) {
	return {
		sourceHash: data.sourceHash,
		checkpointHash: digest(checkpoint(data, trace[10])),
		bookHash: digest(trace[11]),
		traceHash: digest(trace),
	};
}
export async function computeMarketReplay(start, responses, dir) {
	return computePrefix(decode(start, responses), dir);
}
async function computePrefix(data, dir) {
	try {
		privateDir(dir);
		for (const name of names)
			requireValid(!lstatSync(file(dir, name), { throwIfNoEntry: false }));
		save(dir, "source", data.source);
	} catch {
		throw Error("INVALID_JOURNAL");
	}
	try {
		const trace = [];
		for await (const step of steps(data)) {
			trace.push(step);
			if (trace.length === 11) save(dir, "11", checkpoint(data, step));
		}
		const result = positions(data.source.start, trace[11]);
		const proof = hashes(data, trace);
		save(dir, "12", trace[11]);
		save(dir, "trace", {
			protocol: data.protocol,
			configHash,
			...proof,
			prefix: trace.slice(0, 10),
		});
		requireValid(same(evidence(dir, data.protocol).expected, proof));
		return { positions: result, ...proof };
	} catch (error) {
		throw Error(
			error?.message === "INVALID_JOURNAL" ? "INVALID_JOURNAL" : "INVALID_STEP",
		);
	}
}

function evidence(dir, protocol = "P2.1s") {
	try {
		privateDir(dir);
		const source = read(dir, "source"),
			saved = read(dir, "11"),
			last = read(dir, "12"),
			manifest = read(dir, "trace");
		const data = decode(source.start, source.responses, protocol);
		requireValid(
			same(source, data.source) &&
				Array.isArray(manifest.prefix) &&
				manifest.prefix.length === 10,
		);
		const trace = [...manifest.prefix, saved.step, last],
			expected = hashes(data, trace);
		requireValid(
			digest(saved) === expected.checkpointHash &&
				same(manifest, {
					protocol: data.protocol,
					configHash,
					...expected,
					prefix: manifest.prefix,
				}),
		);
		checkStep(saved.step, data.windows[10], 11);
		checkStep(last, data.windows[11], 12);
		return {
			data,
			trace,
			expected,
			files: { source, checkpoint: saved, step: last, manifest },
		};
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}

// Shared offline economic replay, not an authorization to advance the book.
export { checkStep as checkMarketReplayStep };
// Keep P2.1s admission and persisted proof identity separate from the dynamic
// injected calendar. Neither caller can supply a calendar or validation flag.
export const marketWindowPrefix = Object.freeze({
	sourceHash: (start, responses) =>
		decode(start, responses, "P2.1u").sourceHash,
	compute: async (start, responses, dir) =>
		computePrefix(decode(start, responses, "P2.1u"), dir),
	evidence: (dir) => evidence(dir, "P2.1u"),
});
export async function replayMarketPrefix({ data, trace, expected }) {
	const full = [];
	for await (const step of steps(data)) {
		requireValid(same(step, trace[full.length]), "MISMATCH");
		full.push(step);
	}
	requireValid(same(hashes(data, full), expected), "MISMATCH");
	return full[11];
}
async function compare(dir) {
	const proof = evidence(dir);
	const { data, trace, expected } = proof;
	let resumed;
	for await (const step of steps(data, trace[10].book)) resumed = step;
	requireValid(same(resumed, trace[11]), "MISMATCH");
	const last = await replayMarketPrefix(proof);
	return {
		...expected,
		resumedHash: digest(resumed),
		fullHash: digest(last),
	};
}
export async function verifyMarketReplay(dir) {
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
	requireValid(!result?.error);
	const { expected } = evidence(dir);
	const compact = {
		...expected,
		resumedHash: expected.bookHash,
		fullHash: expected.bookHash,
	};
	requireValid(same(result, compact), "MISMATCH");
	return compact;
}
// Private child: never emit book data, paths, thrown messages or stack traces.
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		requireValid(process.argv.length === 3);
		process.stdout.write(JSON.stringify(await compare(process.argv[2])));
	} catch (error) {
		process.stdout.write(
			JSON.stringify({
				error: error?.message === "MISMATCH" ? "MISMATCH" : "INVALID_JOURNAL",
			}),
		);
	}
}
