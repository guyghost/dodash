import { createHash } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import {
	type ContinuousBatch,
	type ContinuousCommit,
	type ContinuousStages,
	type ExperimentSnapshot,
	experimentFreshness,
	ABC_EXPERIMENT as grid,
	type PaperAbcArm,
	type ParityRow,
	ABC_EXPERIMENT_LOCAL_ID as runId,
	validateExperimentBatch,
	validateExperimentStages,
	validExperimentSnapshot,
	type WatchEvidence,
} from "@dodash/models";

const arms = ["A", "B", "C"] as const;
const manifest = JSON.stringify(grid);
const genesis = (arm: PaperAbcArm) => ({ arm, revision: 0 });
const hash = (...parts: string[]) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const root = hash(
	runId,
	manifest,
	...arms.map((a) => JSON.stringify(genesis(a))),
);
const closeAt = (cursor: number) => grid.startAt + cursor * grid.intervalMs;
type Row = Record<string, SQLOutputValue>;
type Proof = Omit<ContinuousStages["A"], "next"> & { bookHash: string };
type Entry = { batch: ContinuousBatch; rows: Record<PaperAbcArm, ParityRow[]> };
type Init = "INIT_OK" | "INIT_UNKNOWN" | "CONFLICT" | "STOPPED" | "EXPIRED";
type Commit = ContinuousCommit | "LAG_LIMIT" | "INVALID_GRID";
class Conflict extends Error {
	constructor() {
		super("CONFLICT");
	}
}
function check(ok: unknown): asserts ok {
	if (!ok) throw new Conflict();
}
function encode(value: unknown) {
	const text = JSON.stringify(value, (_key, item) => {
		check(typeof item !== "number" || Number.isFinite(item));
		return item;
	});
	check(typeof text === "string");
	return text;
}
function parse<T>(text: unknown): T {
	check(typeof text === "string");
	try {
		return JSON.parse(text);
	} catch {
		throw new Conflict();
	}
}
function proof(stages: ContinuousStages) {
	const payloads = {} as Record<PaperAbcArm, string>;
	const evidence = encode(
		arms.map((arm) => {
			const { next, ...trace } = stages[arm];
			payloads[arm] = encode(next);
			return { ...trace, bookHash: hash(payloads[arm]) };
		}),
	);
	return { evidence, payloads };
}
function decisions(trace: Pick<Proof, "decisions">, close: number) {
	check(
		Array.isArray(trace.decisions) &&
			trace.decisions.length === grid.products.length,
	);
	return trace.decisions.map(({ productId, decision }, i) => {
		const row = decision as ParityRow;
		check(
			productId === grid.products[i] &&
				row?.productId === productId &&
				row.closeAt === close,
		);
		return row;
	});
}

const tables = [
	"experiment_once",
	"experiment_control",
	"experiment_books",
	"experiment_batches",
	"experiment_operations",
];
const schema = `CREATE TABLE experiment_once(id INTEGER PRIMARY KEY CHECK(id=1),kind TEXT NOT NULL CHECK(kind IN ('INIT','STOP'))) STRICT;
 CREATE TABLE experiment_control(id INTEGER PRIMARY KEY CHECK(id=1),run_id TEXT NOT NULL,manifest TEXT NOT NULL,
 cursor INTEGER NOT NULL,state TEXT NOT NULL,stopped INTEGER NOT NULL,seal TEXT NOT NULL) STRICT;
 CREATE TABLE experiment_books(arm TEXT PRIMARY KEY CHECK(arm IN ('A','B','C')),revision INTEGER NOT NULL,payload TEXT NOT NULL) STRICT;
 CREATE TABLE experiment_batches(revision INTEGER PRIMARY KEY CHECK(revision>0),close_ms INTEGER UNIQUE NOT NULL,batch TEXT NOT NULL,evidence TEXT NOT NULL,previous TEXT NOT NULL,seal TEXT NOT NULL) STRICT;
 CREATE TABLE experiment_operations(revision INTEGER NOT NULL CHECK(revision>0),arm TEXT NOT NULL,product TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(arm,product,id)) STRICT;
 CREATE INDEX experiment_operations_revision ON experiment_operations(revision)`;

/** Une base vierge ou cette répétition locale uniquement. Aucun chemin de remise à plat. */
export class ExperimentStorage {
	private readonly db: DatabaseSync;
	constructor(db: DatabaseSync) {
		this.db = db;
		const existing = db
			.prepare(
				"SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*'",
			)
			.all();
		if (!existing.length) this.tx(true, () => db.exec(schema));
		else
			check(
				existing.length === tables.length &&
					tables.every((t) => existing.some((r) => r.name === t)),
			);
	}
	private tx<T>(write: boolean, fn: () => T): T {
		this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
		try {
			const value = fn();
			this.db.exec("COMMIT");
			return value;
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
	}
	initialize(now: () => number): Init {
		try {
			return this.tx<Init>(true, () => {
				const at = now();
				const current = this.load();
				if (current === "STOPPED") return "STOPPED";
				check(current === "EMPTY");
				if (!Number.isSafeInteger(at) || at < 0 || at >= grid.startAt)
					return "EXPIRED";
				this.db.exec("INSERT INTO experiment_once VALUES(1,'INIT')");
				this.db
					.prepare(
						"INSERT INTO experiment_control VALUES (1,?,?,0,'waiting',0,?)",
					)
					.run(runId, manifest, root);
				const insert = this.db.prepare(
					"INSERT INTO experiment_books VALUES(?,0,?)",
				);
				for (const arm of arms)
					check(insert.run(arm, encode(genesis(arm))).changes === 1);
				return "INIT_OK";
			});
		} catch (e) {
			return e instanceof Conflict ? "CONFLICT" : "INIT_UNKNOWN";
		}
	}
	stop(state: "failed" | "halted") {
		const persist = () => {
			this.db.exec("INSERT OR IGNORE INTO experiment_once VALUES(1,'STOP')");
			const marker = this.db.prepare("SELECT kind FROM experiment_once").get();
			if (marker?.kind === "STOP") return;
			const result = this.db
				.prepare(
					"UPDATE experiment_control SET state=?,stopped=1 WHERE id=1 AND run_id=? AND manifest=? AND state='waiting'",
				)
				.run(state, runId, manifest);
			if (!result.changes)
				check(
					this.db
						.prepare(
							"SELECT 1 FROM experiment_control WHERE run_id=? AND manifest=? AND (stopped=1 OR state='ended')",
						)
						.get(runId, manifest),
				);
		};
		if (this.db.isTransaction) persist();
		else this.tx(true, persist);
	}
	private control(metadataOnly = false) {
		const marker = this.db.prepare("SELECT kind FROM experiment_once").get();
		const row = this.db
			.prepare("SELECT * FROM experiment_control WHERE id=1")
			.get();
		if (!row) {
			if (!metadataOnly)
				check(
					!this.db
						.prepare(
							`SELECT 1 FROM experiment_books UNION ALL SELECT 1 FROM experiment_batches UNION ALL SELECT 1 FROM experiment_operations LIMIT 1`,
						)
						.get(),
				);
			check(!marker || marker.kind === "STOP");
			return marker ? ("STOPPED" as const) : ("EMPTY" as const);
		}
		const { cursor, state, stopped, seal } = row;
		check(
			marker?.kind === "INIT" &&
				row.run_id === runId &&
				row.manifest === manifest &&
				typeof seal === "string" &&
				typeof cursor === "number" &&
				Number.isSafeInteger(cursor) &&
				cursor >= 0 &&
				cursor <= grid.count &&
				(state === "waiting" ||
					state === "ended" ||
					state === "failed" ||
					state === "halted") &&
				stopped === Number(state === "failed" || state === "halted") &&
				(state === "ended") === (cursor === grid.count),
		);
		const control: ExperimentSnapshot["control"] = {
			cursor,
			state,
			stopped: !!stopped,
		};
		return { control, seal };
	}
	// Vérification du reçu courant sur réveil ; le rapport seul parcourt les préfixes.
	private receipt(
		row: Row,
		revision: number,
		parent: string,
		previous?: ContinuousBatch | null,
	) {
		const { batch: data, evidence, seal } = row;
		check(
			row.revision === revision &&
				row.previous === parent &&
				typeof data === "string" &&
				typeof evidence === "string" &&
				seal === hash(parent, data, evidence),
		);
		const batch = parse<ContinuousBatch>(data);
		check(
			batch?.close === row.close_ms &&
				validateExperimentBatch(batch, closeAt(revision), previous) ===
					"BATCH_READY",
		);
		const trace = parse<Proof[]>(evidence);
		check(Array.isArray(trace) && trace.length === arms.length);
		const rows = {} as Entry["rows"];
		const keys = new Set(
			this.db
				.prepare(
					"SELECT arm,product,id FROM experiment_operations WHERE revision=?",
				)
				.all(revision)
				.map((op) => JSON.stringify([op.arm, op.product, op.id])),
		);
		for (const [i, arm] of arms.entries()) {
			const step = trace[i];
			check(
				step?.arm === arm &&
					step.runId === runId &&
					step.revision === revision &&
					step.previousRevision === revision - 1 &&
					step.configHash === grid.arms[arm].configHash &&
					step.close === batch.close &&
					step.fingerprint === batch.fingerprint,
			);
			rows[arm] = decisions(step, batch.close);
			for (const op of step.operations)
				check(keys.delete(JSON.stringify([arm, op.product, op.id])));
		}
		check(keys.size === 0);
		return { batch, rows, trace, seal };
	}
	private load(expected?: ContinuousStages) {
		const saved = this.control();
		if (typeof saved === "string") return saved;
		const { control, seal } = saved;
		const { cursor } = control;
		const latest = this.db
			.prepare(
				"SELECT * FROM experiment_batches ORDER BY revision DESC LIMIT 1",
			)
			.get();
		check(
			!this.db
				.prepare("SELECT 1 FROM experiment_operations WHERE revision>? LIMIT 1")
				.get(cursor),
		);
		let last: ContinuousBatch | null = null,
			trace: Proof[] | undefined;
		if (cursor === 0) check(!latest && seal === root);
		else {
			check(latest?.seal === seal);
			const parent =
				cursor === 1
					? root
					: this.db
							.prepare("SELECT seal FROM experiment_batches WHERE revision=?")
							.get(cursor - 1)?.seal;
			check(typeof parent === "string");
			const receipt = this.receipt(latest, cursor, parent);
			last = receipt.batch;
			trace = receipt.trace;
		}
		const books = {} as ExperimentSnapshot["books"];
		const records = this.db
			.prepare("SELECT * FROM experiment_books ORDER BY arm")
			.all();
		check(records.length === arms.length);
		for (const [i, arm] of arms.entries()) {
			const r = records[i];
			check(
				r?.arm === arm &&
					r.revision === cursor &&
					typeof r.payload === "string",
			);
			check(
				trace
					? trace[i]?.bookHash === hash(r.payload)
					: r.payload === encode(genesis(arm)),
			);
			books[arm] = parse(r.payload);
		}
		const snapshot: ExperimentSnapshot = { runId, control, books, last };
		check(validExperimentSnapshot(snapshot));
		if (expected && cursor !== expected.A.previousRevision)
			check(
				cursor === expected.A.revision &&
					latest?.evidence === proof(expected).evidence,
			);
		return { snapshot, seal };
	}
	read(
		expected?: ContinuousStages,
	): ExperimentSnapshot | "EMPTY" | "STOPPED" | "CONFLICT" | "UNAVAILABLE" {
		try {
			return this.tx(false, () => {
				const saved = this.load(expected);
				return typeof saved === "string" ? saved : saved.snapshot;
			});
		} catch (error) {
			return error instanceof Conflict ? "CONFLICT" : "UNAVAILABLE";
		}
	}
	commit(
		previous: ExperimentSnapshot,
		batch: ContinuousBatch,
		stages: ContinuousStages,
		now: () => number,
	): Commit {
		try {
			return this.tx<Commit>(true, () => {
				const at = now();
				const saved = this.load();
				if (
					saved === "STOPPED" ||
					(typeof saved !== "string" && saved.snapshot.control.stopped)
				)
					return "STOPPED";
				check(
					typeof saved !== "string" &&
						validExperimentSnapshot(previous) &&
						previous.control.state === "waiting" &&
						!previous.control.stopped,
				);
				const cursor = previous.control.cursor,
					revision = cursor + 1;
				check(validateExperimentStages(stages, batch, cursor) === "ALL_STAGED");
				if (
					validateExperimentBatch(batch, closeAt(revision), previous.last) !==
					"BATCH_READY"
				)
					return "INVALID_GRID";
				const data = encode(batch),
					{ evidence, payloads } = proof(stages);
				if (saved.snapshot.control.cursor === revision) {
					const receipt = this.db
						.prepare(
							"SELECT batch,evidence FROM experiment_batches WHERE revision=?",
						)
						.get(revision);
					check(receipt?.batch === data && receipt.evidence === evidence);
					return "DUPLICATE";
				}
				check(
					saved.snapshot.control.cursor === cursor &&
						saved.snapshot.last?.fingerprint === previous.last?.fingerprint &&
						arms.every(
							(arm) =>
								JSON.stringify(saved.snapshot.books[arm]) ===
								JSON.stringify(previous.books[arm]),
						),
				);
				const fresh = experimentFreshness(cursor, at);
				if (fresh !== "FETCH_DUE")
					return fresh === "LAG_LIMIT" ? "LAG_LIMIT" : "INVALID_GRID";
				const insert = this.db.prepare(
					"INSERT INTO experiment_operations VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
				);
				const update = this.db.prepare(
					"UPDATE experiment_books SET revision=?,payload=? WHERE arm=? AND revision=?",
				);
				for (const arm of arms) {
					const stage = stages[arm];
					decisions(stage, batch.close);
					for (const op of stage.operations)
						check(insert.run(revision, arm, op.product, op.id).changes === 1);
					check(update.run(revision, payloads[arm], arm, cursor).changes === 1);
				}
				const seal = hash(saved.seal, data, evidence);
				check(
					this.db
						.prepare("INSERT INTO experiment_batches VALUES(?,?,?,?,?,?)")
						.run(revision, batch.close, data, evidence, saved.seal, seal)
						.changes === 1,
				);
				check(
					this.db
						.prepare(
							"UPDATE experiment_control SET cursor=?,state=?,seal=? WHERE cursor=? AND stopped=0 AND state='waiting' AND seal=?",
						)
						.run(
							revision,
							revision === grid.count ? "ended" : "waiting",
							seal,
							cursor,
							saved.seal,
						).changes === 1,
				);
				return "COMMIT_OK";
			});
		} catch (error) {
			return error instanceof Conflict ? "CONFLICT" : "COMMIT_UNKNOWN";
		}
	}
	history(limit: number): { cursor: number; batches: Entry[] } | null {
		try {
			return this.tx(false, () => {
				check(Number.isSafeInteger(limit) && limit >= 0 && limit <= grid.count);
				const saved = this.load();
				if (typeof saved === "string") return { cursor: 0, batches: [] };
				const { cursor } = saved.snapshot.control;
				const batches: Entry[] = [];
				let parent = root;
				for (const row of this.db
					.prepare(
						"SELECT * FROM experiment_batches WHERE revision<=? ORDER BY revision",
					)
					.iterate(limit)) {
					const { batch, rows, seal } = this.receipt(
						row,
						batches.length + 1,
						parent,
						batches.at(-1)?.batch ?? null,
					);
					batches.push({ batch, rows });
					parent = seal;
				}
				check(batches.length === Math.min(limit, cursor));
				return { cursor, batches };
			});
		} catch {
			return null;
		}
	}
	watch(): WatchEvidence {
		try {
			return this.tx<WatchEvidence>(false, () => {
				const saved = this.control(true);
				if (typeof saved === "string") return null;
				const { control } = saved;
				const books = this.db
					.prepare("SELECT arm,revision FROM experiment_books ORDER BY arm")
					.all();
				const revisions = {} as Record<PaperAbcArm, number>;
				check(books.length === 3);
				for (const [i, arm] of arms.entries()) {
					const row = books[i];
					check(
						row?.arm === arm &&
							typeof row.revision === "number" &&
							Number.isSafeInteger(row.revision) &&
							row.revision >= 0 &&
							row.revision <= grid.count,
					);
					revisions[arm] = row.revision;
				}
				const last = this.db
					.prepare(
						"SELECT revision,close_ms,seal FROM experiment_batches ORDER BY revision DESC LIMIT 1",
					)
					.get();
				const lastClose = control.cursor ? closeAt(control.cursor) : null;
				check(
					control.cursor
						? last?.revision === control.cursor &&
								last.close_ms === lastClose &&
								last.seal === saved.seal
						: !last && saved.seal === root,
				);
				return { runId, version: grid.version, control, revisions, lastClose };
			});
		} catch (e) {
			return e instanceof Conflict ? null : "UNAVAILABLE";
		}
	}
}
