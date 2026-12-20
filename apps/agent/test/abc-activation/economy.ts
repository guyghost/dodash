import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
	ABC_CONTINUOUS,
	ABC_REHEARSAL_ID,
	type ActivationControl,
	type ActivationSeal,
	type ActivationTick,
	type ContinuousBatch,
	type ContinuousCommit,
	type ContinuousEffects,
	type ContinuousSnapshot,
	type ContinuousStages,
	continuousStage,
	continuousStop,
	decodePaperAbcPilotMarket,
	type ParityRow,
	pilotCandidate,
	runPaperAbcContinuousWake,
	validateContinuousBatch,
	validateContinuousStages,
	validContinuousSnapshot,
} from "@dodash/models";
import {
	type PaperAbcBook,
	type PaperAbcStep,
	stepPaperAbcBook,
} from "../../../../packages/backtest/scripts/abc-book.js";
import { stats } from "../../scripts/breakout-stats.mjs";
import { enduranceIndicators } from "../abc-endurance/indicators.js";

const arms = ["A", "B", "C"] as const;
const {
	products,
	startAt,
	intervalMs,
	count,
	warmup,
	broker,
	initialUsdPerProduct,
} = ABC_CONTINUOUS;
type Options = {
	seal: ActivationSeal;
	beforeCommit?: () => void;
	reference?: (
		batch: ContinuousBatch,
		previous: ContinuousSnapshot,
	) => PaperAbcStep["indicators"];
	loseAck?: boolean;
};
const running = new WeakSet<DatabaseSync>();
class Conflict extends Error {}
function check(ok: unknown): asserts ok {
	if (!ok) throw new Conflict("CONFLICT");
}
function parse<T>(value: unknown): T {
	check(typeof value === "string");
	try {
		return JSON.parse(value);
	} catch {
		throw new Conflict("CONFLICT");
	}
}
const hash = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function transaction<T>(
	db: DatabaseSync,
	begin: "BEGIN" | "BEGIN IMMEDIATE",
	work: () => T,
): T {
	db.exec(begin);
	try {
		const result = work();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
export function createActivationTables(db: DatabaseSync) {
	db.exec(`CREATE TABLE IF NOT EXISTS activation_batches(
 revision INTEGER PRIMARY KEY,close_ms INTEGER UNIQUE NOT NULL,batch TEXT NOT NULL,evidence TEXT NOT NULL,seal TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS activation_operations(
 revision INTEGER NOT NULL,arm TEXT NOT NULL,product TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(arm,product,id));
 CREATE INDEX IF NOT EXISTS activation_operation_revision ON activation_operations(revision);`);
}
function evidence(staged: ContinuousStages) {
	return JSON.stringify(
		arms.map((arm) => {
			const { next, ...trace } = staged[arm];
			return { ...trace, runId: ABC_REHEARSAL_ID, bookHash: hash(next) };
		}),
	);
}
type Proof = Omit<ContinuousStages["A"], "next"> & { bookHash: string };
function identity(db: DatabaseSync, expected?: ActivationSeal) {
	check(db.prepare("SELECT 1 FROM activation_once WHERE id=1").get());
	const row = db.prepare("SELECT * FROM activation_control WHERE id=1").get();
	check(
		row &&
			row.run_id === ABC_REHEARSAL_ID &&
			row.manifest === pilotCandidate &&
			typeof row.dossier === "string" &&
			row.dossier.length > 0,
	);
	if (expected)
		check(
			row.dossier === expected.key &&
				row.verified_at === expected.verifiedAt &&
				row.expires_at === expected.expiresAt,
		);
	return row;
}
function load(
	db: DatabaseSync,
	expected?: ActivationSeal,
	staged?: ContinuousStages,
): ContinuousSnapshot {
	const { cursor, state, stopped, dossier } = identity(db, expected);
	check(
		typeof cursor === "number" &&
			(state === "waiting" ||
				state === "halted" ||
				state === "failed" ||
				state === "ended") &&
			stopped === Number(state === "halted" || state === "failed"),
	);
	const records = db
		.prepare("SELECT * FROM activation_books ORDER BY arm")
		.all();
	check(records.length === 3);
	const books = {} as ContinuousSnapshot["books"];
	for (const [i, arm] of arms.entries()) {
		const r = records[i];
		check(r?.arm === arm && r.revision === cursor);
		books[arm] = parse(r.payload);
		if (!cursor) check(r.payload === JSON.stringify({ arm, revision: 0 }));
	}
	const latest = db
		.prepare("SELECT * FROM activation_batches ORDER BY revision DESC LIMIT 1")
		.get();
	const operations = db
		.prepare("SELECT * FROM activation_operations WHERE revision>=?")
		.all(cursor);
	let last: ContinuousBatch | null = null;
	if (!cursor) check(!latest && !operations.length);
	else {
		check(
			latest?.revision === cursor &&
				latest.seal === hash([dossier, cursor, latest.batch, latest.evidence]),
		);
		last = parse<ContinuousBatch>(latest.batch);
		check(last?.close === latest.close_ms);
		const trace = parse<Proof[]>(latest.evidence);
		check(Array.isArray(trace) && trace.length === 3);
		const keys = new Set(
			operations.map((r) =>
				JSON.stringify([r.revision, r.arm, r.product, r.id]),
			),
		);
		for (const [i, arm] of arms.entries()) {
			const proof = trace[i];
			check(
				proof?.arm === arm &&
					proof.runId === ABC_REHEARSAL_ID &&
					proof.bookHash === hash(books[arm]),
			);
			for (const op of proof.operations)
				check(keys.delete(JSON.stringify([cursor, arm, op.product, op.id])));
		}
		check(!keys.size);
		if (staged && cursor !== staged.A.previousRevision)
			check(
				cursor === staged.A.revision && latest.evidence === evidence(staged),
			);
	}
	// Only the immutable economic protocol enters C1. Its synthetic manifest is
	// never the authorization identity or the storage namespace of the rehearsal.
	const snapshot: ContinuousSnapshot = {
		control: { state, cursor, stopped: !!stopped },
		manifest: ABC_CONTINUOUS,
		books,
		last,
	};
	check(validContinuousSnapshot(snapshot));
	return snapshot;
}

/** Reopening a used ledger is not initialization recovery: require its latest complete receipt. */
export function readRehearsalControl(
	db: DatabaseSync,
	seal: ActivationSeal,
): ActivationControl {
	try {
		const { control } = transaction(db, "BEGIN", () => load(db, seal));
		switch (control.state) {
			case "waiting":
				return "MATCH";
			case "failed":
				return "FAILED";
			case "ended":
				return "ENDED";
			case "halted":
				return "STOPPED";
			default:
				return "CONFLICT";
		}
	} catch (error) {
		return error instanceof Conflict ? "CONFLICT" : "UNAVAILABLE";
	}
}

function publish(
	db: DatabaseSync,
	seal: ActivationSeal,
	previous: ContinuousSnapshot,
	batch: ContinuousBatch,
	stages: ContinuousStages,
): ContinuousCommit {
	return transaction(db, "BEGIN IMMEDIATE", () => {
		const current = load(db, seal);
		if (current.control.stopped) return "STOPPED";
		const { cursor } = previous.control;
		const revision = cursor + 1;
		const data = JSON.stringify(batch),
			proof = evidence(stages);
		check(validateContinuousStages(stages, batch, cursor) === "ALL_STAGED");
		if (current.control.cursor === revision) {
			const saved = db
				.prepare(
					"SELECT batch,evidence FROM activation_batches WHERE revision=?",
				)
				.get(revision);
			return saved?.batch === data && saved.evidence === proof
				? "DUPLICATE"
				: "CONFLICT";
		}
		check(
			current.control.state === "waiting" &&
				JSON.stringify(current) === JSON.stringify(previous),
		);
		check(
			validateContinuousBatch(
				batch,
				startAt + revision * intervalMs,
				current.last,
			) === "BATCH_READY",
		);
		const insert = db.prepare(
			"INSERT INTO activation_operations VALUES (?,?,?,?) ON CONFLICT DO NOTHING",
		);
		const update = db.prepare(
			"UPDATE activation_books SET revision=?,payload=? WHERE arm=? AND revision=?",
		);
		for (const arm of arms) {
			const stage = stages[arm];
			for (const op of stage.operations)
				check(insert.run(revision, arm, op.product, op.id).changes === 1);
			check(
				update.run(revision, JSON.stringify(stage.next), arm, cursor)
					.changes === 1,
			);
		}
		db.prepare("INSERT INTO activation_batches VALUES(?,?,?,?,?)").run(
			revision,
			batch.close,
			data,
			proof,
			hash([seal.key, revision, data, proof]),
		);
		check(
			db
				.prepare(
					"UPDATE activation_control SET cursor=?,state=? WHERE id=1 AND cursor=? AND stopped=0 AND state='waiting'",
				)
				.run(revision, revision === count ? "ended" : "waiting", cursor)
				.changes === 1,
		);
		return "COMMIT_OK";
	});
}

/** The controller alone owns initialization. No path here can create a run or reset it. */
export async function runActivationTick(
	db: DatabaseSync,
	now: number | (() => number),
	responses: readonly unknown[],
	options: Options,
): Promise<ActivationTick> {
	if (running.has(db)) return { code: "BUSY", ended: false };
	running.add(db);
	try {
		const seal = { ...options.seal };
		const control = db
			.prepare("SELECT * FROM activation_control WHERE id=1")
			.get();
		if (!control) return { code: "DISABLED", ended: false };
		if (
			control.run_id === ABC_REHEARSAL_ID &&
			control.stopped === 1 &&
			control.state === "halted"
		)
			return { code: "HALTED", ended: false };
		identity(db, seal);
		createActivationTables(db);
		let gridFailure: "INVALID_GRID" | "STORAGE_UNAVAILABLE" | undefined;
		const effects: ContinuousEffects = {
			now: typeof now === "function" ? now : () => now,
			read(staged) {
				try {
					return transaction(db, "BEGIN", () => load(db, seal, staged));
				} catch (e) {
					if (e instanceof Conflict) return "CONFLICT";
					throw e;
				}
			},
			stop(state) {
				const result = db
					.prepare(
						"UPDATE activation_control SET stopped=1,state=? WHERE run_id=? AND dossier=? AND state='waiting'",
					)
					.run(state, ABC_REHEARSAL_ID, seal.key);
				if (result.changes !== 1) check(identity(db, seal).stopped === 1);
			},
			async fetch(_close, { control: { cursor }, last }) {
				const market = decodePaperAbcPilotMarket({
					cursor,
					previous: last,
					responses,
					now: effects.now(),
				});
				if (market !== "INVALID_GRID") return market;
				const stop = continuousStop(market);
				try {
					effects.stop(
						stop.state === "failed" ? "failed" : "halted",
						stop.code,
					);
					gridFailure = "INVALID_GRID";
				} catch {
					gridFailure = "STORAGE_UNAVAILABLE";
				}
				return "SOURCE_UNAVAILABLE";
			},
			indicators(batch, previous) {
				if (!options.reference) return enduranceIndicators(batch, previous);
				const closedBatch = Object.fromEntries(
					batch.series.map(({ productId, candles }) => [
						productId,
						previous.control.cursor ? candles.slice(1) : candles,
					]),
				);
				return { closedBatch, indicators: options.reference(batch, previous) };
			},
			async stage(arm, book, batch, inputs, index) {
				const { closedBatch, indicators } = inputs as Pick<
					PaperAbcStep,
					"closedBatch" | "indicators"
				>;
				const result = await stepPaperAbcBook({
					arm,
					previous: index === 0 ? null : (book as PaperAbcBook),
					closedBatch,
					indicators,
				});
				if (result === "INVALID") throw Error("INVALID_STEP");
				return continuousStage(arm, index, batch, {
					next: result.next,
					decisions: result.decisions.map((decision, i) => {
						const productId = products[i];
						if (
							!productId ||
							decision.productId !== productId ||
							decision.closeAt !== batch.close
						)
							throw Error("INVALID_DECISION");
						return { productId, decision };
					}),
					operations: result.operations.map((payload) => ({
						product: payload.product,
						id: payload.id,
						payload,
					})),
				});
			},
			commit(previous, batch, stages) {
				options.beforeCommit?.();
				try {
					const code = publish(db, seal, previous, batch, stages);
					return options.loseAck && code === "COMMIT_OK"
						? "COMMIT_UNKNOWN"
						: code;
				} catch (e) {
					return e instanceof Conflict ? "CONFLICT" : "COMMIT_UNKNOWN";
				}
			},
		};
		const result = await runPaperAbcContinuousWake(effects);
		return {
			code:
				gridFailure && result.code === "SOURCE_UNAVAILABLE"
					? gridFailure
					: result.code,
			ended: result.state === "ended",
		};
	} catch (error) {
		return {
			code: error instanceof Conflict ? "CONFLICT" : "STORAGE_UNAVAILABLE",
			ended: false,
		};
	} finally {
		running.delete(db);
	}
}

/** Only reporting scans history. Normal wakes restore the last receipt and bounded books. */
export function activationMetrics(db: DatabaseSync) {
	try {
		return transaction(db, "BEGIN", () => {
			const {
				control: { cursor },
			} = load(db);
			if (!cursor) return null;
			const { dossier } = identity(db);
			const candles: Record<
				string,
				ContinuousBatch["series"][number]["candles"][number][]
			> = {};
			const rows: Record<PaperAbcStep["arm"], ParityRow[]> = {
				A: [],
				B: [],
				C: [],
			};
			for (const product of products) candles[product] = [];
			let previous: ContinuousBatch | null = null,
				revision = 0;
			for (const row of db
				.prepare("SELECT * FROM activation_batches ORDER BY revision")
				.iterate()) {
				revision++;
				check(
					row.revision === revision &&
						row.seal === hash([dossier, revision, row.batch, row.evidence]),
				);
				const batch = parse<ContinuousBatch>(row.batch);
				check(
					validateContinuousBatch(
						batch,
						startAt + revision * intervalMs,
						previous,
					) === "BATCH_READY" && row.close_ms === batch.close,
				);
				for (const series of batch.series)
					candles[series.productId]!.push(
						...(previous ? series.candles.slice(1) : series.candles),
					);
				const trace = parse<Proof[]>(row.evidence);
				check(trace.length === 3);
				for (const [i, arm] of arms.entries()) {
					const proof = trace[i];
					check(
						proof?.arm === arm &&
							proof.runId === ABC_REHEARSAL_ID &&
							proof.revision === revision &&
							proof.fingerprint === batch.fingerprint &&
							proof.decisions.length === 4,
					);
					for (const { decision } of proof.decisions)
						rows[arm].push(decision as ParityRow);
				}
				previous = batch;
			}
			check(revision === cursor);
			const input = {
				warmup,
				initialCapital: initialUsdPerProduct,
				intervalMs,
				candles,
				broker,
			};
			const compute = (arm: PaperAbcStep["arm"]) =>
				stats(input, rows[arm], products, true);
			return {
				cursor,
				arms: { A: compute("A"), B: compute("B"), C: compute("C") },
			};
		});
	} catch {
		return null;
	}
}
