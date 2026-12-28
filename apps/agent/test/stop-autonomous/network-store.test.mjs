import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STOP_DAY as grid } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createNetworkStore } from "./network-store.mjs";

const run = "PAPER-C-20270131-v1",
	routeHash = "a".repeat(64),
	parentHash = "b".repeat(64),
	first = grid.firstDueAt,
	next = first + grid.intervalMs;
const allocation = Object.freeze({
	egress: routeHash,
	actualEgress: routeHash,
	verified: true,
	validFrom: grid.startAt,
	validUntil: grid.endAt + 350000,
	leaseUntil: grid.endAt + 300000,
	unitsPerMinute: 192,
	otherUnitsPerMinute: 0,
	costsKnown: true,
});
const options = { run, routeHash, allocation };
function vector(
	slotAt = first,
	family = "CANDLE",
	revision = 1,
	generation = 1,
) {
	return Object.freeze(
		grid.products.map((productId) =>
			Object.freeze({
				family,
				productId,
				slotAt,
				generation,
				revision,
				parentHash,
				reservedAt: slotAt,
			}),
		),
	);
}
const candles = vector(),
	mixed = Object.freeze([
		...vector(next, "CANDLE", 2, 3),
		...vector(next, "L2", 1, 3),
	]);
function fixture(file = false) {
	const folder = file ? mkdtempSync(join(tmpdir(), "collector-")) : null;
	const connections = [];
	const open = () => {
		const db = new DatabaseSync(
			folder ? join(folder, "anti-duplicate.db") : ":memory:",
		);
		connections.push(db);
		return db;
	};
	onTestFinished(() => {
		for (const db of connections) if (db.isOpen) db.close();
		if (folder) rmSync(folder, { recursive: true, force: true });
	});
	const db = open();
	return { db, open, store: createNetworkStore(db, options) };
}
it("predebits the full vector, even when only one member is claimed and no response arrives", () => {
	const { db, open, store } = fixture(true);
	expect(store.reserve(candles, first)).toEqual(candles);
	expect(store.claim(candles[1], first + 500)).toBe(true);
	expect(store.inspect()).toEqual({
		reserved: 4,
		claimed: 1,
		units: 96,
		stopped: false,
		code: null,
	});
	db.close();
	const nextStore = createNetworkStore(open(), options);
	expect(() => nextStore.claim(candles[1], first + 500)).toThrow(
		"INVALID_JOURNAL",
	);
	expect(() => nextStore.reserve(candles, first + 500)).toThrow("BUDGET");
	expect(nextStore.reserve(mixed, next)).toEqual(mixed);
	for (const a of mixed.toReversed())
		expect(nextStore.claim(a, next + 1)).toBe(true);
	expect(nextStore.inspect()).toEqual({
		reserved: 12,
		claimed: 9,
		units: 188,
		stopped: false,
		code: null,
	});
});
it("two live connections see one claim, one immutable route and a first-wins veto", () => {
	const { store, open } = fixture(true);
	const other = createNetworkStore(open(), options);
	store.reserve(candles, first);
	expect(() => other.reserve(vector(first, "CANDLE", 1, 2), first)).toThrow(
		"BUDGET",
	);
	expect(other.claim(candles[0], first)).toBe(true);
	expect(() => store.claim(candles[0], first)).toThrow("INVALID_JOURNAL");
	expect(store.stop("RATE_LIMIT", first + 1)).toBe("RATE_LIMIT");
	expect(other.stop("STOP", first + 2)).toBe("RATE_LIMIT");
	for (const x of [store, other, createNetworkStore(open(), options)]) {
		expect(() => x.reserve(mixed, next)).toThrow("RATE_LIMIT");
		expect(() => x.claim(candles[1], first + 3)).toThrow("RATE_LIMIT");
		expect(x.inspect()).toEqual({
			reserved: 4,
			claimed: 1,
			units: 96,
			stopped: true,
			code: "RATE_LIMIT",
		});
	}
});
it("serializes competing writers; a lock error never confers a claim or rolls back an ambient transaction", () => {
	const { db, store, open } = fixture(true);
	const other = createNetworkStore(open(), options);
	store.reserve(candles, first);
	db.exec("BEGIN IMMEDIATE");
	expect(() => other.claim(candles[0], first)).toThrow("INVALID_JOURNAL");
	expect(() => store.claim(candles[1], first)).toThrow();
	expect(db.isTransaction).toBe(true);
	db.exec("ROLLBACK");
	expect(store.inspect().claimed).toBe(0);
});
it("keeps all 48 recent L2 debits through the latest possible dispatch across a restart", () => {
	const { db, open, store } = fixture(true);
	for (let t = next - 60000; t < next; t += 5000) {
		const group = vector(t, "L2");
		store.reserve(group, t);
		store.claim(group[0], t);
	}
	db.close();
	const again = createNetworkStore(open(), options);
	expect(() => again.reserve(mixed, next + 499)).toThrow("BUDGET");
	expect(again.inspect()).toMatchObject({
		units: 96,
		reserved: 48,
		claimed: 12,
	});
	expect(again.reserve(mixed, next + 500)).toEqual(mixed);
	expect(again.claim(mixed[7], next + 500)).toBe(true);
});
it("replays only bound receipts and retains their upper bound through +249 ms, not +250", () => {
	const { db, open, store } = fixture(true);
	for (let t = next - 60000; t < next; t += 5000) {
		const group = vector(t, "L2");
		store.reserve(group, t);
		for (const a of group) store.claim(a, t);
		for (const a of group) {
			const receipt = {
				type: "RESULT",
				now: t + 300,
				routeHash,
				keyHash: digest([run, routeHash, a]),
				sentAt: t + 200,
				skewMs: 50,
			};
			expect(() =>
				store.confirm(a, { ...receipt, routeHash: parentHash }),
			).toThrow("MISMATCH");
			expect(() =>
				store.confirm(a, { ...receipt, keyHash: parentHash }),
			).toThrow("MISMATCH");
			expect(store.confirm(a, receipt)).toBe(true);
			expect(() => store.confirm(a, receipt)).toThrow("INVALID_JOURNAL");
		}
	}
	db.close();
	const again = createNetworkStore(open(), options);
	expect(() => again.reserve(mixed, next + 249)).toThrow("BUDGET");
	expect(again.reserve(mixed, next + 250)).toEqual(mixed);
	expect(again.inspect()).toMatchObject({
		reserved: 56,
		claimed: 48,
		units: 188,
	});
});
it("binds a claim to every field, including generation and parent, and checks monotonic time and the inclusive dispatch bound", () => {
	const { store } = fixture();
	const a = candles[0];
	expect(() => store.claim(a, first)).toThrow();
	store.reserve(candles, first + 25);
	for (const delta of [
		{ generation: 2 },
		{ revision: 2 },
		{ reservedAt: first + 1 },
		{ parentHash: "d".repeat(64) },
		{ slotAt: next },
		{ family: "L2" },
		{ productId: "DOGE-USD" },
		{ extra: true },
	])
		expect(() => store.claim({ ...a, ...delta }, first + 25)).toThrow();
	expect(() => store.claim(a, first + 24)).toThrow("INVALID_TIME");
	expect(() => store.claim(a, first + 501)).toThrow("EXPIRED");
	expect(store.claim({ ...a }, first + 500)).toBe(true);
	expect(store.inspect().claimed).toBe(1);
});
it("rejects partial, malformed and stale groups atomically; cannot split a shared slot into later vectors", () => {
	const { store } = fixture();
	for (const group of [
		[],
		candles.slice(0, 3),
		candles.toReversed(),
		[...candles, candles[0]],
		vector(first, "L2"),
		vector(next, "CANDLE", 1),
		[...mixed.slice(0, 7), { ...mixed[7], sentAt: next }],
		mixed.map((a, i) => (i === 4 ? { ...a, generation: 2 } : a)),
	])
		expect(() => store.reserve(group, group[0]?.slotAt ?? first)).toThrow();
	expect(() => store.reserve(candles, first - 1)).toThrow("INVALID_TIME");
	expect(() => store.reserve(candles, first + 501)).toThrow("EXPIRED");
	expect(store.inspect().reserved).toBe(0);
	const books = vector(next, "L2");
	store.reserve(books.slice(0, 2), next);
	expect(() => store.reserve(books.slice(2), next)).toThrow("BUDGET");
	expect(store.inspect().reserved).toBe(2);
});
it("pins run, route and the exact allocation to the dedicated SQLite journal", () => {
	const { db } = fixture();
	const other = "d".repeat(64);
	for (const delta of [
		{ run: "SIM-PAPER-C" },
		{ routeHash: "0".repeat(64) },
		{
			routeHash: other,
			allocation: { ...allocation, egress: other, actualEgress: other },
		},
		{ allocation: { ...allocation, leaseUntil: allocation.leaseUntil - 1 } },
	])
		expect(() => createNetworkStore(db, { ...options, ...delta })).toThrow();
	for (const delta of [
		{ verified: false },
		{ costsKnown: false },
		{ actualEgress: other },
		{ unitsPerMinute: 191 },
		{ unitsPerMinute: 193 },
		{ otherUnitsPerMinute: 1 },
		{ validUntil: allocation.leaseUntil - 1 },
		{ extra: true },
	])
		expect(() =>
			createNetworkStore(db, {
				...options,
				allocation: { ...allocation, ...delta },
			}),
		).toThrow("BUDGET");
	expect(
		db.prepare("SELECT run,routeHash FROM network_head").get(),
	).toMatchObject({ run, routeHash });
});
it("checks lease again on claim and does not block a later STOP outside the lease", () => {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const store = createNetworkStore(db, {
		...options,
		allocation: { ...allocation, leaseUntil: first + 1 },
	});
	store.reserve(candles, first);
	expect(() => store.claim(candles[0], first + 1)).toThrow("EXPIRED");
	expect(store.stop("not a reason", first + 1)).toBe("UNCERTAIN");
	expect(store.inspect()).toMatchObject({
		reserved: 4,
		claimed: 0,
		stopped: true,
		code: "UNCERTAIN",
	});
});

it.each([
	"UPDATE network_head SET routeHash=routeHash||char(0)",
	"UPDATE network_head SET root='bad'",
	"UPDATE network_log SET key='claim:other' WHERE seq=2",
	"UPDATE network_log SET body=body||char(0) WHERE seq=1",
	"DELETE FROM network_log WHERE seq=1",
])("rejects altered SQL during operation and after cold reopen: %s", (q) => {
	const { db, store, open } = fixture(true);
	store.reserve(candles, first);
	store.claim(candles[0], first);
	db.exec(q);
	expect(() => store.claim(candles[1], first)).toThrow();
	expect(() => store.inspect()).toThrow();
	expect(() => createNetworkStore(open(), options)).toThrow();
});
it("busy COMMIT rolls back the vector and head; foreign tables prevent writes", () => {
	const { db, store, open } = fixture(true);
	const reader = open();
	reader.exec("BEGIN;SELECT * FROM network_head");
	expect(() => store.reserve(candles, first)).toThrow("INVALID_JOURNAL");
	expect(db.isTransaction).toBe(false);
	reader.exec("ROLLBACK");
	expect(db.prepare("SELECT count(*) n FROM network_log").get().n).toBe(0);
	expect(store.inspect().reserved).toBe(0);
	db.exec("CREATE TABLE unrelated(id INTEGER PRIMARY KEY)");
	expect(() => store.reserve(candles, first)).toThrow("INVALID_JOURNAL");
	expect(() => createNetworkStore(open(), options)).toThrow("INVALID_JOURNAL");
});
it("a private store refuses to debit a connection with relaxed durability", () => {
	const { store, db } = fixture();
	db.exec("PRAGMA synchronous=OFF");
	expect(() => store.reserve(candles, first)).toThrow("INVALID_JOURNAL");
});

it("losing a claim acknowledgment after COMMIT never grants a second claim", () => {
	const { store, open, db } = fixture(true);
	store.reserve(candles, first);
	const exec = db.exec.bind(db);
	db.exec = (sql) => {
		exec(sql);
		if (sql === "COMMIT") {
			db.exec = exec;
			throw Error("private database details");
		}
	};
	expect(() => store.claim(candles[0], first)).toThrow("INVALID_JOURNAL");
	const recovered = createNetworkStore(open(), options);
	expect(recovered.inspect()).toMatchObject({
		units: 96,
		reserved: 4,
		claimed: 1,
	});
	expect(() => recovered.claim(candles[0], first)).toThrow("INVALID_JOURNAL");
});
it("a veto with regressed time records terminal INVALID_TIME instead of permitting dispatch", () => {
	const { store, open } = fixture(true);
	store.reserve(candles, first);
	expect(store.stop("WATCH_LOST", first - 1)).toBe("INVALID_TIME");
	const again = createNetworkStore(open(), options);
	expect(again.inspect()).toMatchObject({
		claimed: 0,
		stopped: true,
		code: "INVALID_TIME",
	});
	expect(() => again.claim(candles[0], first)).toThrow("INVALID_TIME");
});
