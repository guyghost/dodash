import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_PILOT,
	ABC_REHEARSAL_ID,
	checkActivationProofs,
	pilotCandidate,
} from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { rehearsalDossier } from "../../../../models/paper-abc-activation.fixture.ts";
import { createSqliteStorage } from "../sqlite-storage.js";
import { ActivationStorage } from "./storage.js";

const now = ABC_PILOT.startAt - 3_600_000;
function setup(db = createSqliteStorage().db) {
	const storage = new ActivationStorage(db);
	const dossier = rehearsalDossier(now);
	const seal = checkActivationProofs(dossier, now);
	if (typeof seal === "string") throw Error(seal);
	const init = () =>
		storage.initialize(
			seal,
			() => dossier,
			() => now,
		);
	const books = () =>
		db
			.prepare("SELECT arm,revision,payload FROM activation_books ORDER BY arm")
			.all();
	return { storage, db, dossier, seal, init, books };
}
function file() {
	const dir = mkdtempSync(join(tmpdir(), "abc-activation-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "rehearsal.sqlite");
}

describe("P1.9c V2 — initialisation SQLite privée injectée", () => {
	it("inscrit une seule fois les trois livres à zéro sur une identité locale distincte", () => {
		const { storage, db, books, seal, init } = setup();
		expect(storage.readControl(seal)).toBe("EMPTY");
		expect(init()).toBe("INIT_OK");
		expect(ABC_REHEARSAL_ID).not.toBe(ABC_PILOT.runId);
		expect(db.prepare("SELECT * FROM activation_control").get()).toEqual({
			id: 1,
			run_id: ABC_REHEARSAL_ID,
			manifest: pilotCandidate,
			dossier: seal.key,
			verified_at: seal.verifiedAt,
			expires_at: seal.expiresAt,
			cursor: 0,
			state: "waiting",
			stopped: 0,
		});
		expect(books()).toEqual(
			["A", "B", "C"].map((arm) => ({
				arm,
				revision: 0,
				payload: JSON.stringify({ arm, revision: 0 }),
			})),
		);
		expect(storage.readControl(seal)).toBe("MATCH");
		expect(storage.readControl({ ...seal, key: "different" })).toBe("CONFLICT");
		expect(init()).toBe("CONFLICT");
	});
	it("revalide sous verrou l’horloge, la borne exclue et les preuves complètes", () => {
		const { storage, db, books, dossier, seal } = setup();
		const read = () => {
			expect(db.isTransaction).toBe(true);
			return dossier;
		};
		expect(storage.initialize(seal, read, () => seal.verifiedAt - 1)).toBe(
			"INVALID_CONFIG",
		);
		expect(storage.initialize(seal, read, () => ABC_PILOT.startAt)).toBe(
			"EXPIRED",
		);
		expect(storage.initialize(seal, read, () => seal.expiresAt)).toBe(
			"EXPIRED",
		);
		expect(
			storage.initialize(
				seal,
				() => rehearsalDossier(now + 1),
				() => now + 1,
			),
		).toBe("MISSING_EVIDENCE");
		for (const changed of [
			{ key: "other" },
			{ verifiedAt: seal.verifiedAt - 1 },
			{ expiresAt: seal.expiresAt + 1 },
		]) {
			expect(storage.initialize({ ...seal, ...changed }, read, () => now)).toBe(
				"MISSING_EVIDENCE",
			);
		}
		expect(books()).toEqual([]);
		expect(storage.readControl(seal)).toBe("EMPTY");
	});
	it("refuse une version modifiée ou la copie JSON d’un dossier entre contrôle et écriture", () => {
		const { storage, dossier, seal, books } = setup();
		const changed = {
			...dossier,
			candidate: {
				...ABC_PILOT,
				version: "other",
			} as unknown as typeof ABC_PILOT,
		};
		expect(
			storage.initialize(
				seal,
				() => changed,
				() => now,
			),
		).toBe("INVALID_CONFIG");
		expect(
			storage.initialize(
				seal,
				() => JSON.parse(JSON.stringify(dossier)),
				() => now,
			),
		).toBe("NOT_AUTHORIZED");
		expect(books()).toEqual([]);
	});
	it("sérialise deux commandes concurrentes, sans double création après reprise à froid", () => {
		const path = file(),
			a = new DatabaseSync(path),
			b = new DatabaseSync(path);
		try {
			const winner = setup(a),
				loser = setup(b);
			b.exec("PRAGMA busy_timeout=0");
			let result: ReturnType<typeof loser.init> | undefined;
			expect(
				winner.storage.initialize(
					winner.seal,
					() => {
						result = loser.init();
						return winner.dossier;
					},
					() => now,
				),
			).toBe("INIT_OK");
			expect(result).toBe("INIT_UNKNOWN");
			expect(loser.storage.readControl(loser.seal)).toBe("MATCH");
			expect(loser.init()).toBe("CONFLICT");
			expect(loser.books()).toHaveLength(3);
		} finally {
			a.close();
			b.close();
		}
	});
	it.each(["avant", "pendant", "panne"])(
		"STOP %s initialisation : veto durable sans livre",
		(phase) => {
			const { storage, db, books, seal, dossier } = setup();
			if (phase === "avant") storage.stop();
			const read = vi.fn(() => {
				storage.stop();
				if (phase === "panne") throw Error("UNAVAILABLE");
				return dossier;
			});
			expect(storage.initialize(seal, read, () => now)).toBe("STOPPED");
			expect(read).toHaveBeenCalledTimes(phase === "avant" ? 0 : 1);
			const cold = setup(db);
			cold.storage.stop();
			expect(cold.storage.readControl(seal)).toBe("STOPPED");
			expect(cold.init()).toBe("STOPPED");
			expect(books()).toEqual([]);
		},
	);
	it("STOP après progression préserve le curseur et les livres", () => {
		const { storage, db, books, seal, init } = setup();
		expect(init()).toBe("INIT_OK");
		db.exec(
			"UPDATE activation_control SET cursor=1; UPDATE activation_books SET revision=1",
		);
		const before = books();
		storage.stop();
		expect(
			db.prepare("SELECT cursor,state,stopped FROM activation_control").get(),
		).toEqual({ cursor: 1, state: "halted", stopped: 1 });
		expect(books()).toEqual(before);
		expect(storage.readControl(seal)).toBe("STOPPED");
	});
	it("STOP après la dernière clôture ne modifie pas l’état terminal", () => {
		const { storage, db, init } = setup();
		expect(init()).toBe("INIT_OK");
		db.prepare("UPDATE activation_control SET cursor=?,state='ended'").run(
			ABC_PILOT.count,
		);
		const control = db.prepare("SELECT * FROM activation_control");
		const before = control.get();
		storage.stop();
		expect(control.get()).toEqual(before);
	});
	it("panne au deuxième livre : transaction annulée, absence certaine", () => {
		const { storage, db, books, seal, init } = setup();
		db.exec(
			`CREATE TRIGGER fail_b BEFORE INSERT ON activation_books WHEN NEW.arm='B' BEGIN SELECT RAISE(ABORT,'FAULT'); END`,
		);
		expect(init()).toBe("INIT_UNKNOWN");
		expect(books()).toEqual([]);
		expect(storage.readControl(seal)).toBe("EMPTY");
		expect(db.isTransaction).toBe(false);
	});
	it("accusé perdu après commit : lecture indisponible puis rapprochement sans réécriture", () => {
		const path = file();
		const db = new DatabaseSync(path);
		const { storage, seal, init } = setup(db);
		const exec = db.exec.bind(db);
		const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
			exec(sql);
			if (sql === "COMMIT") throw Error("LOST_ACK");
		});
		try {
			expect(init()).toBe("INIT_UNKNOWN");
		} finally {
			spy.mockRestore();
			db.close();
		}
		expect(storage.readControl(seal)).toBe("UNAVAILABLE");
		const second = new DatabaseSync(path);
		try {
			const cold = setup(second);
			expect(cold.storage.readControl(seal)).toBe("MATCH");
			expect(cold.books()).toHaveLength(3);
			expect(cold.init()).toBe("CONFLICT");
		} finally {
			second.close();
		}
	});
	it.each([
		"UPDATE activation_control SET run_id='foreign'",
		"UPDATE activation_control SET manifest='other-version'",
		"UPDATE activation_control SET verified_at=verified_at+1",
		"DELETE FROM activation_books WHERE arm='B'",
		"UPDATE activation_books SET payload='{}' WHERE arm='A'",
		"UPDATE activation_books SET revision=1 WHERE arm='C'",
		"DELETE FROM activation_control; DELETE FROM activation_books",
		"DELETE FROM activation_once",
	])("fragment ou version modifiée : jamais de remise à plat (%s)", (sql) => {
		const { storage, db, books, seal, init } = setup();
		expect(init()).toBe("INIT_OK");
		db.exec(sql);
		const before = books();
		expect(storage.readControl(seal)).toBe("CONFLICT");
		expect(init()).toBe("CONFLICT");
		expect(books()).toEqual(before);
	});
	it.each(["activation_batches", "activation_operations"])(
		"interdit le démarrage sur historique orphelin : %s",
		(table) => {
			const { storage, db, books, seal, init } = setup();
			db.exec(
				`CREATE TABLE ${table}(revision INTEGER);INSERT INTO ${table} VALUES (1)`,
			);
			expect(storage.readControl(seal)).toBe("CONFLICT");
			expect(init()).toBe("CONFLICT");
			expect(books()).toEqual([]);
		},
	);
	it.each(["abc_control", "abc_books", "abc_watch_state", "abc_watch_events"])(
		"refuse la collision %s avant toute DDL",
		(table) => {
			const { db } = createSqliteStorage();
			db.exec(`CREATE TABLE ${table}(id INTEGER)`);
			expect(() => new ActivationStorage(db)).toThrow("CONFLICT");
			expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([
				{ name: table },
			]);
		},
	);
});
