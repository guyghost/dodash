import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { computeRestoreStep } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";
import {
	settleReconciliation,
	snapshotDigest,
} from "./reconcile-settlement.mjs";
import { openReconciliation } from "./reconcile-store.mjs";

let crossing, control;
beforeAll(async () => {
	const responses = (revision) =>
		syntheticCollectorResponses(revision, Date.UTC(2026, 11, 23, 12, 1));
	const first = await computeRestoreStep(12, null, responses(12));
	const second = await computeRestoreStep(13, first.snapshot, responses(13));
	for (const args of [
		["unknown", first.snapshot, second.snapshot],
		["control", `${first.snapshot} `, second.snapshot],
		["crossing", first.snapshot, `${second.snapshot} `],
	])
		expect(() => settleReconciliation(...args)).toThrow("INVALID_SETTLEMENT");
	crossing = settleReconciliation("crossing", first.snapshot, second.snapshot);
	control = settleReconciliation("control", first.snapshot, second.snapshot);
	expect(control.snapshot).toBe(second.snapshot);
	expect(crossing.snapshot).not.toBe(second.snapshot);
}, 230000);

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "reconcile-"));
	const path = join(root, "journal.sqlite");
	const openStores = new Set();
	const db = new DatabaseSync(path);
	onTestFinished(() => {
		for (const c of openStores) c.close();
		db.close();
		rmSync(root, { recursive: true, force: true });
	});
	function open(id = "crossing") {
		const store = openReconciliation(path, id);
		openStores.add(store);
		return store;
	}
	function close(store) {
		store.close();
		openStores.delete(store);
	}
	const ledger = () => db.prepare("SELECT * FROM reconcile_exit").all();
	return { path, db, open, close, ledger };
}
const append = (store, row) => store.append(row.event, row.snapshot);

describe("P2.1n V2 — durable reconciliation", () => {
	it("serializes competing handles, keeps a single entry and exit fee, and never overwrites a settled branch", () => {
		const { open, close, ledger } = fixture();
		const a = open(),
			b = open();
		expect(a.read()).toEqual([]);
		expect(b.read()).toEqual([]);
		expect(append(a, crossing)).toBe("APPLIED");
		expect(append(b, structuredClone(crossing))).toBe("DUPLICATE");
		const stale = structuredClone(crossing);
		stale.event.broker.fee += 1;
		expect(append(b, stale)).toBe("CONFLICT");
		expect(b.append(crossing.event, control.snapshot)).toBe("CONFLICT");
		close(a);
		close(b);
		const cold = open();
		expect(cold.read()).toEqual([crossing]);
		expect(append(cold, crossing)).toBe("DUPLICATE");
		const witness = open("control");
		expect(append(witness, crossing)).toBe("CONFLICT");
		expect(append(witness, control)).toBe("APPLIED");
		expect(witness.read()).toEqual([control]);
		const { exit, broker } = crossing.event;
		expect(ledger()).toEqual([
			{
				id: "crossing",
				seq: 1,
				positionId: JSON.stringify([exit.productId, exit.side, exit.enteredAt]),
				exit: JSON.stringify({ exit, broker }),
			},
		]);
	});
	it("rolls back journal, accounting ledger and head together before acknowledging and can retry from the committed prefix", () => {
		const { open, db, ledger } = fixture();
		const store = open();
		db.exec(
			`CREATE TRIGGER reject_head BEFORE UPDATE ON reconcile_head WHEN EXISTS(SELECT 1 FROM reconcile_exit) BEGIN SELECT RAISE(ABORT,'ROLLBACK_TEST'); END`,
		);
		expect(() => append(store, crossing)).toThrow("ROLLBACK_TEST");
		expect(ledger()).toEqual([]);
		expect(db.prepare("SELECT * FROM reconcile_journal").all()).toEqual([]);
		expect(store.read()).toEqual([]);
		const cold = open();
		expect(cold.read()).toEqual([]);
		db.exec("DROP TRIGGER reject_head");
		expect(append(cold, crossing)).toBe("APPLIED");
		expect(append(store, crossing)).toBe("DUPLICATE");
		expect(ledger()).toHaveLength(1);
	});
	it("refuses a stale or unproved book even with a recomputed hash, a bad settlement or malformed payload", () => {
		const { open, ledger } = fixture();
		const store = open();
		const forged = JSON.parse(crossing.snapshot);
		forged.book.pockets["SOL-USD"].portfolio.cash += 1;
		const raw = JSON.stringify(forged);
		const { event, snapshot } = crossing;
		expect(
			store.append({ ...event, settledHash: snapshotDigest(raw) }, raw),
		).toBe("CONFLICT");
		expect(
			store.append(
				{ ...event, settledHash: control.event.settledHash },
				control.snapshot,
			),
		).toBe("CONFLICT");
		expect(
			store.append({ ...event, broker: { ...event.broker, fee: 0 } }, snapshot),
		).toBe("CONFLICT");
		expect(store.append({ ...event, exit: null }, snapshot)).toBe("CONFLICT");
		for (const invalid of [
			null,
			{},
			[],
			{ type: "RESET" },
			{ ...event, broker: undefined },
			{ ...event, id: "control" },
		])
			expect(store.append(invalid, snapshot)).toBe("CONFLICT");
		expect(store.read()).toEqual([]);
		expect(ledger()).toEqual([]);
	});
	it("refuses a stale revision 13 relabeled as 14 even with four coherent pocket clocks and a matching digest", () => {
		const { open, ledger } = fixture();
		const store = open();
		const stale = JSON.parse(crossing.snapshot);
		stale.revision = 14;
		stale.book.revision = 14;
		stale.book.closeAt += 300_000;
		for (const pocket of Object.values(stale.book.pockets)) {
			pocket.revision = 14;
			pocket.closeAt = stale.book.closeAt;
		}
		const raw = JSON.stringify(stale);
		const event = {
			type: "RESUME",
			id: "crossing",
			parent: crossing.event.settledHash,
			revision: 14,
			closeAt: stale.book.closeAt,
			products: Object.keys(stale.book.pockets),
			snapshotHash: snapshotDigest(raw),
		};
		expect(store.append(event, raw)).toBe("CONFLICT");
		expect(append(store, crossing)).toBe("APPLIED");
		expect(store.append(event, raw)).toBe("CONFLICT");
		expect(
			store.append({ ...event, parent: control.event.settledHash }, raw),
		).toBe("CONFLICT");
		expect(open().read()).toEqual([crossing]);
		expect(ledger()).toHaveLength(1);
	});
	it.each([
		["head state", `UPDATE reconcile_head SET state='{}' WHERE id='crossing'`],
		["head sequence", `UPDATE reconcile_head SET seq=2 WHERE id='crossing'`],
		[
			"head digest",
			`UPDATE reconcile_head SET digest='other' WHERE id='crossing'`,
		],
		["lost tail", `DELETE FROM reconcile_exit; DELETE FROM reconcile_journal`],
		["null event", `UPDATE reconcile_journal SET event='null'`],
		["malformed JSON", `UPDATE reconcile_journal SET event='{'`],
		["state", `UPDATE reconcile_journal SET state='{}'`],
		["raw snapshot", `UPDATE reconcile_journal SET snapshot=snapshot||' '`],
		["missing exit", "DELETE FROM reconcile_exit"],
		["wrong identity", `UPDATE reconcile_exit SET positionId='other'`],
		["fee", `UPDATE reconcile_exit SET exit=json_set(exit,'$.broker.fee',0)`],
	])("rejects %s corruption on read, append and reopen", (_name, sql) => {
		const { open, db } = fixture();
		const store = open();
		expect(append(store, crossing)).toBe("APPLIED");
		db.exec(sql);
		expect(() => store.read()).toThrow("CORRUPT");
		expect(() => append(store, crossing)).toThrow("CORRUPT");
		expect(() => open()).toThrow("CORRUPT");
	});
});
