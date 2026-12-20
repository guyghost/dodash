import { ABC_ENDURANCE as limits } from "@dodash/models";
import { AbcJournal, type JournalStorage } from "../abc-lab/journal.js";

export interface EnduranceStorage {
	transactionSync<T>(operation: () => T): T;
	sql: {
		readonly databaseSize: number;
		exec(
			statement: string,
			...values: (number | string)[]
		): {
			toArray(): Record<string, unknown>[];
			readonly rowsRead: number;
			readonly rowsWritten: number;
		};
	};
}

type Phase = "waiting" | "draining" | "stopped";
type State = Phase | "failed" | "halted" | "completed";
type Refusal =
	| "PAUSE"
	| "EXPIRED"
	| "BUDGET_LIMIT"
	| "CONFLICT"
	| "FAILED"
	| "HALTED"
	| "COMPLETED";
export type Reservation =
	| { code: Refusal }
	| {
			code: "DUE";
			attempt: number;
			cursor: number;
			previousState: Phase;
			retry48: boolean;
			pausedAt?: number;
	  };

// Un réveil interrompu ne restitue pas sa provision. Après succès, seule la
// consommation mesurée par les curseurs (index compris) reste imputée.
const hold = 128;
const interruptCursor = limits.interruptAt - 1;
const encoder = new TextEncoder();
function counter(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
		throw Error("INVALID_TELEMETRY");
	return value;
}
// Taille utile observée des colonnes, non pas mémoire de l’isolate ou pages SQLite.
function rowBytes(values: unknown[]) {
	let bytes = 0;
	for (const value of values) {
		if (typeof value === "string") bytes += encoder.encode(value).length;
		else if (typeof value === "number") bytes += 8;
		else if (value instanceof ArrayBuffer) bytes += value.byteLength;
	}
	return bytes;
}

/** Une instance par appel RPC, après autorisation et exclusion mutuelle par le DO. */
export class EnduranceGuard {
	private attempt = 0;
	private rowsRead = 0;
	private rowsWritten = 0;
	private baseWrites = 0;
	private maxRowBytes = 0;
	private stateBytes = 0;
	private cursor = -1;
	private active?: AbcJournal;
	private reserved = false;
	private readonly started: number;
	constructor(
		private readonly storage: EnduranceStorage,
		private readonly version: string,
		private readonly expiresAt: number,
		private readonly now: () => number = Date.now,
	) {
		this.started = now();
	}
	get journal() {
		if (!this.active || !this.reserved) throw Error("NOT_RESERVED");
		return this.active;
	}
	private sql(statement: string, ...bindings: (number | string)[]) {
		const cursor = this.storage.sql.exec(statement, ...bindings);
		const rows = cursor.toArray();
		this.rowsRead += counter(cursor.rowsRead);
		this.rowsWritten += counter(cursor.rowsWritten);
		this.maxRowBytes = Math.max(this.maxRowBytes, rowBytes(bindings));
		for (const row of rows)
			this.maxRowBytes = Math.max(
				this.maxRowBytes,
				rowBytes(Object.values(row)),
			);
		if (rows.length === 3 && rows.every((r) => typeof r.payload === "string"))
			this.stateBytes = rowBytes(rows.map((row) => row.payload));
		return rows;
	}
	private measured(): JournalStorage {
		return {
			transactionSync: (operation) => this.storage.transactionSync(operation),
			sql: {
				exec: (statement, ...bindings) => ({
					toArray: () => this.sql(statement, ...bindings),
				}),
			},
		};
	}
	metrics() {
		return {
			attempt: this.attempt,
			rowsRead: this.rowsRead,
			rowsWritten: this.rowsWritten,
			databaseBytes: counter(this.storage.sql.databaseSize),
			maxRowBytes: this.maxRowBytes,
			stateBytes: this.stateBytes,
			totalRowsWritten: this.baseWrites + this.rowsWritten,
		};
	}
	private limits(now: number) {
		if (
			!Number.isSafeInteger(this.expiresAt) ||
			!Number.isSafeInteger(this.started) ||
			!Number.isSafeInteger(now) ||
			this.started < this.expiresAt - limits.maxDurationMs ||
			now < this.started ||
			now >= this.expiresAt
		)
			return "EXPIRED";
		const metrics = this.metrics();
		if (
			now - this.started >= limits.maxElapsedMs ||
			metrics.databaseBytes >= limits.maxDbBytes ||
			metrics.totalRowsWritten >= limits.maxRowsWritten ||
			this.rowsWritten >= hold
		)
			return "BUDGET_LIMIT";
		return "DUE";
	}
	private ledger() {
		return this.sql("SELECT * FROM endurance_guard WHERE id=1")[0];
	}
	private admit(): Refusal | "DUE" {
		this.sql(`CREATE TABLE IF NOT EXISTS endurance_guard (
			id INTEGER PRIMARY KEY CHECK(id=1), version TEXT NOT NULL, expires INTEGER NOT NULL,
			attempt INTEGER NOT NULL, written INTEGER NOT NULL, retry INTEGER NOT NULL,
			paused INTEGER, phase TEXT NOT NULL)`);
		const row = this.ledger();
		if (row) {
			if (row.version !== this.version || row.expires !== this.expiresAt)
				return "CONFLICT";
			this.attempt = counter(row.attempt);
			this.baseWrites = counter(row.written);
			if (row.phase === "halted") return "HALTED";
			if (row.phase === "failed") return "FAILED";
			if (row.phase === "completed") return "COMPLETED";
			if (
				row.phase !== "waiting" &&
				row.phase !== "draining" &&
				row.phase !== "stopped"
			)
				return "CONFLICT";
			if (row.retry !== 0 && row.retry !== 1) return "CONFLICT";
			if (row.paused !== null) {
				const paused = counter(row.paused);
				const now = this.now();
				if (paused > now || paused < this.expiresAt - limits.maxDurationMs)
					return "CONFLICT";
				if (now < paused + limits.pauseMs) return "PAUSE";
			}
		}
		if (
			!row &&
			this.sql(
				"SELECT name FROM sqlite_master WHERE type='table' AND name='abc_control'",
			).length
		)
			return "CONFLICT";
		if (
			this.attempt >= limits.maxAttempts ||
			this.baseWrites + hold >= limits.maxRowsWritten
		)
			return "BUDGET_LIMIT";
		const allowed = this.limits(this.now());
		if (allowed !== "DUE") return allowed;
		this.attempt++;
		this.sql(
			`INSERT INTO endurance_guard VALUES (1,?,?,?,?,0,NULL,'waiting')
			ON CONFLICT(id) DO UPDATE SET attempt=excluded.attempt,written=excluded.written`,
			this.version,
			this.expiresAt,
			this.attempt,
			this.baseWrites + hold,
		);
		return "DUE";
	}
	reserve(): Reservation {
		if (this.attempt !== 0 || !this.version) return { code: "CONFLICT" };
		const initial = this.limits(this.now());
		if (initial !== "DUE") return { code: initial };
		const code = this.storage.transactionSync(() => this.admit());
		if (code !== "DUE") return { code };
		this.active = new AbcJournal(this.measured());
		this.active.initialize({
			A: { arm: "A", revision: 0 },
			B: { arm: "B", revision: 0 },
			C: { arm: "C", revision: 0 },
		});
		const snapshot = this.active.read();
		const ledger = this.ledger();
		if (snapshot === "CONFLICT" || !ledger || ledger.attempt !== this.attempt)
			return { code: "CONFLICT" };
		const { cursor, stopped, state } = snapshot.control;
		this.cursor = cursor;
		if (state === "failed") return { code: "FAILED" };
		if (stopped && cursor !== limits.count) return { code: "HALTED" };
		if (
			cursor >= this.attempt ||
			cursor > limits.count ||
			(cursor < limits.count && ledger.phase !== "waiting") ||
			(ledger.phase === "stopped" && !stopped)
		)
			return { code: "CONFLICT" };
		// Une perte de réponse au lot 72 ne doit jamais permettre de sauter la pause.
		if (cursor === limits.pauseAfter && ledger.paused === null) {
			this.sql(
				"UPDATE endurance_guard SET paused=? WHERE id=1 AND attempt=?",
				this.now(),
				this.attempt,
			);
			return { code: "PAUSE" };
		}
		if (
			(cursor > limits.pauseAfter && ledger.paused === null) ||
			(cursor < limits.pauseAfter && ledger.paused !== null) ||
			(cursor > interruptCursor && !ledger.retry) ||
			(cursor < interruptCursor && ledger.retry)
		)
			return { code: "CONFLICT" };
		const limit = this.limits(this.now());
		if (limit !== "DUE") return { code: limit };
		this.reserved = true;
		return {
			code,
			attempt: this.attempt,
			cursor,
			previousState: stopped
				? "stopped"
				: cursor === limits.count
					? "draining"
					: "waiting",
			retry48: ledger.retry === 1,
			...(ledger.paused !== null && { pausedAt: counter(ledger.paused) }),
		};
	}
	check():
		| "DUE"
		| "EXPIRED"
		| "BUDGET_LIMIT"
		| "CONFLICT"
		| "HALTED"
		| "FAILED" {
		if (!this.reserved) return "CONFLICT";
		const ledger = this.ledger();
		if (
			!ledger ||
			ledger.attempt !== this.attempt ||
			ledger.version !== this.version ||
			ledger.expires !== this.expiresAt
		)
			return "CONFLICT";
		const [control] = this.sql(
			"SELECT cursor,state,stopped FROM abc_control WHERE id=1",
		);
		if (control?.state === "failed" || ledger.phase === "failed")
			return "FAILED";
		if (control?.stopped || ledger.phase === "halted") return "HALTED";
		if (control?.cursor !== this.cursor || this.cursor >= limits.count)
			return "CONFLICT";
		return this.limits(this.now());
	}
	beforeCommit() {
		const code = this.check();
		if (code !== "DUE") throw Error(code);
	}
	interrupt48() {
		if (this.cursor !== interruptCursor) return false;
		this.beforeCommit();
		return (
			this.sql(
				"UPDATE endurance_guard SET retry=1 WHERE id=1 AND attempt=? AND retry=0 RETURNING id",
				this.attempt,
			).length === 1
		);
	}
	finish(phase: State) {
		if (!this.reserved) throw Error("NOT_RESERVED");
		this.storage.transactionSync(() => {
			const [control] = this.sql("SELECT cursor FROM abc_control WHERE id=1");
			// Une seule ligne sans index secondaire : l’écriture de clôture est elle-même comprise.
			const total = this.baseWrites + this.rowsWritten + 1;
			const updated = this.sql(
				`UPDATE endurance_guard SET written=?,phase=?,
				paused=CASE WHEN ?=? AND paused IS NULL THEN ? ELSE paused END
				WHERE id=1 AND attempt=? AND version=? AND expires=? RETURNING id`,
				total,
				phase,
				counter(control?.cursor),
				limits.pauseAfter,
				this.now(),
				this.attempt,
				this.version,
				this.expiresAt,
			);
			if (updated.length !== 1 || this.rowsWritten + this.baseWrites !== total)
				throw Error("CONFLICT");
		});
		this.reserved = false;
		return this.metrics();
	}
}
