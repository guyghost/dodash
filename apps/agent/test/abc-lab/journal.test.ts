import {
	ABC_CONTINUOUS,
	type ContinuousSnapshot,
	type ContinuousStages,
	continuousBatch,
	continuousStage,
	type PaperAbcArm,
} from "@dodash/models";
import { describe, expect, it } from "vitest";
import { createSqliteStorage } from "../sqlite-storage.js";
import { AbcJournal, type JournalStorage } from "./journal.js";

const { firstClose, intervalMs, products, warmup } = ABC_CONTINUOUS;
const books = {
	A: { arm: "A", revision: 0 },
	B: { arm: "B", revision: 0 },
	C: { arm: "C", revision: 0 },
};
function setup() {
	const { db, storage } = createSqliteStorage();
	const journal = new AbcJournal(storage);
	journal.initialize(books);
	return { db, storage, journal };
}
function read(journal: AbcJournal): ContinuousSnapshot {
	const snapshot = journal.read();
	if (snapshot === "CONFLICT") throw Error("CONFLICT");
	return snapshot;
}
function prepare(journal: AbcJournal) {
	const previous = read(journal);
	const { cursor } = previous.control;
	const length = cursor === 0 ? warmup + 1 : 2;
	const close = firstClose + cursor * intervalMs;
	const batch = continuousBatch(
		products.map((productId) => ({
			productId,
			candles: Array.from({ length }, (_, i) => ({
				start: close - (length - i) * intervalMs,
				open: 10,
				high: 11,
				low: 9,
				close: 10,
				volume: 1,
			})),
		})),
	);
	function stage(arm: PaperAbcArm) {
		return continuousStage(arm, cursor, batch, {
			next: {
				arm,
				revision: cursor + 1,
				fees: 0.12345678901234568,
				reservations: [{ quantity: 1 / 3 }],
				optional: undefined,
			},
			decisions: products.map((productId) => ({
				productId,
				decision: { code: productId === "BTC-USD" ? "RISK_REFUSED" : "HOLD" },
			})),
			operations: [
				{
					product: "BTC-USD",
					id: `reservation-${cursor}`,
					payload: { quantity: 1 / 3 },
				},
			],
		});
	}
	const staged: ContinuousStages = {
		A: stage("A"),
		B: stage("B"),
		C: stage("C"),
	};
	return {
		previous,
		batch,
		staged,
		commit: (target = journal) => target.commit(previous, batch, staged),
	};
}
const empty = { batches: 0, decisions: 0, operations: 0 };
const one = { batches: 1, decisions: 12, operations: 3 };

describe("P1.7c / V3 — journal SQLite économique", () => {
	it("recharge les livres et preuves sans arrondi, refuse un lot concurrent différent et déduplique le même", () => {
		const { journal, storage } = setup();
		const pending = prepare(journal);
		expect(pending.commit()).toBe("COMMIT_OK");
		const cold = new AbcJournal(storage);
		cold.initialize(books);
		expect(cold.read(pending.staged)).toMatchObject({
			control: { cursor: 1, state: "waiting" },
			last: pending.batch,
			books: {
				C: {
					revision: 1,
					fees: 0.12345678901234568,
					reservations: [{ quantity: 1 / 3 }],
				},
			},
		});
		expect(pending.commit(cold)).toBe("DUPLICATE");
		pending.staged.C.next = { arm: "C", revision: 1, fees: 0 };
		expect(pending.commit(cold)).toBe("CONFLICT");
		expect(cold.read(pending.staged)).toBe("CONFLICT");
		expect(cold.counts()).toEqual(one);
		expect(prepare(cold).commit()).toBe("COMMIT_OK");
		expect(cold.counts()).toEqual({ batches: 2, decisions: 24, operations: 6 });
	});
	it("annule aussi A et B si C réutilise une opération métier déjà inscrite", () => {
		const { journal } = setup();
		expect(prepare(journal).commit()).toBe("COMMIT_OK");
		const pending = prepare(journal);
		pending.staged.C.operations[0]!.id = "reservation-0";
		expect(pending.commit()).toBe("CONFLICT");
		expect(journal.counts()).toEqual(one);
		expect(read(journal)).toEqual(pending.previous);
	});
	it("refuse les révisions, livres, décisions, lots et identités incompatibles", () => {
		const { journal } = setup();
		const pending = prepare(journal);
		pending.staged.B.previousRevision = 1;
		expect(pending.commit()).toBe("CONFLICT");
		const arm = prepare(journal);
		arm.staged.C.next = { arm: "B", revision: 1 };
		expect(arm.commit()).toBe("CONFLICT");
		const partial = prepare(journal);
		partial.staged.C.decisions = partial.staged.C.decisions.slice(1);
		expect(partial.commit()).toBe("CONFLICT");
		const stale = prepare(journal);
		stale.previous.books.A = { arm: "A", revision: 0, cash: 100 };
		expect(stale.commit()).toBe("CONFLICT");
		const bad = prepare(journal);
		bad.batch.series[0]!.candles[1]!.start++;
		expect(bad.commit()).toBe("CONFLICT");
		expect(journal.counts()).toEqual(empty);
	});
	it.each(["before", "after"] as const)(
		"réconcilie COMMIT_UNKNOWN (%s) sans doublon à froid",
		(phase) => {
			const { journal, storage } = setup();
			const pending = prepare(journal);
			const interrupted: JournalStorage = {
				...storage,
				transactionSync(operation) {
					storage.transactionSync(() => {
						operation();
						if (phase === "before") throw Error("INTERRUPTION");
					});
					throw Error("LOST_ACK");
				},
			};
			expect(pending.commit(new AbcJournal(interrupted))).toBe(
				"COMMIT_UNKNOWN",
			);
			const cold = new AbcJournal(storage);
			expect(cold.read(pending.staged)).toMatchObject({
				control: { cursor: phase === "before" ? 0 : 1 },
			});
			expect(cold.counts()).toEqual(phase === "before" ? empty : one);
			expect(pending.commit(cold)).toBe(
				phase === "before" ? "COMMIT_OK" : "DUPLICATE",
			);
			expect(cold.counts()).toEqual(one);
		},
	);
	it.each([
		"DELETE FROM abc_operations WHERE arm='A'",
		"UPDATE abc_books SET revision=0 WHERE arm='B'",
		"UPDATE abc_books SET payload='{}' WHERE arm='C'",
		"UPDATE abc_control SET cursor=0",
		"UPDATE abc_batches SET evidence='[]'",
		"DELETE FROM abc_batches",
		"INSERT INTO abc_operations VALUES ('A','BTC-USD','orphan',2)",
	])("refuse une preuve partielle ou altérée : %s", (sql) => {
		const { db, storage, journal } = setup();
		const pending = prepare(journal);
		expect(pending.commit()).toBe("COMMIT_OK");
		db.exec(sql);
		const cold = new AbcJournal(storage);
		expect(cold.read(pending.staged)).toBe("CONFLICT");
		expect(cold.read()).toBe("CONFLICT");
		expect(pending.commit(cold)).toBe("CONFLICT");
	});
	it("STOP durable invalide une préparation sans supprimer les preuves et ne redémarre pas à plat", () => {
		const { journal, storage } = setup();
		expect(prepare(journal).commit()).toBe("COMMIT_OK");
		const pending = prepare(journal);
		new AbcJournal(storage).stop("halted", "STOPPED");
		expect(pending.commit()).toBe("STOPPED");
		journal.initialize(books);
		journal.stop("failed", "TIMEOUT");
		expect(journal.read()).toMatchObject({
			control: { stopped: true, state: "halted", cursor: 1 },
			books: pending.previous.books,
		});
		expect(journal.counts()).toEqual(one);
	});
	it("STOP avant initialisation empêche tout démarrage différé", () => {
		const { storage } = createSqliteStorage();
		new AbcJournal(storage).stop("halted", "STOPPED");
		const journal = new AbcJournal(storage);
		journal.initialize(books);
		expect(read(journal).control).toEqual({
			cursor: 0,
			state: "halted",
			stopped: true,
		});
		expect(prepare(journal).commit()).toBe("STOPPED");
	});
	it("refuse les livres initiaux importés et les écritures non finies ou surdimensionnées", () => {
		const { storage } = createSqliteStorage();
		const journal = new AbcJournal(storage);
		expect(() =>
			journal.initialize({ ...books, C: { ...books.C, orders: [{}] } }),
		).toThrow("CONFLICT");
		journal.initialize(books);
		const pending = prepare(journal);
		for (const invalid of [Number.NaN, "a".repeat(2_000_000)]) {
			pending.staged.C.next = { arm: "C", revision: 1, invalid };
			expect(pending.commit()).toBe("CONFLICT");
			expect(journal.counts()).toEqual(empty);
		}
	});
	it("ne confond pas lecture impossible et absence de commit", () => {
		const { db, journal } = setup();
		const pending = prepare(journal);
		db.exec("DROP TABLE abc_books");
		expect(() => journal.read(pending.staged)).toThrow();
		expect(pending.commit()).toBe("COMMIT_UNKNOWN");
		expect(journal.counts()).toEqual(empty);
	});
});
