import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_CONTINUOUS,
	continuousBatch,
	continuousStage,
	createPaperAbcWatch,
	enablePaperAbcWatch,
	initialPaperAbcWatch,
	resolvePaperAbcWatch,
} from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { AbcJournal } from "../test/abc-lab/journal.ts";
import { createSqliteStorage } from "../test/sqlite-storage.ts";
import { createWatchJournal, readWatchEvidence } from "./abc-watch-storage.mjs";

const {
	runId,
	version,
	mode,
	firstClose,
	archiveStart,
	intervalMs,
	warmup,
	products,
} = ABC_CONTINUOUS;
const expectedRun = { runId, version, mode, private: true, approved: true };
const initial = initialPaperAbcWatch();
const waiting = enablePaperAbcWatch(expectedRun, initial);
function economicDb(committed = false) {
	const { db, storage } = createSqliteStorage();
	const journal = new AbcJournal(storage);
	journal.initialize({
		A: { arm: "A", revision: 0 },
		B: { arm: "B", revision: 0 },
		C: { arm: "C", revision: 0 },
	});
	if (committed) {
		const batch = continuousBatch(
			products.map((productId) => ({
				productId,
				candles: Array.from({ length: warmup + 1 }, (_, i) => ({
					start: archiveStart + i * intervalMs,
					open: 10,
					high: 11,
					low: 9,
					close: 10,
					volume: 2,
				})),
			})),
		);
		const stage = (arm) =>
			continuousStage(arm, 0, batch, {
				next: { arm, revision: 1, balances: { cash: 10000 } },
				decisions: products.map((productId) => ({
					productId,
					decision: "RISK_REFUSED",
				})),
				operations: [],
			});
		expect(
			journal.commit(journal.read(), batch, {
				A: stage("A"),
				B: stage("B"),
				C: stage("C"),
			}),
		).toBe("COMMIT_OK");
	}
	return { db, journal };
}
function observe(previous, evidence, now = firstClose) {
	return resolvePaperAbcWatch({ expectedRun, previous, evidence, now });
}
function file() {
	const root = mkdtempSync(join(tmpdir(), "abc-watch-test-"));
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	return join(root, "test.sqlite");
}

describe("P1.7g / V1-V2 — lecture de preuve", () => {
	it("lit le contrôle initial sans lot en un seul SELECT, sans livres ni opérations", () => {
		const { db } = economicDb();
		db.exec("PRAGMA query_only=ON");
		const prepare = vi.spyOn(db, "prepare");
		expect(readWatchEvidence(db)).toEqual({
			runId,
			version,
			control: { state: "waiting", cursor: 0, stopped: false },
			revisions: { A: 0, B: 0, C: 0 },
			lastClose: null,
		});
		expect(prepare).toHaveBeenCalledTimes(1);
		const sql = prepare.mock.calls[0][0];
		expect(sql).toMatch(/^SELECT/i);
		expect(sql).not.toMatch(
			/\*|payload|abc_operations|\bevidence\b|\bbatch\b/i,
		);
	});
	it("lit un fichier économique en lecture seule, sans exposition du refus de risque ou des soldes", () => {
		const { db } = economicDb(true);
		const path = file();
		db.prepare("VACUUM INTO ?").run(path);
		const reader = new DatabaseSync(path, { readOnly: true });
		try {
			const evidence = readWatchEvidence(reader);
			expect(evidence).toEqual({
				runId,
				version,
				control: { state: "waiting", cursor: 1, stopped: false },
				revisions: { A: 1, B: 1, C: 1 },
				lastClose: firstClose,
			});
			expect(observe(waiting, evidence).code).toBe("ON_TIME");
		} finally {
			reader.close();
		}
	});
	it("distingue une révision valide mais désynchronisée de la corruption", () => {
		const { db } = economicDb(true);
		db.exec("UPDATE abc_books SET revision=0 WHERE arm='C'");
		const evidence = readWatchEvidence(db);
		expect(evidence.revisions).toEqual({ A: 1, B: 1, C: 0 });
		expect(observe(waiting, evidence).code).toBe("UNSYNCHRONIZED");
	});
	it.each([
		"DELETE FROM abc_control",
		"UPDATE abc_control SET manifest='invalid'",
		"UPDATE abc_control SET manifest=json_set(manifest,'$.broker.feeBps',0)",
		"UPDATE abc_control SET state='ended'",
		"UPDATE abc_control SET stopped=1",
		"UPDATE abc_control SET cursor=0",
		"DELETE FROM abc_batches",
		"UPDATE abc_batches SET revision=2",
		"UPDATE abc_batches SET close_ms=close_ms-1",
		"DELETE FROM abc_books WHERE arm='B'",
		"UPDATE abc_books SET revision=-1 WHERE arm='C'",
		"UPDATE abc_books SET revision=9223372036854775807 WHERE arm='C'",
	])("preuve invalide sans indisponibilité artificielle : %s", (sql) => {
		const { db } = economicDb(true);
		db.exec(sql);
		const evidence = readWatchEvidence(db);
		expect(evidence).toBeNull();
		expect(observe(waiting, evidence).code).toBe("INVALID_EVIDENCE");
	});
	it("propage les erreurs SQLite et n’initialise jamais le schéma de la source", () => {
		const { db } = createSqliteStorage();
		expect(() => readWatchEvidence(db)).toThrow();
		expect(db.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
	});
});

describe("P1.7g / V3 — journal privé", () => {
	it("refuse un fichier économique avant toute DDL", () => {
		const { db } = economicDb();
		const tables = () =>
			db.prepare("SELECT name FROM sqlite_master ORDER BY name").all();
		const before = tables();
		expect(() => createWatchJournal(db, runId)).toThrow("INVALID_JOURNAL");
		expect(tables()).toEqual(before);
	});
	it("restaure l’incident après fermeture et déduplique, puis conserve escalade et remplacement", () => {
		const { db: source } = economicDb();
		const path = file();
		const first = new DatabaseSync(path);
		const opened = observe(
			waiting,
			readWatchEvidence(source),
			firstClose + 300_000,
		);
		try {
			const watch = createWatchJournal(first, runId);
			expect(watch.load()).toBeNull();
			watch.save(initial, waiting);
			watch.save(waiting, opened);
		} finally {
			first.close();
		}
		const second = new DatabaseSync(path);
		try {
			const watch = createWatchJournal(second, runId);
			expect(watch.load()).toEqual(opened);
			const repeat = observe(
				watch.load(),
				readWatchEvidence(source),
				firstClose + 301_000,
			);
			watch.save(opened, repeat);
			const escalated = observe(
				repeat,
				readWatchEvidence(source),
				firstClose + 900_000,
			);
			watch.save(repeat, escalated);
			const replaced = observe(escalated, "UNAVAILABLE", firstClose + 901_000);
			watch.save(escalated, replaced);
			expect(watch.events()).toEqual([opened, escalated, replaced]);
			expect(escalated.incident.id).toBe(opened.incident.id);
			expect(replaced.incident.id).not.toBe(opened.incident.id);
		} finally {
			second.close();
		}
	});
	it("CAS compare aussi l’effet et empêche une écriture concurrente obsolète", () => {
		const path = file();
		const a = new DatabaseSync(path),
			b = new DatabaseSync(path);
		try {
			const winner = createWatchJournal(a, runId),
				loser = createWatchJournal(b, runId);
			const opened = observe(waiting, "UNAVAILABLE");
			expect(() => loser.save(opened, opened)).toThrow("STALE_CHECKPOINT");
			winner.save(waiting, opened);
			expect(() => loser.save(waiting, opened)).toThrow("STALE_CHECKPOINT");
			expect(() => loser.save({ ...opened, effect: "NONE" }, opened)).toThrow(
				"STALE_CHECKPOINT",
			);
			expect(loser.events()).toEqual([opened]);
		} finally {
			a.close();
			b.close();
		}
	});
	it("limite à 100 effets par run sans perdre le numéro d’occurrence ni le dernier état", () => {
		const { db } = createSqliteStorage();
		const { db: source } = economicDb();
		const watch = createWatchJournal(db, runId);
		const other = createWatchJournal(db, "other");
		other.save(waiting, observe(waiting, "UNAVAILABLE"));
		let previous = waiting;
		for (let i = 0; i < 107; i++) {
			const next = observe(
				previous,
				i % 2 ? readWatchEvidence(source) : "UNAVAILABLE",
				firstClose + 900_000 + i,
			);
			watch.save(previous, next);
			previous = next;
		}
		const cold = createWatchJournal(db, runId);
		expect(cold.load()).toEqual(previous);
		expect(cold.events().map((e) => e.sequence)).toEqual(
			Array.from({ length: 100 }, (_, i) => i + 8),
		);
		expect(other.events()).toHaveLength(1);
	});
	it("annule aussi le checkpoint si la notification échoue", () => {
		const { db } = createSqliteStorage();
		const watch = createWatchJournal(db, runId);
		watch.save(initial, waiting);
		db.exec(
			"CREATE TRIGGER failure BEFORE INSERT ON abc_watch_events BEGIN SELECT RAISE(ABORT,'FAIL'); END",
		);
		expect(() =>
			watch.save(waiting, observe(waiting, "UNAVAILABLE")),
		).toThrow();
		expect(db.isTransaction).toBe(false);
		expect(watch.load()).toEqual(waiting);
		expect(watch.events()).toEqual([]);
	});
	it.each([
		"null",
		"{}",
		"not JSON",
		JSON.stringify({ ...waiting, sequence: -1 }),
	])("refuse le checkpoint corrompu : %s", (raw) => {
		const { db } = createSqliteStorage();
		const watch = createWatchJournal(db, runId);
		watch.save(initial, waiting);
		db.prepare("UPDATE abc_watch_state SET snapshot=?").run(raw);
		expect(() => watch.load()).toThrow();
		expect(() => watch.save(initial, waiting)).toThrow();
	});
	it("RESET humain ne résout ni ne réarme le moteur arrêté", async () => {
		const { db: source, journal } = economicDb(true);
		journal.stop("halted", "STOPPED");
		const before = journal.read();
		source.exec("PRAGMA query_only=ON");
		const watch = createWatchJournal(createSqliteStorage().db, runId);
		const actor = createPaperAbcWatch({
			expectedRun,
			journal: watch,
			now: () => firstClose,
			read: () => readWatchEvidence(source),
		});
		await actor.send("ENABLE");
		expect(await actor.send("TICK")).toMatchObject({
			state: "halted",
			code: "STOPPED",
		});
		expect(await actor.send("RESET")).toMatchObject({
			state: "idle",
			effect: "NONE",
		});
		expect(watch.events()).toHaveLength(1);
		expect(journal.read()).toEqual(before);
	});
});
