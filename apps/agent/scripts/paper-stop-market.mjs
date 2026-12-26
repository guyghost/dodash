import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
	createPaperStopObserver,
	resolvePaperStopMarket,
} from "@dodash/models";
import { readCandleResponses } from "./abc-candles.mjs";

const notionals = { BTC: 659.26, ETH: 571.69, SOL: 499.67, XRP: 539.4 };
const coins = Object.keys(notionals);
const step = 5000,
	count = 12,
	windowMs = 300000;
const firstSlot = (now) => {
	const first = Math.ceil((now + 1000) / 15000) * 15000;
	return (first % windowMs) + count * step > windowMs
		? first - (first % windowMs) + windowMs
		: first;
};

// Keep only allowlisted price data. Never persist HTTP bodies on failures.
export { snapshot as readStopSnapshot };

async function snapshot(coin, slotAt, { now, request, signal }) {
	const sentAt = now();
	if (sentAt < slotAt || sentAt - slotAt > 500)
		return { coin, slotAt, code: "MISSED_SLOT" };
	let code = "UNAVAILABLE";
	const timed = AbortSignal.timeout(2000 - (sentAt - slotAt));
	try {
		const [raw] = await readCandleResponses(
			[{ type: "l2Book", coin }],
			async (url, options) => {
				const response = await request(url, options);
				if (response.status === 429) code = "RATE_LIMIT";
				return response;
			},
			signal ? AbortSignal.any([signal, timed]) : timed,
		);
		const receivedAt = now();
		const frame = { coin, slotAt, sentAt, receivedAt };
		const check = resolvePaperStopMarket({
			...frame,
			previousBookAt: null,
			quantity: null,
			raw,
		});
		if (!check.ok)
			return {
				...frame,
				code: check.code,
				bookAt: Number.isSafeInteger(raw?.time) ? raw.time : null,
			};
		return {
			...frame,
			raw: {
				coin,
				time: raw.time,
				levels: raw.levels.map((side) =>
					side.map(({ px, sz, n }) => ({ px, sz, n })),
				),
			},
		};
	} catch {
		return {
			coin,
			slotAt,
			sentAt,
			receivedAt: now(),
			code: code === "RATE_LIMIT" ? code : timed.aborted ? "TIMEOUT" : code,
		};
	}
}

export async function captureStopMarket(io) {
	const start = firstSlot(io.now());
	const frames = [];
	let limited = false;
	for (let i = 0; i < count; i++) {
		const slotAt = start + i * step;
		if (limited) {
			frames.push(
				coins.map((coin) => ({ coin, slotAt, code: "SKIPPED_RATE_LIMIT" })),
			);
			continue;
		}
		const wait = slotAt - io.now();
		if (wait > 0 && wait <= 60000) await io.sleep(wait + 2);
		const batch = await Promise.all(
			coins.map((coin) => snapshot(coin, slotAt, io)),
		);
		frames.push(batch);
		limited = batch.some((x) => x.code === "RATE_LIMIT");
	}
	return { start, frames };
}

function probes(coin, rows, anchor, cadenceMs) {
	const productId = `${coin}-USD`;
	const start = anchor.slotAt - (anchor.slotAt % windowMs);
	return ["LONG", "SHORT"].map((side) => {
		const actor = createPaperStopObserver().start();
		try {
			const position = {
				productId,
				side,
				quantity: anchor.quantity,
				enteredAt: anchor.receivedAt,
				publishedAt: anchor.receivedAt,
				stop: anchor.mid * (side === "LONG" ? 0.9995 : 1.0005),
			};
			actor.send({ type: "START", position, start, cadenceMs });
			for (const r of rows.slice(1)) {
				if (!actor.getSnapshot().matches("watching")) break;
				const base = { productId, requestAt: r.slotAt };
				if (!r.book || r.bookAt < anchor.receivedAt)
					actor.send({ ...base, type: "MISS" });
				else
					actor.send({
						...base,
						type: "SAMPLE",
						book: r.book,
						bookAt: r.bookAt,
						receivedAt: r.receivedAt,
					});
			}
			const {
				context: { observation: o },
			} = actor.getSnapshot();
			assert.notEqual(o.status, "failed", o.code);
			actor.send({ type: "HALT" });
			assert(actor.getSnapshot().matches("halted"));
			return {
				side,
				stop: position.stop,
				samples: o.samples,
				misses: o.misses,
				contact: o.contact,
			};
		} finally {
			actor.stop();
		}
	});
}

export function replayStopMarket(capture) {
	const { start, frames } = capture;
	assert(
		Number.isSafeInteger(start) &&
			start >= 0 &&
			start % 15000 === 0 &&
			(start % windowMs) + count * step <= windowMs,
	);
	assert.equal(frames.length, count);
	const assets = {};
	let valid = 0;
	for (const [j, coin] of coins.entries()) {
		let quantity = null,
			previousBookAt = null;
		const tape = frames.map((batch, i) => {
			assert.equal(batch.length, coins.length);
			const f = batch[j];
			assert.equal(f.slotAt, start + i * step);
			assert.equal(f.coin, coin);
			const { slotAt, sentAt, receivedAt, raw } = f;
			if (!raw) {
				assert(typeof f.code === "string" && f.code.length > 0);
				return { slotAt, code: f.code };
			}
			const args = { coin, slotAt, sentAt, receivedAt, raw, previousBookAt };
			let result = resolvePaperStopMarket({ ...args, quantity });
			if (i === 0 && result.ok) {
				const size = notionals[coin] / result.mid;
				result = resolvePaperStopMarket({ ...args, quantity: size });
				if (result.ok) quantity = size;
			}
			if (!result.ok) return { slotAt, code: result.code };
			previousBookAt = result.bookAt;
			valid++;
			return {
				...result,
				quantity,
				slotAt,
				receivedAt,
				delayMs: sentAt - slotAt,
				rttMs: receivedAt - sentAt,
				ageMs: receivedAt - result.bookAt,
			};
		});
		const cadences = [5000, 15000].map((cadenceMs) => {
			const rows = tape.filter((_, i) => i % (cadenceMs / step) === 0);
			const good = rows.filter((r) => r.ok);
			const median = (key) => {
				const v = good.map((r) => r[key]).sort((a, b) => a - b);
				return v.length
					? (v[Math.floor(v.length / 2)] + v[Math.ceil(v.length / 2) - 1]) / 2
					: null;
			};
			return {
				cadenceMs,
				planned: rows.length,
				valid: good.length,
				medianRttMs: median("rttMs"),
				medianAgeMs: median("ageMs"),
				medianSpreadBps: median("spreadBps"),
				sellDepth: good.filter((r) => r.sellVwap !== null).length,
				buyDepth: good.filter((r) => r.buyVwap !== null).length,
				probes:
					quantity === null ? null : probes(coin, rows, tape[0], cadenceMs),
			};
		});
		assets[coin] = {
			notional: notionals[coin],
			quantity,
			cadences,
			tape: tape.map(({ book, ...r }) => r),
		};
	}
	return { valid, complete: valid === count * coins.length, assets };
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const args = process.argv.slice(2);
	let capture;
	if (args.length === 1 && args[0] === "--public-once")
		capture = await captureStopMarket({ now: Date.now, sleep, request: fetch });
	else if (args.length === 2 && args[0] === "--replay")
		capture = JSON.parse(readFileSync(args[1], "utf8")).capture;
	else throw Error("EXPLICIT_MODE_REQUIRED");
	const report = replayStopMarket(capture);
	console.log(JSON.stringify({ capture, report }));
	if (!report.complete) process.exitCode = 2;
}
