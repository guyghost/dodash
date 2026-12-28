import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import {
	autonomousSharedProfile,
	STOP_DAY as grid,
	inspectAutonomousSharedNetwork,
} from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import {
	autonomousBook,
	autonomousRequest,
} from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { createAutonomousMarket } from "../../scripts/paper-stop-autonomous-market.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createAutonomousTransport } from "../../scripts/paper-stop-autonomous-transport.mjs";
import { recoverAutonomousRuntime } from "./cold.mjs";
import { rehearsal } from "./fixture.mjs";
import { createAutonomousJournal } from "./journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";

// Only the common DAY-shaped test target is reused. No fixed collector,
// address, simulated public capacity or evidence of live service is supplied.
const { target } = syntheticNetwork();
const proof = {
	...target,
	...autonomousSharedProfile,
	transportHash: digest("synthetic-direct"),
	validFrom: grid.startAt - 1,
	validUntil: target.leaseUntil,
	totalCost: 1,
};
const { allocation } = inspectAutonomousSharedNetwork(
	proof,
	target,
	{ ...proof },
	proof.validFrom,
);
const due = (n) => grid.firstDueAt + (n - 1) * grid.intervalMs;
const sol = "SOL-USD";

function disk() {
	const dir = mkdtempSync(join(tmpdir(), "shared-market-"));
	const file = join(dir, "owner.sqlite");
	let storage = createJournalStorage(file);
	onTestFinished(() => {
		storage.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return {
		storage,
		reopen() {
			storage.close();
			storage = createJournalStorage(file);
			return storage;
		},
	};
}
function nativeEngine() {
	const engine = createAutonomousEngine();
	onTestFinished(() => engine.close());
	return engine;
}
function debits(storage) {
	return storage.db
		.prepare("SELECT body FROM aj_budget ORDER BY seq")
		.all()
		.map((row) => JSON.parse(row.body));
}
function transport(options) {
	return createAutonomousTransport({
		startAt: grid.startAt,
		now: () => due(1),
		reserve: vi.fn(),
		check: () => true,
		deliver: vi.fn(),
		halt: vi.fn(),
		allocation,
		...options,
	});
}

it("V1: a shared allocation requires the weighted direct transport, never an equal-looking collector", () => {
	expect(allocation).toMatchObject({
		profile: "CLOUDFLARE_SHARED_V1",
		otherUnitsPerMinute: "UNKNOWN",
		guaranteed: false,
	});
	expect(Object.isFrozen(allocation)).toBe(true);
	const reserve = vi.fn(),
		request = vi.fn();
	const market = {
		startAt: grid.startAt,
		now: () => due(1),
		reserve,
		check: () => true,
		allocation,
	};
	expect(() => createAutonomousMarket({ ...market, request })).toThrow(
		"INVALID_CONFIG",
	);
	for (const pin of [
		allocation,
		{ ...allocation, egress: "fake", actualEgress: "fake" },
	]) {
		const collector = {
			allocation: pin,
			read: vi.fn(),
			reserve: vi.fn(),
			stop: vi.fn(),
		};
		expect(() =>
			createAutonomousMarket({ ...market, allocation: pin, collector }),
		).toThrow("BUDGET");
		expect(() => transport({ allocation: pin, collector, reserve })).toThrow(
			"BUDGET",
		);
		expect(collector.reserve).not.toHaveBeenCalled();
		expect(collector.read).not.toHaveBeenCalled();
	}
	expect(reserve).not.toHaveBeenCalled();
	expect(request).not.toHaveBeenCalled();
});

it("V1: journal and transport reject hidden or accessor-based substitutions before copying", async () => {
	const { storage } = disk();
	const get = vi.fn(() => allocation.transportHash);
	for (const pin of [
		Object.defineProperty({ ...allocation }, "egress", { value: "hidden" }),
		Object.defineProperty({ ...allocation }, "transportHash", { get }),
	]) {
		const j = createAutonomousJournal(storage, {
			allocation: pin,
			owner: "test",
		});
		expect(j.allocation).toBeNull();
		const reserve = vi.fn(),
			request = vi.fn();
		const t = transport({ allocation: pin, reserve, request });
		t.dispatch(
			grid.products.map((productId) => ({
				family: "CANDLE",
				slotAt: due(1),
				reservedAt: due(1),
				revision: 1,
				generation: 1,
				parentHash: "0".repeat(64),
				productId,
			})),
		);
		await t.drain();
		expect(t.reason()).toBe("BUDGET");
		expect(reserve).not.toHaveBeenCalled();
		expect(request).not.toHaveBeenCalled();
	}
	expect(get).not.toHaveBeenCalled();
});

it.each([1, 2])(
	"V1: lost reservation sync %i: no POST, no refund or replay after reopening SQLite",
	async (barrier) => {
		const db = disk();
		const request = vi.fn();
		const { journal, runtime, advance, ports } = await rehearsal(
			db.storage,
			{ close: vi.fn() },
			() => request,
			undefined,
			undefined,
			allocation,
		);
		await advance(due(1));
		let count = 0;
		db.storage.sync = async () => {
			if (++count === barrier) throw Error("UNCERTAIN");
		};
		await expect(runtime.tick()).rejects.toThrow("UNCERTAIN");
		await runtime.drain();
		expect(request).not.toHaveBeenCalled();
		expect(journal.head().state.code).toBe("UNCERTAIN");
		const storage = db.reopen();
		const next = createAutonomousJournal(storage, { ...ports, owner: "next" });
		const [debit] = debits(storage);
		expect(debit).toMatchObject({ units: 96, allocation });
		expect(next.history(due(1) + 60499)).toEqual(debit.group);
		expect(next.history(due(1) + 60500)).toEqual([]);
		await expect(next.recover()).rejects.toThrow("CONFLICT");
	},
);

it("V1/V2: unordered replies, safe cold replay and unchanged debits across owner or allocation changes", async () => {
	const db = disk(),
		engine = nativeEngine();
	const late = Promise.withResolvers();
	const { journal, runtime, advance, ports } = await rehearsal(
		db.storage,
		engine,
		(now) => {
			const source = autonomousRequest(grid.startAt, now);
			return async (url, options) => {
				if (JSON.parse(options.body).req.coin === "BTC") await late.promise;
				return source(url, options);
			};
		},
		undefined,
		undefined,
		allocation,
	);
	await advance(due(1));
	await runtime.tick();
	await yieldTurn();
	expect(journal.head().state.inFlight.map((a) => a.productId)).toEqual([
		"BTC-USD",
	]);
	late.resolve();
	await runtime.drain();
	const saved = journal.head(),
		history = journal.history();
	expect(saved.state).toMatchObject({
		code: "PUBLISHED",
		revision: 1,
		simulated: true,
	});
	await engine.close();
	const storage = db.reopen();
	const next = createAutonomousJournal(storage, { ...ports, owner: "next" });
	const other = createAutonomousJournal(storage, {
		...ports,
		owner: "other",
		allocation: { ...allocation, transportHash: digest("alternate") },
	});
	await expect(other.recover()).rejects.toThrow("BUDGET");
	const replay = await recoverAutonomousRuntime(next, ports.now());
	onTestFinished(() => replay.engine.close());
	expect(next.guard().state).toMatchObject({
		code: "RECOVERED",
		owner: "next",
		bookHash: saved.state.bookHash,
	});
	expect(next.history()).toEqual(history);
	const [debit] = debits(storage);
	expect(debit).toMatchObject({ units: 96, allocation });
	for (const pin of [
		allocation,
		{ ...allocation, otherUnitsPerMinute: 0 },
		{ ...allocation, egress: "fake" },
	]) {
		const reserve = vi.fn(),
			request = vi.fn();
		const t = transport({
			history: pin === allocation ? next.history() : [],
			reserve,
			request,
			allocation: pin,
		});
		t.dispatch(
			debit.group.map((a) => ({ ...a, generation: a.generation + 1 })),
		);
		await t.drain();
		expect(t.reason()).toBe("BUDGET");
		expect(reserve).not.toHaveBeenCalled();
		expect(request).not.toHaveBeenCalled();
	}
}, 60000);

// The native DAY fixture first publishes SOL exposure at C12. At C13 an L2
// and four candles share one reservation, with four available connections.
it.each(["429", "sale then 429", "stale L2"])(
	"V2 shared DAY: %s preserves proven economics and vetoes the whole mixed group",
	async (fault) => {
		const db = disk(),
			native = nativeEngine(),
			slot = due(13);
		const sale = fault === "sale then 429",
			stale = fault === "stale L2";
		const code = stale ? "UNCERTAIN" : "RATE_LIMIT";
		const alert = vi.fn(({ id, at }) => ({ id, ackAt: at }));
		const limit = Promise.withResolvers(),
			aborted = Promise.withResolvers(),
			late = Promise.withResolvers();
		const calls = [];
		const engine = {
			...native,
			async book(quote) {
				const result = await native.book(quote);
				if (result.fill) {
					// Simulate throttling *after* pricing a real fill but before its SQL write.
					limit.resolve({ status: 429 });
					await aborted.promise;
				}
				return result;
			},
		};
		function market(now, state) {
			const position = (id) => state().positions[id];
			const source = autonomousRequest(
				grid.startAt,
				now,
				position,
				(_, at) => at === slot,
			);
			return async (url, options) => {
				if (now() !== slot) return source(url, options);
				const query = JSON.parse(options.body),
					{ signal } = options;
				calls.push({ type: query.type, signal });
				if (calls.length === 1)
					signal.addEventListener("abort", aborted.resolve, { once: true });
				if (fault === "429" && calls.length === 4)
					limit.resolve({ status: 429 });
				if (query.type === "l2Book") {
					if (sale) return source(url, options);
					if (stale) {
						const raw = autonomousBook(
							{ ...position(sol), productId: sol },
							slot,
							true,
						);
						raw.time -= 2001;
						return Response.json(raw);
					}
				} else if (query.req.coin === "BTC") return limit.promise;
				const result = await source(url, options);
				await late.promise; // An uncooperative source ignores the abort.
				return result;
			};
		}
		const { journal, runtime, advance, ports } = await rehearsal(
			db.storage,
			engine,
			market,
			alert,
			undefined,
			allocation,
		);
		async function step(at) {
			await advance(at);
			await runtime.tick();
			await runtime.drain();
		}
		for (let i = 1; i <= 12; i++) await step(due(i));
		for (let at = due(12) + 5000; at < slot; at += 5000) await step(at);
		const before = journal.guard().state;
		expect(before.positions[sol]).toMatchObject({ side: "LONG", nextAt: slot });
		await step(slot);
		const head = journal.head();
		expect(head.state).toMatchObject({
			status: "halted",
			code,
			revision: 12,
			owner: null,
			simulated: true,
			summary: { sales: Number(sale) },
		});
		expect(calls[0].type).toBe("l2Book");
		expect(calls.every((c) => c.signal.aborted)).toBe(true);
		if (fault === "429") expect(calls).toHaveLength(4); // the queued fifth never left
		if (sale) {
			const sold = journal.confirmedRow(head.seq - 1).row;
			expect(sold.state.code).toBe("SOLD");
			expect(sold.event.fillHash).toBe(digest(sold.payload.fill));
			expect(head.state.bookHash).toBe(digest(sold.payload.book));
			expect(head.state.positions[sol]).toBeNull();
		} else {
			expect(head.state.bookHash).toBe(before.bookHash);
			expect(head.state.positions).toEqual(before.positions);
		}
		alert.mockClear();
		expect(await runtime.supervisor.pulse()).toBe("STOPPED");
		expect(alert).toHaveBeenCalledOnce();
		expect(alert.mock.calls[0][0]).toEqual({
			id: expect.any(String),
			status: "STOPPED",
			at: slot,
		});
		const count = calls.length;
		late.resolve();
		limit.resolve({ status: 429 });
		await yieldTurn();
		expect(await runtime.alarm()).toBe("STOPPED");
		await expect(runtime.tick()).rejects.toThrow("STOP");
		await runtime.drain();
		expect(calls).toHaveLength(count);
		expect(journal.head()).toEqual(head);
		const storage = db.reopen();
		expect(storage.db.prepare("SELECT code FROM release_veto").get().code).toBe(
			code,
		);
		const next = createAutonomousJournal(storage, { ...ports, owner: "next" });
		expect(next.snapshot().head).toEqual(head);
		await expect(next.recover()).rejects.toThrow("CONFLICT");
		const mixed = debits(storage).slice(-2);
		expect(mixed.map((d) => d.units)).toEqual([84, 2]);
		expect(mixed.map((d) => d.allocation)).toEqual([allocation, allocation]);
		expect(next.history(slot + 60499)).toHaveLength(sale ? 4 : 5);
		expect(next.history(slot + 60500)).toEqual([]);
	},
	120000,
);
