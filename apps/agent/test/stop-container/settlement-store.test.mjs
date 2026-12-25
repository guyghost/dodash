import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { buildSettlementRecord, settlementIds } from "./settlement-engine.mjs";
import { createSettlementFixture } from "./settlement-fixture.mjs";
import { openStopSettlement } from "./settlement-store.mjs";

const root = mkdtempSync(join(tmpdir(), "stop-settlement-"));
let records, path, store, sql;
beforeAll(() => {
	const source = createSettlementFixture(root);
	records = Object.fromEntries(
		settlementIds.map((id) => [id, buildSettlementRecord(source, id)]),
	);
}, 300000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
	path = join(mkdtempSync(join(root, "case-")), "trial.sqlite");
	store = openStopSettlement(path);
	sql = new DatabaseSync(path);
});
afterEach(() => {
	sql?.close();
	store?.close();
});
function count(table) {
	return sql.prepare(`SELECT count(*) AS n FROM settlement_${table}`).get().n;
}

it("replays all five independent trials with one fill per protected entry and only the prior stop cancellation", () => {
	for (const id of settlementIds)
		expect(store.append(records[id])).toBe("APPLIED");
	store.close();
	store = openStopSettlement(path);
	for (const id of settlementIds) {
		expect(store.read(id)).toEqual(records[id]);
		expect(store.append(records[id])).toBe("DUPLICATE");
	}
	expect(count("batch")).toBe(5);
	expect(count("fill")).toBe(5);
	expect(count("cancel")).toBe(1);
	for (const row of sql.prepare("SELECT * FROM settlement_fill").all()) {
		const { exits, fills } = records[row.id].state;
		expect(exits).toContainEqual(
			expect.objectContaining({
				productId: row.productId,
				side: row.side,
				enteredAt: row.enteredAt,
			}),
		);
		expect(fills).toContainEqual(JSON.parse(row.fill));
	}
	const { PRIOR_STOP } = records.both.passive;
	expect(sql.prepare("SELECT * FROM settlement_cancel").get()).toEqual({
		id: "both",
		parentId: PRIOR_STOP.parentId,
		cancellation: JSON.stringify(PRIOR_STOP),
	});
	for (const table of ["fill", "cancel"])
		expect(() =>
			sql.exec(
				`INSERT INTO settlement_${table} SELECT * FROM settlement_${table}`,
			),
		).toThrow(/UNIQUE/);
});

it("opens an existing verified settlement read-only without exposing append or changing the source", () => {
	expect(store.append(records.both)).toBe("APPLIED");
	const before = readFileSync(path);
	const source = openStopSettlement(path, { readOnly: true });
	try {
		expect(source.append).toBeUndefined();
		expect(source.read("both")).toEqual(records.both);
	} finally {
		source.close();
	}
	expect(readFileSync(path).equals(before)).toBe(true);
	sql.exec("DELETE FROM settlement_fill");
	expect(() => openStopSettlement(path, { readOnly: true })).toThrow();
});
it("never creates a missing settlement or sidecars when opening read-only", () => {
	const missing = `${path}.missing`;
	expect(() => openStopSettlement(missing, { readOnly: true })).toThrow();
	expect(existsSync(missing)).toBe(false);
	const wal = `${path}.wal`;
	const source = new DatabaseSync(wal);
	source.exec("PRAGMA journal_mode=WAL;CREATE TABLE foreign_table(id TEXT)");
	source.close();
	expect(() => openStopSettlement(wal, { readOnly: true })).toThrow();
	for (const suffix of ["-wal", "-shm", "-journal"])
		expect(existsSync(wal + suffix)).toBe(false);
});

it("serializes competing connections with stale reads and never replaces an applied batch", () => {
	const other = openStopSettlement(path);
	try {
		expect(other.read("both")).toBeNull();
		expect(store.read("both")).toBeNull();
		expect(store.append(records.both)).toBe("APPLIED");
		expect(other.append(records.both)).toBe("DUPLICATE");
		expect(
			other.append({ ...records.both, snapshot: records.control.snapshot }),
		).toBe("CONFLICT");
		expect(other.read("both")).toEqual(records.both);
		expect(count("fill")).toBe(2);
		expect(count("cancel")).toBe(1);
	} finally {
		other.close();
	}
});

it("rolls back both sales, cancellation, proofs and head if the second fill fails", () => {
	expect(store.append(records.control)).toBe("APPLIED");
	sql.exec(
		`CREATE TRIGGER interrupt BEFORE INSERT ON settlement_fill WHEN (SELECT count(*) FROM settlement_fill)=1 BEGIN SELECT RAISE(ABORT,'interrupt'); END`,
	);
	expect(() => store.append(records.both)).toThrow(/interrupt/);
	expect(store.read("both")).toBeNull();
	expect(store.read("control")).toEqual(records.control);
	expect(count("fill")).toBe(0);
	expect(count("cancel")).toBe(0);
	sql.exec("DROP TRIGGER interrupt");
	expect(store.append(records.both)).toBe("APPLIED");
});

it("rejects invalid proof, risk, source, fee, parent or snapshot without creating a batch", () => {
	const both = records.both;
	for (const value of [
		null,
		{ ...both, id: "unexpected" },
		{ ...both, snapshot: both.raw16 },
		{ ...both, projection: records.eth.projection },
		{ ...both, events: both.events.slice(0, 2) },
		{ ...both, passive: null },
		{ ...both, state: { ...both.state, risk: null } },
		{
			...both,
			state: {
				...both.state,
				fills: both.state.fills.map((f) => ({ ...f, fee: 0 })),
			},
		},
	])
		expect(store.append(value)).toBe("CONFLICT");
	expect(count("batch")).toBe(0);
});

it.each([
	["head", "UPDATE settlement_head SET n=0"],
	["snapshot", "UPDATE settlement_batch SET snapshot=snapshot||char(0)||'x'"],
	["events", "UPDATE settlement_batch SET events='[]'"],
	["terminal", "UPDATE settlement_batch SET state='{}'"],
	["source", "UPDATE settlement_batch SET raw15=raw16"],
	["projection", "UPDATE settlement_batch SET projection='null'"],
	["passive", "UPDATE settlement_batch SET passive='null'"],
	["entry", "UPDATE settlement_fill SET enteredAt=enteredAt+1"],
	["missing fill", "DELETE FROM settlement_fill"],
	["fill", "UPDATE settlement_fill SET fill='{}'"],
	["missing cancellation", "DELETE FROM settlement_cancel"],
	["parent", "UPDATE settlement_cancel SET parentId='other'"],
	["cancellation", "UPDATE settlement_cancel SET cancellation='{}'"],
])(
	"fails closed on %s corruption during read, duplicate and cold reopen",
	(_, change) => {
		expect(store.append(records.both)).toBe("APPLIED");
		sql.exec(change);
		expect(() => store.read("both")).toThrow();
		expect(() => store.append(records.both)).toThrow();
		expect(() => openStopSettlement(path)).toThrow();
	},
);

it("detects removal of a complete no-effect control batch", () => {
	expect(store.append(records.control)).toBe("APPLIED");
	sql.exec("DELETE FROM settlement_batch");
	expect(() => store.read("control")).toThrow();
	expect(() => openStopSettlement(path)).toThrow();
});
it("rolls back on a silently skipped fill", () => {
	sql.exec(
		"CREATE TRIGGER skip BEFORE INSERT ON settlement_fill BEGIN SELECT RAISE(IGNORE); END",
	);
	expect(() => store.append(records.both)).toThrow("CORRUPT");
	expect(store.read("both")).toBeNull();
	expect(count("cancel")).toBe(0);
});
it("does not repurpose an existing foreign file", () => {
	const foreign = `${path}.foreign`;
	writeFileSync(foreign, "existing");
	expect(() => openStopSettlement(foreign)).toThrow();
	expect(readFileSync(foreign, "utf8")).toBe("existing");
});
