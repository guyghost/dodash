import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import {
	ABC_PROTOCOL,
	createStopMarketWindowActor,
	marketWindowDue,
} from "@dodash/models";
import {
	advanceMarketWindow,
	computeMarketWindow,
	marketWindowNextHash,
	marketWindowSourceHash,
	settleWindow,
	verifyMarketWindow,
} from "./paper-stop-market-window-engine.mjs";
import { createMarketWindowReader } from "./paper-stop-market-window-reader.mjs";
import { openMarketWindow } from "./paper-stop-market-window-store.mjs";

const { products, intervalMs } = ABC_PROTOCOL;
const file = (dir) => join(dir, "window.sqlite");
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const terminal = (s) => ["failed", "halted", "ended"].includes(s.status);
// Reassemble by product, not response order. Only persisted responses can drive C.
function candles(db, revision) {
	const events = db.events(),
		payloads = db.payloads();
	return products.map(
		(id) =>
			payloads[
				events.findIndex(
					(e) =>
						e.type === "RESULT" &&
						e.ok &&
						e.revision === revision &&
						e.productId === id,
				)
			],
	);
}
function inspect(dir, fn) {
	const db = openMarketWindow(file(dir), { readOnly: true });
	try {
		const s = db.read();
		for (const [revision, hash] of [
			[12, s.sourceHash],
			[13, s.nextSourceHash],
		]) {
			if (!hash) continue;
			const start = s.startAt + (revision - 12) * intervalMs;
			if (digest({ start, responses: candles(db, revision) }) !== hash)
				throw Error("INVALID_JOURNAL");
		}
		return fn(s, db.events());
	} finally {
		db.close();
	}
}
// Deliberately omit symbols, raw quotes, portfolio, prices, paths and error text.
export function marketWindowReport(dir) {
	return inspect(dir, (s, events) => {
		const published = events.find((e) => e.type === "PUBLISHED");
		const observers = Object.values(s.observers);
		const safeHash = (h) =>
			typeof h === "string" && /^[a-f0-9]{64}$/.test(h) ? h : null;
		const completed = events.some((e) => e.type === "SEAL");
		return {
			protocol: "P2.1u",
			mode: s.public ? "PUBLIC_ONCE" : "INJECTED",
			status: s.status,
			code: s.code,
			startAt: s.startAt,
			closeAt: s.closeAt,
			publishedAt: s.publishedAt,
			firstSlotAt: observers.length ? s.firstSlotAt : null,
			settledAt: events.find((e) => e.type === "SETTLED")?.now ?? null,
			advancedAt: events.find((e) => e.type === "ADVANCED")?.now ?? null,
			lastAt: s.lastAt,
			events: events.length,
			candleReservations: s.candles,
			l2Reservations: s.l2,
			unresolved: s.inFlight.length,
			protectedCount: published ? observers.length : null,
			valid: s.valid,
			missed: s.missed,
			coverage: !completed
				? "UNSEALED"
				: !observers.length
					? "NOT_REQUIRED"
					: s.missed
						? "PARTIAL"
						: "COMPLETE",
			contacts: observers.filter((o) => o.contact).length,
			sales: s.fills.length,
			sourceHash: s.sourceHash,
			checkpointHash: safeHash(published?.checkpointHash),
			traceHash: safeHash(published?.traceHash),
			bookHash: s.bookHash,
			settledHash: s.settledHash,
			nextSourceHash: s.nextSourceHash,
			advancedHash: s.advancedHash,
			verifiedHash: safeHash(events.find((e) => e.type === "VERIFIED")?.hash),
		};
	});
}

// Also usable after a restart. No transport, writer or clock is involved here.
export async function verifyWindowJournal(dir) {
	const { proof, hash, nextSourceHash } = inspect(dir, (s, events) => {
		if (!["verifying", "ended"].includes(s.status))
			throw Error("INVALID_JOURNAL");
		return {
			proof: events.slice(0, events.findIndex((e) => e.type === "SETTLED") + 1),
			hash: s.advancedHash,
			nextSourceHash: s.nextSourceHash,
		};
	});
	const { fullHash, resumedHash } = await verifyMarketWindow(
		dir,
		proof,
		nextSourceHash,
	);
	if (fullHash !== hash || resumedHash !== hash) throw Error("MISMATCH");
	return hash;
}
export async function runMarketWindow(
	dir,
	{ now, sleep, request, signal, publicOnce = false },
) {
	if (
		typeof request !== "function" ||
		typeof sleep !== "function" ||
		typeof now !== "function" ||
		typeof publicOnce !== "boolean"
	)
		throw Error("REFUSED");
	const actor = createStopMarketWindowActor().start();
	const start = now();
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
	let last = start,
		db,
		reader;
	function clock() {
		const at = now();
		if (!Number.isSafeInteger(at) || at < last) throw Error("EXPIRED");
		last = at;
		return at;
	}
	const stop = () => reader?.close();
	function guard() {
		if (terminal(state)) throw Error(state.code);
		if (reader?.limited()) throw Error("RATE_LIMIT");
		if (signal?.aborted) throw Error("STOP");
	}
	function append(event, payload = null) {
		guard();
		const e = { ...event, now: clock() };
		state = db.append(e, payload);
		actor.send(e);
		if (!same(state, actor.getSnapshot().context.control))
			throw Error("INVALID_JOURNAL");
		if (state.status !== "ended") guard();
	}
	async function waitFor(at) {
		let delay = at - clock();
		while (delay > 0) {
			await sleep(delay, undefined, { signal });
			guard();
			delay = at - clock();
		}
	}
	async function batch(ids, revision, slotAt) {
		const jobs = ids.map(async (productId) => {
			guard();
			const key = slotAt ? { productId, slotAt } : { productId, revision };
			if (slotAt && clock() > slotAt + 500) {
				append({ type: "MISS", ...key });
				return;
			}
			append({ type: slotAt ? "RESERVE_L2" : "RESERVE", ...key });
			const frame = await reader.read(state, productId);
			guard();
			if (!slotAt) {
				append({ type: "RESULT", ...key, ok: !!frame }, frame);
				return;
			}
			if (!frame) {
				append({ type: "MISS", ...key });
				return;
			}
			const { raw, sentAt, receivedAt } = frame;
			append({ type: "BOOK", ...key, raw, sentAt, receivedAt });
		});
		const results = await Promise.allSettled(jobs);
		guard();
		for (const result of results)
			if (result.status === "rejected") throw result.reason;
	}
	try {
		mkdirSync(dir, { mode: 0o700 });
		db = openMarketWindow(file(dir));
		if (!same(db.append(first), state)) throw Error("INVALID_JOURNAL");
		reader = createMarketWindowReader(start, request, clock);
		signal?.addEventListener("abort", stop, { once: true });
		await batch(products, 12);
		const responses = candles(db, 12);
		append({
			type: "GRID_VERIFIED",
			hash: marketWindowSourceHash(start, responses),
		});
		const parent = await computeMarketWindow(start, responses, dir);
		if (
			parent.sourceHash !== state.sourceHash ||
			digest(parent.step) !== parent.bookHash
		)
			throw Error("MISMATCH");
		append({
			type: "PUBLISHED",
			book: parent.step.book,
			hash: parent.bookHash,
			traceHash: parent.traceHash,
			checkpointHash: parent.checkpointHash,
		});
		for (
			let slot = state.firstSlotAt;
			slot < state.closeAt + intervalMs;
			slot += 5000
		) {
			const ids = products.filter((id) => marketWindowDue(state, id, slot));
			if (!ids.length) break;
			await waitFor(slot);
			await batch(ids, 12, slot);
		}
		append({ type: "SEAL" });
		const { book, fills } = await settleWindow(dir, db.events());
		append({ type: "SETTLED", fills, hash: digest(book) }, book);
		const proof = db.events();
		await waitFor(state.closeAt + 360000);
		await batch(products, 13);
		reader.close();
		const next = candles(db, 13);
		append({
			type: "NEXT_GRID_VERIFIED",
			hash: marketWindowNextHash(dir, next),
		});
		const advanced = await advanceMarketWindow(dir, proof, next);
		if (advanced.nextSourceHash !== state.nextSourceHash)
			throw Error("MISMATCH");
		append({ type: "ADVANCED", hash: advanced.bookHash }, advanced.step);
		append({ type: "VERIFIED", hash: await verifyWindowJournal(dir) });
	} catch (error) {
		if (!db) throw Error("REFUSED");
		if (!terminal(state)) {
			const code = [
				"INVALID_SOURCE",
				"INVALID_BOOK",
				"INVALID_STEP",
				"INVALID_SETTLEMENT",
				"INVALID_JOURNAL",
				"EXPIRED",
				"MISMATCH",
			].includes(error?.message)
				? error.message
				: "INVALID_JOURNAL";
			const failure = reader?.limited()
				? { type: "RATE_LIMIT" }
				: signal?.aborted
					? { type: "STOP" }
					: { type: "FAIL", code };
			const at = now();
			db.append({
				...failure,
				now: Number.isSafeInteger(at) ? Math.max(last, at) : last,
			});
		}
	} finally {
		signal?.removeEventListener("abort", stop);
		stop();
		actor.stop();
		db?.close();
	}
	return marketWindowReport(dir);
}
