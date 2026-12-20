import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type ContinuousStages,
	continuousStage,
	type ExperimentSnapshot,
	ABC_EXPERIMENT as grid,
	type PaperAbcArm,
	type ParityRow,
	ABC_EXPERIMENT_LOCAL_ID as runId,
} from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createSqliteStorage } from "../sqlite-storage.js";
import { experimentBatch } from "./fixture.js";
import { ExperimentStorage } from "./storage.js";

const before = () => grid.startAt - 1;
function setup() {
	const { db } = createSqliteStorage();
	const store = new ExperimentStorage(db);
	expect(store.initialize(before)).toBe("INIT_OK");
	return { db, store };
}
function snapshot(store: ExperimentStorage): ExperimentSnapshot {
	const state = store.read();
	if (typeof state === "string") throw Error(state);
	return state;
}
// Les tests du pas économique exercent le vrai moteur. Ici, reçus déterministes sans I/O.
function prepare(store: ExperimentStorage) {
	const previous = snapshot(store),
		cursor = previous.control.cursor,
		batch = experimentBatch(cursor);
	const stage = (arm: PaperAbcArm) => ({
		...continuousStage(arm, cursor, batch, {
			next: {
				arm,
				revision: cursor + 1,
				closeAt: batch.close,
				configHash: grid.arms[arm].configHash,
			},
			decisions: grid.products.map((productId) => ({
				productId,
				decision: {
					productId,
					closeAt: batch.close,
					settlements: [],
					signals: [],
					order: null,
					admission: "NO_ACTION",
					rejection: null,
					reservation: 0,
					dueAt: null,
					cash: 10000,
					positionQuantity: 0,
					averagePrice: 0,
					equity: 10000,
					realizedPnl: 0,
					dailyPnl: 0,
					lastTradeAt: null,
					protection: null,
					grossExposure: 0,
				} satisfies ParityRow,
			})),
			operations: [
				{
					product: grid.products[0],
					id: `test-${cursor}`,
					payload: { cursor },
				},
			],
		}),
		runId,
	});
	const stages: ContinuousStages = {
		A: stage("A"),
		B: stage("B"),
		C: stage("C"),
	};
	const now = () => batch.close + 60_000;
	const commit = () => store.commit(previous, batch, stages, now);
	return { commit, previous, batch, stages, now };
}
function loseAck(db: DatabaseSync, write: () => string) {
	const exec = db.exec.bind(db);
	const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
		exec(sql);
		if (sql === "COMMIT") throw Error("LOST_ACK");
	});
	try {
		return write();
	} finally {
		spy.mockRestore();
	}
}

describe("P1.9d V2 — transactions locales de répétition", () => {
	it("borne exclue, zéro ou trois livres, marque d’utilisation durable même si contrôle effacé", () => {
		const { db } = createSqliteStorage();
		const store = new ExperimentStorage(db);
		expect(store.read()).toBe("EMPTY");
		expect(store.initialize(() => grid.startAt)).toBe("EXPIRED");
		db.exec(
			`CREATE TRIGGER fault BEFORE INSERT ON experiment_books WHEN NEW.arm='C' BEGIN SELECT RAISE(ABORT,'FAIL'); END`,
		);
		expect(store.initialize(before)).toBe("INIT_UNKNOWN");
		expect(store.read()).toBe("EMPTY");
		db.exec("DROP TRIGGER fault");
		expect(loseAck(db, () => store.initialize(before))).toBe("INIT_UNKNOWN");
		expect(snapshot(store)).toMatchObject({
			runId,
			control: { cursor: 0, state: "waiting", stopped: false },
			last: null,
			books: {
				A: { arm: "A", revision: 0 },
				B: { arm: "B", revision: 0 },
				C: { arm: "C", revision: 0 },
			},
		});
		expect(store.initialize(before)).toBe("CONFLICT");
		db.exec("DELETE FROM experiment_control;DELETE FROM experiment_books");
		expect(new ExperimentStorage(db).initialize(before)).toBe("CONFLICT");
	});
	it("perte d’accusé puis relecture à froid du lot entier, aucune seconde écriture", () => {
		const dir = mkdtempSync(join(tmpdir(), "experiment-"));
		onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
		const path = join(dir, "local.sqlite");
		const db = new DatabaseSync(path);
		const store = new ExperimentStorage(db);
		expect(store.initialize(before)).toBe("INIT_OK");
		const { commit, batch, stages, previous, now } = prepare(store);
		try {
			expect(loseAck(db, commit)).toBe("COMMIT_UNKNOWN");
		} finally {
			db.close();
		}
		expect(store.read()).toBe("UNAVAILABLE");
		expect(store.watch()).toBe("UNAVAILABLE");
		const reopened = new DatabaseSync(path);
		try {
			const cold = new ExperimentStorage(reopened);
			expect(cold.read(stages)).toMatchObject({
				control: { cursor: 1 },
				last: batch,
				books: { B: stages.B.next },
			});
			expect(cold.commit(previous, batch, stages, now)).toBe("DUPLICATE");
			const changed = { ...stages, B: { ...stages.B, operations: [] } };
			expect(cold.read(changed)).toBe("CONFLICT");
			expect(cold.commit(previous, batch, changed, now)).toBe("CONFLICT");
			expect(cold.history(1)?.batches[0]?.rows.C).toHaveLength(4);
		} finally {
			reopened.close();
		}
	});
	it("vérifie la fraîcheur sous verrou et refuse un état préparé étranger", () => {
		const { store, db } = setup();
		const { previous, batch, stages, now } = prepare(store);
		const attempt = (at: number) =>
			store.commit(previous, batch, stages, () => {
				expect(db.isTransaction).toBe(true);
				return at;
			});
		expect(attempt(batch.close)).toBe("INVALID_GRID");
		expect(attempt(batch.close + 900_000)).toBe("LAG_LIMIT");
		expect(
			store.commit({ ...previous, runId: grid.runId }, batch, stages, now),
		).toBe("CONFLICT");
		expect(
			store.commit(
				previous,
				batch,
				{ ...stages, A: { ...stages.A, runId: grid.runId } },
				now,
			),
		).toBe("CONFLICT");
		expect(snapshot(store)).toEqual(previous);
	});
	it("STOP avant initialisation, même sur redémarrage", () => {
		const { db } = createSqliteStorage();
		const store = new ExperimentStorage(db);
		store.stop("halted");
		const cold = new ExperimentStorage(db);
		expect(cold.read()).toBe("STOPPED");
		expect(cold.initialize(before)).toBe("STOPPED");
	});
	it.each(["failed", "halted"] as const)(
		"veto pendant le calcul (%s) et après redémarrage",
		(state) => {
			const { db, store } = setup();
			const { commit } = prepare(store);
			new ExperimentStorage(db).stop(state);
			expect(commit()).toBe("STOPPED");
			expect(store.read()).toMatchObject({
				control: { stopped: true, state, cursor: 0 },
			});
			expect(store.history(288)).toEqual({ cursor: 0, batches: [] });
		},
	);
	it("aucun résultat partiel après panne du troisième livre ou doublon d’opération", () => {
		const { db, store } = setup();
		const first = prepare(store);
		db.exec(
			`CREATE TRIGGER fault BEFORE UPDATE ON experiment_books WHEN NEW.arm='C' BEGIN SELECT RAISE(ABORT,'FAIL'); END`,
		);
		expect(first.commit()).toBe("COMMIT_UNKNOWN");
		expect(store.read(first.stages)).toEqual(first.previous);
		db.exec("DROP TRIGGER fault");
		expect(first.commit()).toBe("COMMIT_OK");
		const second = prepare(store);
		second.stages.C.operations = first.stages.C.operations;
		expect(second.commit()).toBe("CONFLICT");
		expect(store.read()).toEqual(second.previous);
		expect(
			db.prepare("SELECT count(*) AS n FROM experiment_operations").get()?.n,
		).toBe(3);
	});
	it.each([
		"UPDATE experiment_books SET payload='{}' WHERE arm='B'",
		"UPDATE experiment_control SET manifest='{}'",
		"UPDATE experiment_control SET run_id='foreign'",
		"UPDATE experiment_batches SET batch='{}'",
		"DELETE FROM experiment_operations WHERE arm='A'",
		"UPDATE experiment_batches SET evidence='[]'",
		"DELETE FROM experiment_once",
		"DELETE FROM experiment_batches",
	])("fragment ou preuve divergente : %s", (sql) => {
		const { store, db } = setup();
		expect(prepare(store).commit()).toBe("COMMIT_OK");
		db.exec(sql);
		expect(store.read()).toBe("CONFLICT");
		expect(store.history(1)).toBeNull();
		expect(store.initialize(before)).toBe("CONFLICT");
	});
});

describe("P1.9d V3/V4 — préfixes, observation et séparation", () => {
	it("2 016 transactions : sept minuits, dernier lot unique et aucune liquidation forcée", () => {
		const { store } = setup();
		for (let i = 0; i < grid.count; i++) {
			const { commit } = prepare(store);
			expect(commit()).toBe("COMMIT_OK");
			if (i === grid.count - 1) expect(commit()).toBe("DUPLICATE");
		}
		const ended = snapshot(store);
		expect(ended.control).toEqual({
			state: "ended",
			cursor: grid.count,
			stopped: false,
		});
		store.stop("halted");
		expect(store.read()).toEqual(ended);
		const report = store.history(grid.count);
		expect(report?.batches).toHaveLength(grid.count);
		for (let day = 1; day <= 7; day++) {
			const closing = report?.batches[day * 288 - 1];
			expect(closing?.batch.close).toBe(grid.startAt + day * 86400000);
			expect(closing?.rows.C).toHaveLength(4);
		}
	}, 20000);
	it("rapporte uniquement le préfixe demandé et détecte les anciennes preuves altérées", () => {
		const { store, db } = setup();
		expect(prepare(store).commit()).toBe("COMMIT_OK");
		const first = store.history(288);
		expect(first?.batches).toHaveLength(1);
		expect(prepare(store).commit()).toBe("COMMIT_OK");
		expect(store.history(1)).toEqual({ cursor: 2, batches: first?.batches });
		db.exec("UPDATE experiment_batches SET evidence='[]' WHERE revision=1");
		expect(store.history(1)).toBeNull();
	});
	it("observe des métadonnées seules et refuse le rapport si les révisions divergent", () => {
		const { store, db } = setup();
		expect(prepare(store).commit()).toBe("COMMIT_OK");
		db.exec(
			"UPDATE experiment_books SET revision=0 WHERE arm='B'; PRAGMA query_only=ON",
		);
		const spy = vi.spyOn(db, "prepare");
		expect(store.watch()).toEqual({
			runId,
			version: grid.version,
			control: { cursor: 1, state: "waiting", stopped: false },
			lastClose: grid.firstClose,
			revisions: { A: 1, B: 0, C: 1 },
		});
		expect(spy.mock.calls.flat().join(" ")).not.toMatch(
			/payload|evidence|SELECT \* FROM experiment_(books|batches)/i,
		);
		spy.mockRestore();
		expect(store.history(1)).toBeNull();
	});
	it.each([
		"abc_control",
		"activation_control",
		"abc_watch_events",
		"experiment_books",
	])("ne crée aucune table dans une base incompatible (%s)", (table) => {
		const { db } = createSqliteStorage();
		db.exec(`CREATE TABLE ${table}(id INTEGER)`);
		expect(() => new ExperimentStorage(db)).toThrow("CONFLICT");
		expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([
			{ name: table },
		]);
	});
});
