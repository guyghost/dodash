import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { CloudAccounting } from "./reconcile-cloud.ts";

const bootId = "0d896b9a-3dbc-4118-a3fc-47d3a6605e68";
const settlement = { bootId };
const resume = {
	bootId: "3da65f91-e54e-4e1b-b53f-37df4e815ec4",
	node: "v22.23.3",
	platform: "linux",
	arch: "x64",
};
const journal =
	"SELECT id,seq,event,state,snapshot FROM reconcile_journal ORDER BY id,seq";
const ledger = "SELECT id,seq,positionId,exit FROM reconcile_exit";
let reference, entry, exit;
// Use real P2.1n bytes from an independent Node process, never stub WebCrypto
// or derive the expected books from the Worker under test.
beforeAll(() => {
	const root = mkdtempSync(join(tmpdir(), "accounting-cloud-"));
	try {
		const target = join(root, "reference");
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, "reconcile-bench.mjs"), target],
			{ timeout: 220000, stdio: "pipe" },
		);
		const db = new DatabaseSync(join(target, "settlement.sqlite"), {
			readOnly: true,
		});
		try {
			reference = db.prepare(journal).all();
			entry = db.prepare(ledger).get();
			exit = JSON.parse(entry.exit).exit;
			for (const { id, seq, event, snapshot } of reference) {
				if (seq === 1) settlement[id] = { event: JSON.parse(event), snapshot };
				else resume[id] = snapshot;
			}
		} finally {
			db.close();
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 230000);

function fixture() {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const storage = {
		sql: {
			exec(text, ...args) {
				const stmt = db.prepare(text);
				if (stmt.columns().length) return { toArray: () => stmt.all(...args) };
				if (text.startsWith("INSERT") && !db.isTransaction)
					throw Error("NOT_ATOMIC");
				return { rowsWritten: stmt.run(...args).changes };
			},
		},
		transactionSync(fn) {
			db.exec("BEGIN");
			try {
				const result = fn();
				db.exec("COMMIT");
				return result;
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
		sync: vi.fn(),
	};
	const reopen = () => new CloudAccounting(storage);
	const store = reopen();
	return {
		db,
		store,
		reopen,
		storage,
		rows: () => db.prepare(journal).all(),
		entries: () => db.prepare(ledger).all(),
		save: () => store.save13(settlement, bootId, exit),
	};
}

describe("P2.1o V2 — CloudAccounting", () => {
	it("replays both persisted branches after eviction and reproduces every P2.1n event, state, snapshot and the one ledger entry", async () => {
		const { save, store, reopen, entries, rows, storage } = fixture();
		await expect(store.read13(exit)).rejects.toThrow();
		await expect(store.save14(resume, exit)).rejects.toThrow();
		await save();
		expect(rows()).toEqual(reference.filter((row) => row.seq === 1));
		expect(entries()).toEqual([entry]);
		expect(await reopen().read13(exit)).toEqual({
			control: settlement.control.snapshot,
			crossing: settlement.crossing.snapshot,
		});
		await expect(reopen().save14(resume, exit)).resolves.toBe(resume.bootId);
		expect(rows()).toEqual(reference);
		await expect(reopen().save14(resume, exit)).rejects.toThrow();
		await expect(reopen().read13(exit)).rejects.toThrow();
		await expect(save()).rejects.toThrow();
		expect(rows()).toEqual(reference);
		expect(entries()).toEqual([entry]);
		expect(storage.sync).not.toHaveBeenCalled();
	});
	it("accepts only one concurrent save for each pair", async () => {
		const { save, reopen, rows, entries } = fixture();
		for (const request of [save, () => reopen().save14(resume, exit)]) {
			const results = await Promise.allSettled([request(), request()]);
			expect(results.map((r) => r.status).sort()).toEqual([
				"fulfilled",
				"rejected",
			]);
		}
		expect(entries()).toEqual([entry]);
		expect(rows()).toEqual(reference);
	});
	it("requires the complete persisted exit, not merely a plausible freshly projected contact", async () => {
		const { store, save, entries, rows } = fixture();
		const wrong = { ...exit, receivedAt: exit.slotAt };
		await expect(store.save13(settlement, bootId, wrong)).rejects.toThrow();
		await expect(store.save13(settlement, bootId, null)).rejects.toThrow();
		expect(rows()).toEqual([]);
		expect(entries()).toEqual([]);
		await save();
		await expect(store.read13(wrong)).rejects.toThrow();
		await expect(store.save14(resume, wrong)).rejects.toThrow();
		expect(rows()).toHaveLength(2);
	});
	it.each([
		"foreign boot",
		"extra field",
		"missing proof",
		"swapped branch",
		"fee",
		"exit",
		"control bytes",
		"crossing bytes",
	])("rejects invalid settlement: %s", async (fault) => {
		const { store, entries, rows } = fixture();
		const reply = structuredClone(settlement);
		if (fault === "foreign boot") reply.bootId = resume.bootId;
		if (fault === "extra field") reply.debug = true;
		if (fault === "missing proof") delete reply.control.event;
		if (fault === "swapped branch") reply.control = reply.crossing;
		if (fault === "fee") reply.crossing.event.broker.fee = 0;
		if (fault === "exit") reply.crossing.event.exit.quantity += 1;
		if (fault === "control bytes") reply.control.snapshot += " ";
		if (fault === "crossing bytes")
			reply.crossing.snapshot = reply.control.snapshot;
		await expect(store.save13(reply, bootId, exit)).rejects.toThrow();
		expect(rows()).toEqual([]);
		expect(entries()).toEqual([]);
	});
	it.each([
		"bootId",
		"node",
		"platform",
		"arch",
		"control",
		"crossing",
		"debug",
	])("rejects altered /14 %s without either RESUME", async (field) => {
		const { save, reopen, rows, entries } = fixture();
		await save();
		await expect(
			reopen().save14({ ...resume, [field]: `${resume[field]} ` }, exit),
		).rejects.toThrow();
		expect(rows()).toHaveLength(2);
		expect(entries()).toEqual([entry]);
	});
	it.each([
		`UPDATE reconcile_journal SET snapshot=snapshot||' ' WHERE id='control'`,
		`UPDATE reconcile_journal SET snapshot=snapshot||' ' WHERE id='crossing'`,
		`UPDATE reconcile_journal SET event='null' WHERE id='control'`,
		`UPDATE reconcile_journal SET state='{}' WHERE id='crossing'`,
		`DELETE FROM reconcile_journal WHERE id='control'`,
		`UPDATE reconcile_exit SET positionId='foreign'`,
		`UPDATE reconcile_exit SET exit=json_set(exit,'$.broker.fee',0)`,
		"DELETE FROM reconcile_exit",
	])("blocks handoff and publication after corruption: %s", async (sql) => {
		const { save, reopen, db, rows } = fixture();
		await save();
		db.exec(sql);
		await expect(reopen().read13(exit)).rejects.toThrow();
		await expect(reopen().save14(resume, exit)).rejects.toThrow();
		expect(rows().some((r) => r.seq === 2)).toBe(false);
	});
	it("rechecks the ledger after asynchronous hashing, before releasing the two books", async () => {
		const { store, save, db } = fixture();
		await save();
		const pending = store.read13(exit);
		db.exec("DELETE FROM reconcile_exit");
		await expect(pending).rejects.toThrow();
	});
	it.each([13, 14])(
		"rolls back both branches on a late SQL failure for %i",
		async (revision) => {
			const { store, db, save, rows, entries } = fixture();
			if (revision === 14) await save();
			const before = rows(),
				ledgerBefore = entries();
			db.exec(
				revision === 13
					? `CREATE TRIGGER reject_write AFTER INSERT ON reconcile_exit BEGIN SELECT RAISE(ABORT,'ROLLBACK_TEST'); END`
					: `CREATE TRIGGER reject_write AFTER INSERT ON reconcile_journal WHEN NEW.id='crossing' AND NEW.seq=2 BEGIN SELECT RAISE(ABORT,'ROLLBACK_TEST'); END`,
			);
			await expect(
				revision === 13 ? save() : store.save14(resume, exit),
			).rejects.toThrow("ROLLBACK_TEST");
			expect(rows()).toEqual(before);
			expect(entries()).toEqual(ledgerBefore);
		},
	);
});
