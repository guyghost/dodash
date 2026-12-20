import type { DatabaseSync } from "node:sqlite";
import {
	ABC_PILOT,
	ABC_REHEARSAL_ID,
	type ActivationControl,
	type ActivationDossier,
	type ActivationInit,
	type ActivationSeal,
	checkActivationProofs,
	pilotCandidate,
} from "@dodash/models";

const arms = ["A", "B", "C"] as const;
const genesis = (arm: string) => JSON.stringify({ arm, revision: 0 });
const economic = ["activation_batches", "activation_operations"];
const local = [
	"activation_control",
	"activation_books",
	"activation_once",
	...economic,
];

/** Support réservé à la répétition locale, jamais au journal synthétique ni au surveillant. */
export class ActivationStorage {
	constructor(private readonly db: DatabaseSync) {
		if (this.foreign()) throw Error("CONFLICT");
		db.exec(`CREATE TABLE IF NOT EXISTS activation_control (
   id INTEGER PRIMARY KEY CHECK(id=1), run_id TEXT NOT NULL, dossier TEXT NOT NULL,
   verified_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, manifest TEXT NOT NULL,
   cursor INTEGER NOT NULL, state TEXT NOT NULL, stopped INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS activation_books (
   arm TEXT PRIMARY KEY CHECK(arm IN ('A','B','C')),revision INTEGER NOT NULL,payload TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS activation_once (id INTEGER PRIMARY KEY CHECK(id=1))`);
	}
	private foreign() {
		return this.db
			.prepare(
				"SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*'",
			)
			.all()
			.some(({ name }) => typeof name !== "string" || !local.includes(name));
	}
	private inspect(seal: ActivationSeal): ActivationControl {
		if (this.foreign()) return "CONFLICT";
		const control = this.db
			.prepare("SELECT * FROM activation_control WHERE id=1")
			.get();
		if (control?.run_id === ABC_REHEARSAL_ID && control.stopped === 1)
			return "STOPPED";
		for (const table of economic) {
			if (
				this.db
					.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
					.get(table) &&
				this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()
			)
				return "CONFLICT";
		}
		const books = this.db
			.prepare("SELECT arm,revision,payload FROM activation_books ORDER BY arm")
			.all();
		const used = this.db.prepare("SELECT 1 FROM activation_once").get();
		if (!control) return !used && books.length === 0 ? "EMPTY" : "CONFLICT";
		return used &&
			control.run_id === ABC_REHEARSAL_ID &&
			control.manifest === pilotCandidate &&
			control.dossier === seal.key &&
			control.verified_at === seal.verifiedAt &&
			control.expires_at === seal.expiresAt &&
			control.cursor === 0 &&
			control.state === "waiting" &&
			control.stopped === 0 &&
			books.length === arms.length &&
			arms.every(
				(arm, i) =>
					books[i]?.arm === arm &&
					books[i]?.revision === 0 &&
					books[i]?.payload === genesis(arm),
			)
			? "MATCH"
			: "CONFLICT";
	}
	private transaction<T>(begin: string, operation: () => T): T {
		this.db.exec(begin);
		try {
			const result = operation();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
	}
	readControl(seal: ActivationSeal): ActivationControl {
		try {
			return this.transaction("BEGIN", () => this.inspect(seal));
		} catch {
			return "UNAVAILABLE";
		}
	}
	stop(): void {
		if (this.foreign()) throw Error("CONFLICT");
		// Une seule instruction, y compris avant la création des livres ou dans le contrôle final.
		const result = this.db
			.prepare(`INSERT INTO activation_control VALUES (1,?,'',0,0,?,0,'halted',1)
   ON CONFLICT(id) DO UPDATE SET stopped=1,state=CASE WHEN state='waiting' THEN 'halted' ELSE state END WHERE run_id=excluded.run_id AND state<>'ended'`)
			.run(ABC_REHEARSAL_ID, pilotCandidate);
		if (
			result.changes !== 1 &&
			!this.db
				.prepare(
					"SELECT 1 FROM activation_control WHERE id=1 AND run_id=? AND state='ended'",
				)
				.get(ABC_REHEARSAL_ID)
		)
			throw Error("CONFLICT");
	}
	initialize(
		seal: ActivationSeal,
		read: () => ActivationDossier,
		now: () => number,
	): ActivationInit {
		const approved = { ...seal };
		try {
			return this.transaction<ActivationInit>("BEGIN IMMEDIATE", () => {
				const before = this.inspect(approved);
				if (before !== "EMPTY")
					return before === "STOPPED" ? "STOPPED" : "CONFLICT";
				let at: number, fresh: ReturnType<typeof checkActivationProofs>;
				try {
					const dossier = read();
					at = now();
					fresh = checkActivationProofs(dossier, at);
				} catch {
					// Valider aussi un STOP réentrant, même si la lecture des preuves échoue ensuite.
					return this.inspect(approved) === "STOPPED"
						? "STOPPED"
						: "INIT_UNKNOWN";
				}
				const after = this.inspect(approved);
				if (after !== "EMPTY")
					return after === "STOPPED" ? "STOPPED" : "CONFLICT";
				if (!Number.isSafeInteger(at) || at < approved.verifiedAt)
					return "INVALID_CONFIG";
				if (at >= ABC_PILOT.startAt || at >= approved.expiresAt)
					return "EXPIRED";
				if (typeof fresh === "string") return fresh;
				if (
					fresh.key !== approved.key ||
					fresh.verifiedAt !== approved.verifiedAt ||
					fresh.expiresAt !== approved.expiresAt
				)
					return "MISSING_EVIDENCE";
				this.db.exec("INSERT INTO activation_once VALUES(1)");
				this.db
					.prepare(
						`INSERT INTO activation_control VALUES (1,?,?,?,?,?,0,'waiting',0)`,
					)
					.run(
						ABC_REHEARSAL_ID,
						fresh.key,
						fresh.verifiedAt,
						fresh.expiresAt,
						pilotCandidate,
					);
				const insert = this.db.prepare(
					"INSERT INTO activation_books VALUES (?,0,?)",
				);
				for (const arm of arms) insert.run(arm, genesis(arm));
				if (this.inspect(approved) !== "MATCH") throw Error("CONFLICT");
				return "INIT_OK";
			});
		} catch {
			return "INIT_UNKNOWN";
		}
	}
}
