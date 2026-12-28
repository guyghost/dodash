import { setImmediate as yieldTurn } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { STOP_DAY } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import {
	coldAutonomousReplay,
	createLocalAudit,
	recoverAutonomousRuntime,
} from "./cold.mjs";
import { rehearsal } from "./fixture.mjs";
import { createAutonomousJournal } from "./journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { createNetworkCollector } from "./network-collector.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";
import { createAutonomousRuntime } from "./runtime.mjs";

const start = STOP_DAY.startAt;
const wake = (n) => start + n * STOP_DAY.intervalMs + STOP_DAY.wakeDelayMs;
async function until(journal, condition) {
	for (let i = 0; i < 500; i++) {
		const { state } = journal.head();
		if (!state.owner) throw Error(state.code);
		if (condition(state)) return;
		await yieldTurn();
	}
	throw Error("INCOMPLETE");
}
function store() {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	return storage;
}
function privateMarket(requestFor, options = {}) {
	const { db } = store();
	return {
		createCollector(now, state) {
			return createNetworkCollector({
				...syntheticNetwork(),
				db,
				now,
				collectorNow: now,
				checkOwner(attempt) {
					const s = state();
					return (
						s.simulated &&
						s.owner === "sim-owner" &&
						s.watchUntil > now() &&
						s.inFlight.some((a) => same(a, attempt))
					);
				},
				request: requestFor(now, state),
				...options,
			});
		},
	};
}
it.each(["direct", "collector"])(
	"V2/V3: %s keeps six L2 slots live through a delayed candle and sells during C13 before publication and cold replay",
	async (path) => {
		const storage = store();
		const native = createAutonomousEngine();
		onTestFinished(() => native.close());
		const candle = Promise.withResolvers(),
			calculation = Promise.withResolvers();
		const engine = {
			...native,
			async candidate(batch) {
				const step = await native.candidate(batch);
				if (step.book.revision === 13) await calculation.promise;
				return step;
			},
		};
		const calls = [];
		const source = (now, state) => {
			const market = autonomousRequest(
				start,
				now,
				(id) => state().positions[id],
				(_, slot) => slot === wake(13) + 35000,
			);
			return async (url, init) => {
				const q = JSON.parse(init.body);
				calls.push({ type: q.type, at: now() });
				const result = await market(url, init);
				if (
					q.type === "candleSnapshot" &&
					now() === wake(13) &&
					q.req.coin === "SOL"
				)
					await candle.promise;
				return result;
			};
		};
		const { journal, runtime, advance, ports } = await rehearsal(
			storage,
			engine,
			path === "collector" ? privateMarket(source) : source,
		);
		for (let n = 1; n <= 12; n++) {
			await advance(wake(n));
			await runtime.tick();
			await runtime.drain();
			expect(journal.head().state).toMatchObject({
				revision: n,
				code: "PUBLISHED",
			});
		}
		expect(journal.head().state.positions["SOL-USD"]).not.toBeNull();
		while (journal.head().state.nextAt < wake(13)) {
			const slot = journal.head().state.nextAt;
			expect(slot).not.toBeNull();
			await advance(slot);
			await runtime.tick();
			await runtime.drain();
		}
		for (let i = 0; i <= 6; i++) {
			await advance(wake(13) + i * 5000);
			await runtime.tick();
			await until(
				journal,
				(s) => s.inFlight.length === 1 && s.inFlight[0].family === "CANDLE",
			);
		}
		candle.resolve();
		await until(journal, (s) => s.status === "computing");
		await advance(wake(13) + 35000);
		await runtime.tick();
		await until(journal, (s) => s.summary.sales === 1);
		calculation.resolve();
		await runtime.drain();
		const { state, root, seq } = journal.head();
		expect(state).toMatchObject({
			revision: 13,
			code: "PUBLISHED",
			summary: { sales: 1, rejected: 1 },
			positions: { "SOL-USD": null },
		});
		expect(await coldAutonomousReplay(journal)).toMatchObject({
			seq,
			head: root,
			bookHash: state.bookHash,
		});
		expect(calls.slice(0, 4)).toEqual(
			Array(4).fill({ type: "candleSnapshot", at: wake(1) }),
		);
		const mixed = calls.filter((c) => c.at === wake(13)).map((c) => c.type);
		expect(mixed[0]).toBe("l2Book");
		expect(mixed.slice(-4)).toEqual(Array(4).fill("candleSnapshot"));
		if (ports.collector) {
			const debits = storage.db
				.prepare("select body from aj_budget order by seq")
				.all()
				.map((row) => JSON.parse(row.body));
			expect(
				debits.every((d) => same(d.allocation, ports.collector.allocation)),
			).toBe(true);
			expect(ports.collector.inspect()).toEqual({
				reserved: calls.length,
				claimed: calls.length,
				units: debits.reduce((n, d) => n + d.units, 0),
				code: null,
				stopped: false,
			});
			expect(state.simulated).toBe(true);
		}
		await runtime.control.stop();
		if (ports.collector) expect(ports.collector.inspect().code).toBe("STOP");
		expect(journal.head().state).toMatchObject({
			code: "STOP",
			bookHash: state.bookHash,
			summary: { sales: 1 },
		});
	},
	120000,
);

it("V3: safe owner transfer replays the book and old owner loses dispatch authority", async () => {
	const storage = store();
	const native = createAutonomousEngine();
	onTestFinished(() => native.close());
	let audit, early;
	const { ports, journal, runtime, advance } = await rehearsal(
		storage,
		native,
		(now, state) =>
			autonomousRequest(start, now, (id) => state().positions[id]),
		undefined,
		(j) => {
			audit = createLocalAudit(j);
			return {
				...audit,
				checkpoint(head) {
					early = audit.checkpoint(head);
					return early;
				},
			};
		},
	);
	try {
		await advance(wake(1));
		expect(await runtime.firstSlice()).toBe("SCHEDULED");
		const proof = await early;
		expect(proof.head).toBe(journal.guard().root);
		expect(await audit.cold()).toMatchObject(proof);
	} finally {
		await audit.close();
	}
	await native.close();
	const successor = createAutonomousJournal(storage, {
		...ports,
		owner: "sim-next",
	});
	const replay = await recoverAutonomousRuntime(successor, ports.now());
	onTestFinished(() => replay.engine.close());
	expect(() => journal.guard()).toThrow("CONFLICT");
	const next = createAutonomousRuntime({
		...ports,
		journal: successor,
		engine: replay.engine,
		replay,
	});
	expect(successor.head().state).toMatchObject({
		revision: 1,
		owner: "sim-next",
		code: "RECOVERED",
	});
	expect(await next.alarm()).toBe("DUPLICATE");
	await advance(wake(1) + 60000);
	expect(await next.alarm()).toBe("SCHEDULED");
	await next.control.stop();
	expect(successor.head().state.code).toBe("STOP");
}, 60000);

it.each(["STOP", "RATE_LIMIT", "UNCERTAIN"])(
	"V3: %s tears down computation, leaves debits, and rejects late publication",
	async (code) => {
		const storage = store();
		let closed = 0,
			departures = 0;
		const job = Promise.withResolvers();
		const engine = {
			close: async () => {
				closed++;
				job.reject(Error("STOP"));
			},
			parent: () => null,
			candidate: () => job.promise,
		};
		job.promise.catch(() => {});
		const { journal, runtime, advance } = await rehearsal(
			storage,
			engine,
			(now) => {
				const mock = autonomousRequest(start, now);
				return (url, options) => {
					departures++;
					return code === "RATE_LIMIT" ? { status: 429 } : mock(url, options);
				};
			},
		);
		await advance(wake(1));
		await runtime.tick();
		if (code !== "RATE_LIMIT") {
			await until(journal, (s) => s.status === "computing");
			if (code === "STOP") await runtime.control.stop();
			else job.reject(Error("UNCERTAIN"));
		}
		await runtime.drain();
		expect(closed).toBe(1);
		expect(departures).toBe(4);
		expect(journal.history()).toHaveLength(4);
		expect(journal.head().state).toMatchObject({
			code,
			revision: 0,
			owner: null,
		});
		expect(await storage.getAlarm()).toBeNull();
	},
);

it("V3: a lost collector receipt vetoes the owner, retains every debit and blocks a replacement route", async () => {
	const storage = store();
	const config = {
		async link(command, accept) {
			await accept(command);
			throw Error("interrupted");
		},
	};
	const engine = { close: async () => {} };
	const { journal, runtime, advance, ports } = await rehearsal(
		storage,
		engine,
		privateMarket((now) => autonomousRequest(start, now), config),
	);
	const alternate = {
		...ports.allocation,
		egress: "a".repeat(64),
		actualEgress: "a".repeat(64),
	};
	expect(() =>
		createAutonomousRuntime({
			...ports,
			allocation: alternate,
			engine,
			journal,
		}),
	).toThrow("BUDGET");
	await advance(wake(1));
	await runtime.tick();
	await runtime.drain();
	expect(journal.head().state).toMatchObject({
		code: "UNCERTAIN",
		owner: null,
		revision: 0,
		simulated: true,
	});
	expect(ports.collector.inspect()).toEqual({
		reserved: 4,
		claimed: 4,
		units: 96,
		stopped: true,
		code: "UNCERTAIN",
	});
	expect(journal.history(wake(1) + 60499)).toHaveLength(4);
	const reopen = (allocation) =>
		createAutonomousJournal(storage, {
			...ports,
			allocation,
			owner: "sim-next",
		}).snapshot();
	expect(reopen(ports.allocation).head).toEqual(journal.head());
	expect(() => reopen(alternate)).toThrow("BUDGET");
});
