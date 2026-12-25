import {
	createStopReconciliationActor,
	type StopReconciliationEvent as Event,
	STOP_RECONCILED_HASH,
	STOP_RESTORE_SNAPSHOTS,
	STOP_RESUMED_HASH,
	type StopInterlockExit,
} from "@dodash/models";

const branches = ["control", "crossing"] as const;
type Id = (typeof branches)[number];
type Settlement = Extract<Event, { type: "RECONCILE" }>;
type Row = {
	id: Id;
	seq: number;
	event: string;
	state: string;
	snapshot: string;
};
const schema = [
	`CREATE TABLE IF NOT EXISTS reconcile_journal(id TEXT NOT NULL CHECK(id IN ('control','crossing')),seq INTEGER NOT NULL CHECK(seq IN (1,2)),event TEXT NOT NULL,state TEXT NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(id,seq)) STRICT`,
	`CREATE TABLE IF NOT EXISTS reconcile_exit(id TEXT PRIMARY KEY CHECK(id='crossing'),seq INTEGER NOT NULL CHECK(seq=1),positionId TEXT NOT NULL UNIQUE,exit TEXT NOT NULL) STRICT`,
];
function check(ok: unknown): asserts ok {
	if (!ok) throw Error("INVALID_ACCOUNTING");
}
function envelope(
	value: unknown,
	keys: string[],
): asserts value is Record<string, unknown> {
	check(
		value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.keys(value).length === keys.length &&
			keys.every((k) => Object.hasOwn(value, k)),
	);
}
function boot(value: unknown): asserts value is string {
	check(
		typeof value === "string" &&
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
				value,
			),
	);
}
function snapshot(value: unknown): string {
	check(typeof value === "string" && value.length <= 1048576);
	return value;
}
async function authenticate(raw: string, expected: string) {
	const bytes = new TextEncoder().encode(raw);
	check(bytes.length <= 1048576);
	const hash = await crypto.subtle.digest("SHA-256", bytes);
	check(
		Array.from(new Uint8Array(hash), (n) =>
			n.toString(16).padStart(2, "0"),
		).join("") === expected,
	);
}
function ledger(proof: Settlement, exit: StopInterlockExit) {
	const recorded = proof.exit;
	check(recorded && proof.broker);
	envelope(exit, Object.keys(recorded));
	for (const key of Object.keys(recorded) as (keyof StopInterlockExit)[])
		check(exit[key] === recorded[key]);
	return {
		positionId: JSON.stringify([exit.productId, exit.side, exit.enteredAt]),
		exit: JSON.stringify({ exit: recorded, broker: proof.broker }),
	};
}

// Always replay RECONCILE before RESUME, including after object eviction.
// A rejected event cannot turn into a durable accounting decision.
function project(id: Id, event: unknown, raw: string, next?: string) {
	check(
		event &&
			typeof event === "object" &&
			"type" in event &&
			event.type === "RECONCILE" &&
			"id" in event &&
			event.id === id,
	);
	const actor = createStopReconciliationActor().start();
	try {
		actor.send(event as Settlement);
		const settled = actor.getSnapshot().context.control;
		const proof = settled.proof;
		check(settled.status === "settled" && proof);
		const first = {
			id,
			seq: 1,
			event: JSON.stringify(proof),
			state: JSON.stringify(settled),
			snapshot: raw,
		};
		if (next === undefined) return { proof, first };
		// The complete revision-14 bytes have already matched the pinned witness.
		const { book } = JSON.parse(next);
		const resume: Event = {
			type: "RESUME",
			id,
			parent: proof.settledHash,
			revision: book.revision,
			closeAt: book.closeAt,
			products: Object.keys(book.pockets),
			snapshotHash: STOP_RESUMED_HASH[id],
		};
		actor.send(resume);
		const ended = actor.getSnapshot().context.control;
		check(ended.status === "ended");
		return {
			proof,
			first,
			second: {
				id,
				seq: 2,
				event: JSON.stringify(resume),
				state: JSON.stringify(ended),
				snapshot: next,
			},
		};
	} finally {
		actor.stop();
	}
}

export class CloudAccounting {
	private readonly storage: DurableObjectStorage;
	constructor(storage: DurableObjectStorage) {
		this.storage = storage;
		for (const statement of schema) storage.sql.exec(statement);
	}
	private insert(row: Row) {
		check(
			this.storage.sql.exec(
				"INSERT INTO reconcile_journal VALUES(?,?,?,?,?)",
				row.id,
				row.seq,
				row.event,
				row.state,
				row.snapshot,
			).rowsWritten > 0,
		);
	}
	async save13(response: unknown, bootId: string, exit: StopInterlockExit) {
		envelope(response, ["bootId", ...branches]);
		boot(bootId);
		check(response.bootId === bootId);
		const rows = await Promise.all(
			branches.map(async (id) => {
				const record = response[id];
				envelope(record, ["event", "snapshot"]);
				const raw = snapshot(record.snapshot);
				const { proof, first } = project(id, record.event, raw);
				await authenticate(raw, proof.settledHash);
				return { first, entry: id === "crossing" ? ledger(proof, exit) : null };
			}),
		);
		this.storage.transactionSync(() => {
			check(
				this.storage.sql
					.exec(
						"SELECT 1 FROM reconcile_journal UNION ALL SELECT 1 FROM reconcile_exit LIMIT 1",
					)
					.toArray().length === 0,
			);
			for (const { first, entry } of rows) {
				this.insert(first);
				if (entry)
					check(
						this.storage.sql.exec(
							"INSERT INTO reconcile_exit VALUES('crossing',1,?,?)",
							entry.positionId,
							entry.exit,
						).rowsWritten > 0,
					);
			}
		});
	}
	private prefix(exit: StopInterlockExit) {
		const { sql } = this.storage;
		const rows = sql
			.exec<Row>(
				"SELECT id,seq,event,state,snapshot FROM reconcile_journal ORDER BY id,seq LIMIT 3",
			)
			.toArray();
		const [control, crossing] = rows;
		check(
			rows.length === 2 &&
				control?.id === "control" &&
				crossing?.id === "crossing",
		);
		for (const row of rows) {
			const { first, proof } = project(
				row.id,
				JSON.parse(row.event),
				row.snapshot,
			);
			check(
				row.seq === 1 && row.event === first.event && row.state === first.state,
			);
			if (row.id === "crossing") {
				const expected = ledger(proof, exit);
				const entries = sql
					.exec<{ id: string; seq: number; positionId: string; exit: string }>(
						"SELECT id,seq,positionId,exit FROM reconcile_exit LIMIT 2",
					)
					.toArray();
				const [entry] = entries;
				check(
					entries.length === 1 &&
						entry?.id === "crossing" &&
						entry.seq === 1 &&
						entry.positionId === expected.positionId &&
						entry.exit === expected.exit,
				);
			}
		}
		return { control, crossing };
	}
	private async verified<T>(
		exit: StopInterlockExit,
		apply: (rows: Record<Id, Row>) => T,
	) {
		const [control, crossing] = this.storage.sql
			.exec<{ snapshot: string }>(
				"SELECT snapshot FROM reconcile_journal WHERE seq=1 ORDER BY id",
			)
			.toArray();
		check(control && crossing);
		await Promise.all([
			authenticate(control.snapshot, STOP_RESTORE_SNAPSHOTS[13].snapshotHash),
			authenticate(crossing.snapshot, STOP_RECONCILED_HASH),
		]);
		// WebCrypto yields. Bind the authenticated bytes to the journal and ledger
		// read in the very transaction that consumes them.
		return this.storage.transactionSync(() => {
			const rows = this.prefix(exit);
			check(
				rows.control.snapshot === control.snapshot &&
					rows.crossing.snapshot === crossing.snapshot,
			);
			return apply(rows);
		});
	}
	async read13(exit: StopInterlockExit) {
		return this.verified(exit, (rows) => ({
			control: rows.control.snapshot,
			crossing: rows.crossing.snapshot,
		}));
	}
	async save14(response: unknown, exit: StopInterlockExit): Promise<string> {
		envelope(response, ["bootId", "node", "platform", "arch", ...branches]);
		const { bootId } = response;
		boot(bootId);
		check(
			response.node === "v22.23.3" &&
				response.platform === "linux" &&
				response.arch === "x64",
		);
		const next = {
			control: snapshot(response.control),
			crossing: snapshot(response.crossing),
		};
		await Promise.all(
			branches.map((id) => authenticate(next[id], STOP_RESUMED_HASH[id])),
		);
		await this.verified(exit, (current) => {
			for (const id of branches) {
				const row = current[id];
				const { second } = project(
					id,
					JSON.parse(row.event),
					row.snapshot,
					next[id],
				);
				check(second);
				this.insert(second);
			}
		});
		return bootId;
	}
}
