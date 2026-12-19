import { createHash } from "node:crypto";
import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
	type ContinuousCode,
	type ContinuousCommit,
	type ContinuousSnapshot,
	type ContinuousStages,
	type ContinuousStorage,
	validateContinuousBatch,
	validateContinuousStages,
	validContinuousSnapshot,
} from "@dodash/models";

export type JournalStorage = {
	sql: {
		exec(
			statement: string,
			...values: (string | number)[]
		): { toArray(): Record<string, unknown>[] };
	};
	transactionSync<T>(operation: () => T): T;
};
type Books = ContinuousSnapshot["books"];
const arms = ["A", "B", "C"] as const;
const emptyBooks = {
	A: { arm: "A", revision: 0 },
	B: { arm: "B", revision: 0 },
	C: { arm: "C", revision: 0 },
};
class Conflict extends Error {}
function check(condition: unknown): asserts condition {
	if (!condition) throw new Conflict("CONFLICT");
}
function encode(value: unknown): string {
	const text = JSON.stringify(value, (_key, item) => {
		check(typeof item !== "number" || Number.isFinite(item));
		return item;
	});
	check(typeof text === "string");
	return text;
}
function decode(text: unknown) {
	check(typeof text === "string");
	try {
		return JSON.parse(text);
	} catch {
		throw new Conflict("CONFLICT");
	}
}
const digest = (text: string) =>
	createHash("sha256").update(text).digest("hex");
function withinLimit(...texts: string[]) {
	// Marge pour les autres colonnes et l’encodage d’une ligne DO SQLite (< 2 Mio).
	check(
		texts.reduce((n, text) => n + new TextEncoder().encode(text).length, 0) <
			1_950_000,
	);
}
const fingerprints = (books: Books) =>
	arms.map((arm) => digest(encode(books[arm])));
function evidence(staged: ContinuousStages) {
	return encode(
		arms.map((arm) => {
			const { next, ...proof } = staged[arm];
			return { ...proof, bookHash: digest(encode(next)) };
		}),
	);
}

// Un DO dédié à un seul manifeste. Les trois livres sont remplacés ensemble ;
// les observations, décisions et opérations restent append-only à chaque révision.
export class AbcJournal implements ContinuousStorage {
	private readonly identity: string;
	constructor(
		private readonly storage: JournalStorage,
		manifest: typeof ABC_CONTINUOUS = ABC_CONTINUOUS,
	) {
		this.identity = encode(manifest);
		this.sql(`CREATE TABLE IF NOT EXISTS abc_control (
			id INTEGER PRIMARY KEY CHECK(id=1), manifest TEXT NOT NULL, cursor INTEGER NOT NULL,
			state TEXT NOT NULL, stopped INTEGER NOT NULL, code TEXT NOT NULL, seal TEXT NOT NULL)`);
		this.sql(`CREATE TABLE IF NOT EXISTS abc_books (
			arm TEXT PRIMARY KEY CHECK(arm IN ('A','B','C')), revision INTEGER NOT NULL, payload TEXT NOT NULL)`);
		this.sql(`CREATE TABLE IF NOT EXISTS abc_batches (
			revision INTEGER PRIMARY KEY, close_ms INTEGER UNIQUE NOT NULL,
			batch TEXT NOT NULL, evidence TEXT NOT NULL, previous TEXT NOT NULL)`);
		this.sql(`CREATE TABLE IF NOT EXISTS abc_operations (
			arm TEXT NOT NULL, product TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
			PRIMARY KEY(arm,product,id))`);
		this.sql(
			"CREATE INDEX IF NOT EXISTS abc_operations_revision ON abc_operations(revision)",
		);
	}
	private sql(statement: string, ...values: (string | number)[]) {
		return this.storage.sql.exec(statement, ...values).toArray();
	}
	private genesis(books: Books) {
		return digest(encode([this.identity, 0, fingerprints(books)]));
	}
	private seal(
		revision: number,
		previous: string,
		batch: string,
		proof: string,
	) {
		return digest(encode([this.identity, revision, previous, batch, proof]));
	}
	private bootstrap(
		books: Books,
		state: "waiting" | "failed" | "halted",
		code: ContinuousCode,
	) {
		check(
			ABC_CONTINUOUS.transport === "SYNTHETIC" &&
				this.identity === encode(ABC_CONTINUOUS),
		);
		const [existing] = this.sql("SELECT manifest FROM abc_control");
		if (existing) {
			check(existing.manifest === this.identity);
			return;
		}
		check(
			!this.sql("SELECT 1 FROM abc_batches LIMIT 1").length &&
				!this.sql("SELECT 1 FROM abc_operations LIMIT 1").length &&
				!this.sql("SELECT 1 FROM abc_books LIMIT 1").length,
		);
		this.sql(
			"INSERT INTO abc_control VALUES (1,?,0,?,?,?,?)",
			this.identity,
			state,
			Number(state !== "waiting"),
			code,
			this.genesis(books),
		);
		for (const arm of arms) {
			check(encode(books[arm]) === encode(emptyBooks[arm]));
			const payload = encode(books[arm]);
			withinLimit(payload);
			this.sql("INSERT INTO abc_books VALUES (?,0,?)", arm, payload);
		}
	}
	initialize(books: Books) {
		this.storage.transactionSync(() =>
			this.bootstrap(books, "waiting", "WAIT"),
		);
	}
	// Lecture bornée : dernier lot, index des opérations du lot et trois livres uniquement.
	private load(expected?: ContinuousStages) {
		const [row] = this.sql("SELECT * FROM abc_control");
		check(
			row && row.manifest === this.identity && typeof row.seal === "string",
		);
		const { cursor, state, stopped, seal } = row;
		check(
			typeof cursor === "number" &&
				(state === "waiting" ||
					state === "halted" ||
					state === "failed" ||
					state === "ended"),
		);
		check(stopped === Number(state === "halted" || state === "failed"));
		const records = this.sql("SELECT * FROM abc_books ORDER BY arm");
		const books = {} as Books;
		for (const [i, arm] of arms.entries()) {
			const book = records[i];
			check(book?.arm === arm && book.revision === cursor);
			books[arm] = decode(book.payload);
		}
		const [latest] = this.sql(
			"SELECT * FROM abc_batches ORDER BY revision DESC LIMIT 1",
		);
		const index = this.sql(
			"SELECT * FROM abc_operations WHERE revision>=?",
			cursor,
		);
		let last: ContinuousBatch | null = null;
		if (cursor === 0) {
			check(!latest && !index.length && seal === this.genesis(books));
		} else {
			check(
				latest &&
					latest.revision === cursor &&
					typeof latest.previous === "string" &&
					typeof latest.batch === "string" &&
					typeof latest.evidence === "string",
			);
			check(
				seal ===
					this.seal(cursor, latest.previous, latest.batch, latest.evidence),
			);
			last = decode(latest.batch);
			check(last && last.close === latest.close_ms);
			const proofs = decode(latest.evidence);
			check(Array.isArray(proofs) && proofs.length === 3);
			const keys = new Set(
				index.map((r) => encode([r.revision, r.arm, r.product, r.id])),
			);
			for (const [i, arm] of arms.entries()) {
				const proof = proofs[i];
				check(
					proof?.arm === arm && proof.bookHash === digest(encode(books[arm])),
				);
				for (const op of proof.operations)
					check(keys.delete(encode([cursor, arm, op.product, op.id])));
			}
			check(keys.size === 0);
		}
		const snapshot: ContinuousSnapshot = {
			control: { cursor, state, stopped: !!stopped },
			manifest: ABC_CONTINUOUS,
			books,
			last,
		};
		check(validContinuousSnapshot(snapshot));
		if (expected && cursor !== expected.A.previousRevision) {
			check(
				cursor === expected.A.revision &&
					latest?.evidence === evidence(expected),
			);
		}
		return { snapshot, seal };
	}
	read(expected?: ContinuousStages): ContinuousSnapshot | "CONFLICT" {
		try {
			return this.load(expected).snapshot;
		} catch (error) {
			if (error instanceof Conflict) return "CONFLICT";
			throw error;
		}
	}
	commit(
		previous: ContinuousSnapshot,
		batch: ContinuousBatch,
		staged: ContinuousStages,
	): ContinuousCommit {
		try {
			return this.storage.transactionSync<ContinuousCommit>(() => {
				const { snapshot, seal } = this.load();
				const { cursor, stopped, state } = snapshot.control;
				if (stopped) return "STOPPED";
				const revision = previous.control.cursor + 1;
				check(
					validateContinuousStages(staged, batch, revision - 1) ===
						"ALL_STAGED",
				);
				const proof = evidence(staged);
				const data = encode(batch);
				withinLimit(proof, data);
				if (revision <= cursor) {
					const [saved] = this.sql(
						"SELECT batch,evidence FROM abc_batches WHERE revision=?",
						revision,
					);
					return saved?.batch === data && saved.evidence === proof
						? "DUPLICATE"
						: "CONFLICT";
				}
				check(
					state === "waiting" &&
						revision === cursor + 1 &&
						encode(previous) === encode(snapshot),
				);
				const close =
					ABC_CONTINUOUS.startAt + revision * ABC_CONTINUOUS.intervalMs;
				check(
					validateContinuousBatch(batch, close, snapshot.last) ===
						"BATCH_READY",
				);
				for (const arm of arms) {
					const stage = staged[arm];
					const payload = encode(stage.next);
					withinLimit(payload);
					// Vérifier l’identité effectivement sérialisée, pas seulement l’objet en mémoire.
					const persisted = decode(payload);
					check(persisted?.arm === arm && persisted.revision === revision);
					for (const { product, id } of stage.operations) {
						const inserted = this.sql(
							"INSERT INTO abc_operations VALUES (?,?,?,?) ON CONFLICT DO NOTHING RETURNING id",
							arm,
							product,
							id,
							revision,
						);
						check(inserted.length === 1);
					}
					this.sql(
						"UPDATE abc_books SET revision=?,payload=? WHERE arm=?",
						revision,
						payload,
						arm,
					);
				}
				this.sql(
					"INSERT INTO abc_batches VALUES (?,?,?,?,?)",
					revision,
					close,
					data,
					proof,
					seal,
				);
				const next = revision === ABC_CONTINUOUS.count ? "ended" : "waiting";
				this.sql(
					"UPDATE abc_control SET cursor=?,state=?,code='COMMIT_OK',seal=?",
					revision,
					next,
					this.seal(revision, seal, data, proof),
				);
				return "COMMIT_OK";
			});
		} catch (error) {
			return error instanceof Conflict ? "CONFLICT" : "COMMIT_UNKNOWN";
		}
	}
	stop(state: "failed" | "halted", code: ContinuousCode) {
		this.storage.transactionSync(() => {
			// Même un STOP précédant la première préparation doit survivre au bootstrap.
			this.bootstrap(emptyBooks, state, code);
			this.sql(
				"UPDATE abc_control SET state=?,stopped=1,code=? WHERE state='waiting' AND manifest=?",
				state,
				code,
				this.identity,
			);
		});
	}
	counts() {
		const [row] =
			this.sql(`SELECT (SELECT COUNT(*) FROM abc_batches) AS batches,
			(SELECT COALESCE(SUM(json_array_length(value,'$.decisions')),0) FROM abc_batches,json_each(evidence)) AS decisions,
			(SELECT COUNT(*) FROM abc_operations) AS operations`);
		return {
			batches: Number(row?.batches),
			decisions: Number(row?.decisions),
			operations: Number(row?.operations),
		};
	}
}
