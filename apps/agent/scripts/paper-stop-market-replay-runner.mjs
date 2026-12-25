import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	ABC_PROTOCOL,
	createStopMarketReplayActor,
	marketReplayDue,
} from "@dodash/models";
import {
	computeMarketReplay,
	marketReplaySourceHash,
	verifyMarketReplay,
} from "./paper-stop-market-replay-engine.mjs";
import { createMarketReplayReader } from "./paper-stop-market-replay-reader.mjs";
import { openMarketReplay } from "./paper-stop-market-replay-store.mjs";

const { products } = ABC_PROTOCOL;
const safeHash = (value) =>
	typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
const file = (dir) => join(dir, "market.sqlite");
// Only return allowlisted technical fields. No position, fills, cash or wire data.
export function marketReplayReport(dir) {
	const db = openMarketReplay(file(dir), { readOnly: true });
	try {
		const s = db.read(),
			events = db.events();
		const published = events.find((e) => e.type === "PUBLISHED");
		const verified = events.find((e) => e.type === "REPLAY_VERIFIED");
		const reservations = events.filter((e) => e.type === "RESERVE");
		return {
			protocol: "P2.1s",
			mode: s.public ? "PUBLIC_ONCE" : "INJECTED",
			status: s.status,
			code: s.code,
			startAt: s.startAt,
			closeAt: s.closeAt,
			publishedAt: s.publishedAt,
			firstSlotAt: s.firstSlotAt,
			lastAt: s.lastAt,
			events: events.length,
			candleReservations: reservations.filter((e) => e.kind === "CANDLE")
				.length,
			l2Reservations: reservations.filter((e) => e.kind === "L2").length,
			unresolved: s.inFlight.length,
			valid: s.valid,
			missed: s.missed,
			coverage: s.coverage,
			protectedCount: published
				? products.filter((id) => published.positions[id]).length
				: null,
			contacts: Object.values(s.contacts).filter(Boolean).length,
			sourceHash: s.sourceHash,
			checkpointHash: safeHash(published?.checkpointHash),
			traceHash: safeHash(published?.traceHash),
			bookHash: s.bookHash,
			resumedHash: safeHash(verified?.resumedHash),
			fullHash: safeHash(verified?.fullHash),
		};
	} finally {
		db.close();
	}
}
export async function runMarketReplay(
	dir,
	{
		now,
		sleep,
		request,
		signal,
		publicOnce = false,
		compute = computeMarketReplay,
		verify = verifyMarketReplay,
	},
) {
	const start = now();
	const actor = createStopMarketReplayActor().start();
	const first = {
		type: "START",
		now: start,
		...(publicOnce ? { public: true } : {}),
	};
	actor.send(first);
	let state = actor.getSnapshot().context.control;
	if (state.status !== "collecting") {
		actor.stop();
		throw Error("OUTSIDE_WINDOW");
	}
	let db,
		reader,
		last = start;
	function clock() {
		const t = now();
		if (!Number.isSafeInteger(t) || t < last) throw Error("CLOCK_REGRESSION");
		last = t;
		return t;
	}
	const stop = () => reader?.close();
	function guard() {
		if (state.status === "failed" || state.status === "halted")
			throw Error(state.code);
		if (reader?.limited()) throw Error("RATE_LIMIT");
		if (signal?.aborted) throw Error("STOP");
	}
	function append(event, at = clock()) {
		const e = { ...event, now: at };
		actor.send(e);
		state = db.append(e);
		if (!isDeepStrictEqual(state, actor.getSnapshot().context.control))
			throw Error("INVALID_JOURNAL");
		if (["failed", "halted"].includes(state.status)) throw Error(state.code);
	}
	async function batch(ids, kind, slotAt) {
		const jobs = ids.map(async (productId) => {
			guard();
			const key = { kind, productId, slotAt };
			const stamp = clock();
			if (kind === "L2" && stamp > slotAt + 500) {
				append({ type: "MISS", productId, slotAt }, stamp);
				return null;
			}
			append({ type: "RESERVE", ...key }, stamp);
			guard();
			if (kind === "CANDLE") {
				if (clock() > slotAt + 120000) throw Error("EXPIRED");
				const raw = await reader.candle(productId).catch(() => null);
				guard();
				append({ type: "RESULT", ...key, ok: !!raw });
				return raw;
			}
			const quote = await reader.book(
				productId,
				slotAt,
				state.publishedAt,
				state.positions[productId],
			);
			guard();
			const proof = quote
				? {
						ok: true,
						raw: quote.raw,
						sentAt: quote.sentAt,
						receivedAt: quote.receivedAt,
					}
				: { ok: false };
			append({ type: "RESULT", ...key, ...proof });
			return null;
		});
		const results = await Promise.allSettled(jobs);
		guard();
		for (const r of results) if (r.status === "rejected") throw r.reason;
		return results.map((r) => r.value);
	}
	try {
		mkdirSync(dir, { mode: 0o700 });
		db = openMarketReplay(file(dir));
		state = db.append(first);
		signal?.addEventListener("abort", stop, { once: true });
		guard();
		reader = createMarketReplayReader(start, request, clock);
		const responses = await batch(products, "CANDLE", state.closeAt);
		const sourceHash = marketReplaySourceHash(start, responses);
		append({ type: "GRID_VERIFIED", hash: sourceHash });
		const result = await compute(start, responses, dir);
		guard();
		if (result.sourceHash !== sourceHash) throw Error("MISMATCH");
		const { positions, bookHash, checkpointHash, traceHash } = result;
		append({
			type: "PUBLISHED",
			positions,
			hash: bookHash,
			checkpointHash,
			traceHash,
		});
		for (let i = 0; i < 12; i++) {
			const slotAt = state.firstSlotAt + i * 5000;
			const ids = products.filter((id) => marketReplayDue(state, id, slotAt));
			if (!ids.length) break;
			const delay = slotAt - clock();
			if (delay > 0) await sleep(delay, undefined, { signal });
			guard();
			await batch(ids, "L2", slotAt);
		}
		reader.close();
		append({ type: "OBSERVATION_ENDED" });
		const replay = await verify(dir);
		guard();
		if (
			replay.sourceHash !== sourceHash ||
			replay.traceHash !== traceHash ||
			replay.checkpointHash !== checkpointHash ||
			replay.bookHash !== bookHash
		)
			throw Error("MISMATCH");
		append({
			type: "REPLAY_VERIFIED",
			resumedHash: replay.resumedHash,
			fullHash: replay.fullHash,
		});
	} catch (error) {
		if (!db) throw Error("REFUSED");
		if (!["failed", "halted", "ended"].includes(state.status)) {
			const code = [
				"INVALID_SOURCE",
				"INVALID_STEP",
				"INVALID_JOURNAL",
				"EXPIRED",
				"MISMATCH",
			].includes(error.message)
				? error.message
				: "INVALID_SOURCE";
			const terminal = reader?.limited()
				? { type: "RATE_LIMIT" }
				: signal?.aborted
					? { type: "STOP" }
					: { type: "FAIL", code };
			const at = now();
			db.append({
				...terminal,
				now: Number.isSafeInteger(at) ? Math.max(last, at) : last,
			});
		}
	} finally {
		signal?.removeEventListener("abort", stop);
		reader?.close();
		actor.stop();
		db?.close();
	}
	return marketReplayReport(dir);
}
