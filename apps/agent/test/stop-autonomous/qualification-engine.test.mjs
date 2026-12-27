import {
	autonomousPolicy,
	continuousBatch,
	autonomousQualificationImage as image,
	autonomousQualificationOwner as owner,
} from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { autonomousBook } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { enduranceCandles } from "../abc-endurance/fixture.ts";
import { createJournalStorage } from "./journal-node.mjs";
import {
	qualificationBatch,
	qualificationIdentity,
	qualificationQuote,
	replayQualificationArchive,
	runQualificationSegment,
} from "./qualification-engine.mjs";
import { qualificationJournal } from "./qualification-journal.mjs";
import { endpoint, identity, reply, wireHead } from "./wire.mjs";

const probeAt = Date.UTC(2026, 11, 28),
	version = "09163efa-ad61-4974-90b3-d7a76c966133";
async function ready() {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	const journal = qualificationJournal(storage);
	await journal.append({
		type: "TICK",
		at: probeAt,
		probeAt,
		owner,
		version,
		image,
		scheduledTime: probeAt,
	});
	await journal.append({
		type: "START",
		at: probeAt + 1,
		running: false,
		alarmAt: probeAt + 360000,
	});
	await journal.append({
		type: "READY",
		at: probeAt + 2,
		status: 403,
		bytes: 0,
		attempts: 1,
	});
	const life = new AbortController();
	const options = { journal, signal: life.signal, now: () => probeAt + 3 };
	return { storage, journal, life, options };
}
function nativePort(journal) {
	const engine = createAutonomousEngine();
	onTestFinished(() => engine.close());
	const wire = wireHead(identity(qualificationIdentity()), 1);
	let step;
	const request = vi.fn(async (url, init) => {
		expect(url).toBe(endpoint);
		expect(init).toMatchObject({
			method: "POST",
			credentials: "omit",
			redirect: "error",
		});
		const { kind, data } = JSON.parse(init.body);
		const frame = wire.reserve(kind, data);
		expect(init.body).toBe(JSON.stringify(frame));
		const { state, rows } = journal.read();
		expect(state.phase).toBe("pending");
		expect(rows.at(-1).payload.digest).toBe(frame.digest);
		let result;
		if (kind === "CANDIDATE") step = result = await engine.candidate(data);
		else if (kind === "PUBLISH") result = await engine.publish(step);
		else result = await engine.book(data);
		wire.accept(frame, result);
		return Response.json(
			reply(
				frame,
				kind === "BOOK" && !result.fill
					? { unchanged: frame.parentHash }
					: result,
			),
		);
	});
	return { request, destroy: vi.fn() };
}

it("V2: fresh client reconstructs C2 solely from the confirmed archive, then sells once and seals C3 on the same native engine", async () => {
	const { storage, journal, options } = await ready();
	const port = nativePort(journal);
	await runQualificationSegment({ ...options, port });
	const prefix = journal.read();
	expect(prefix.state).toMatchObject({
		phase: "checkpoint",
		seq: 4,
		generation: 3,
		sales: 0,
		revision: 2,
	});
	expect(port.request).toHaveBeenCalledTimes(4);
	await expect(runQualificationSegment({ ...options, port })).rejects.toThrow(
		"INVALID_PROOF",
	);
	const checkpoint = await replayQualificationArchive(prefix);
	const sol = checkpoint.book.pockets["SOL-USD"];
	for (const hit of [false, true]) {
		const quote = qualificationQuote(checkpoint.book, hit);
		expect(quote.raw).toEqual(
			autonomousBook(
				{
					productId: "SOL-USD",
					stop: sol.protection.stopLossPrice,
					quantity: sol.portfolio.positionQuantity,
				},
				quote.slotAt,
				hit,
			),
		);
	}
	const reopened = qualificationJournal(storage);
	const { bookHash, generation } = prefix.state;
	const resumed = await reopened.append({
		type: "RESUME",
		at: options.now(),
		root: prefix.root,
		owner,
		version,
		probeAt,
		generation,
		bookHash,
	});
	for (const corrupt of [
		(copy) =>
			copy.rows[4].payload.result.book.pockets["SOL-USD"].portfolio.cash++,
		(copy) => copy.state.generation++,
		(copy) => copy.rows.splice(6, 1),
		(copy) => (copy.root = bookHash),
	]) {
		const copy = structuredClone(resumed);
		corrupt(copy);
		await expect(
			runQualificationSegment({
				...options,
				journal: { read: () => copy },
				port,
			}),
		).rejects.toThrow();
	}
	// Forge a syntactically valid alternate bootstrap and recompute every
	// affected hash and receipt. Only reconstructing the true input catches it.
	const alternate = await ready();
	const rows = structuredClone(prefix.rows);
	const frame = rows[3].payload;
	frame.data.series[0].candles[0].volume++;
	frame.data = continuousBatch(frame.data.series);
	delete frame.digest;
	frame.digest = digest(frame);
	rows[3].event.requestHash = frame.digest;
	rows[4].payload = reply(frame, rows[4].payload.result);
	rows[4].event.requestHash = frame.digest;
	rows[4].event.responseHash = rows[4].payload.digest;
	for (const { event, payload } of rows.slice(3))
		await alternate.journal.append(event, payload);
	const switched = alternate.journal.read();
	expect(switched.state).toEqual(prefix.state);
	expect(switched.root).not.toBe(prefix.root);
	await alternate.journal.append({
		...resumed.rows.at(-1).event,
		root: switched.root,
	});
	await expect(
		runQualificationSegment({ ...alternate.options, port }),
	).rejects.toThrow("MISMATCH");
	expect(port.request).toHaveBeenCalledTimes(4);
	await runQualificationSegment({ ...options, journal: reopened, port });
	const sealed = reopened.read();
	expect(sealed.state).toMatchObject({
		phase: "sealed",
		generation: 5,
		revision: 3,
		sales: 1,
		seq: 8,
		checkpointRoot: prefix.root,
	});
	const archive = await replayQualificationArchive(sealed);
	expect(archive.steps).toHaveLength(3);
	expect(digest(archive.book)).toBe(sealed.state.bookHash);
	expect(archive.fill.quantity).toBe(sol.portfolio.positionQuantity);
	expect(archive.fill.fee).toBeCloseTo(
		archive.fill.quantity * archive.fill.price * 0.0006,
		10,
	);
	expect(archive.book.pockets["SOL-USD"]).toMatchObject({
		lastTradeAt: checkpoint.book.closeAt + 120020,
		portfolio: { cash: archive.fill.cash, positionQuantity: 0 },
		protection: null,
	});
	expect(
		port.request.mock.calls.map(([, init]) => JSON.parse(init.body).seq),
	).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
	expect(port.destroy).not.toHaveBeenCalled();
	// A second fee with a valid wire digest must not be journaled as a sale.
	const bad = await ready();
	for (const { event, payload } of resumed.rows.slice(3))
		await bad.journal.append(event, payload);
	const doubled = structuredClone(sealed.rows[15].payload.result);
	doubled.fill.fee *= 2;
	const altered = {
		request: vi.fn(async (_, init) => {
			const request = JSON.parse(init.body);
			return Response.json(
				reply(
					request,
					request.seq === 5 ? { unchanged: request.parentHash } : doubled,
				),
			);
		}),
	};
	await expect(
		runQualificationSegment({ ...bad.options, port: altered }),
	).rejects.toThrow("MISMATCH");
	expect(altered.request).toHaveBeenCalledTimes(2);
	expect(bad.journal.read().state).toMatchObject({
		phase: "pending",
		seq: 5,
		sales: 0,
	});
}, 60000);

it("V2: portable 201-row bootstrap and both connectors match the historical parity profile byte for byte", () => {
	for (const revision of [1, 2, 3]) {
		const current = enduranceCandles(revision - 1);
		const previous = revision > 1 && enduranceCandles(revision - 2);
		const batch = continuousBatch(
			autonomousPolicy.products.map((productId) => ({
				productId,
				candles: previous
					? [previous[productId].at(-1), ...current[productId]]
					: current[productId],
			})),
		);
		expect(JSON.stringify(qualificationBatch(revision))).toBe(
			JSON.stringify(batch),
		);
	}
});

it.each(["sync", "expiry", "abort"])(
	"V2: %s while reserving never starts an unconfirmed POST or reopens pending",
	async (fault) => {
		const { storage, options, journal, life } = await ready();
		const port = { request: vi.fn(), destroy: vi.fn() };
		storage.sync = async () => {
			if (fault === "sync") throw Error("storage");
			if (fault === "expiry") options.now = () => probeAt + 300000;
			if (fault === "abort") life.abort();
		};
		await expect(
			runQualificationSegment({ ...options, now: () => options.now(), port }),
		).rejects.toThrow();
		expect(journal.read().state.phase).toBe("pending");
		await expect(runQualificationSegment({ ...options, port })).rejects.toThrow(
			"INVALID_PROOF",
		);
		expect(port.request).not.toHaveBeenCalled();
	},
);

it("V2: STOP cancels a lost response after a single durable reservation, without retry", async () => {
	const { journal, life, options } = await ready();
	const started = Promise.withResolvers();
	const port = {
		request: vi.fn((_url, init) => {
			started.resolve(init.signal);
			return new Promise(() => {});
		}),
		destroy: vi.fn(),
	};
	const job = runQualificationSegment({ ...options, port });
	const signal = await started.promise;
	life.abort();
	await expect(job).rejects.toThrow("STOP");
	expect(signal.aborted).toBe(true);
	expect(journal.read().state).toMatchObject({
		phase: "pending",
		seq: 0,
		pending: { seq: 1 },
	});
	expect(port.request).toHaveBeenCalledOnce();
});
