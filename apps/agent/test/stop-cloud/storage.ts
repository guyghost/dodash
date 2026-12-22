import { createHash } from "node:crypto";
import {
	createPaperStopCloud,
	type PaperStopCloudEvent,
	type PaperStopCloudState,
} from "@dodash/models";

type Snapshot = { seq: number; state: PaperStopCloudState };
function check(ok: unknown, code = "INVALID_JOURNAL"): asserts ok {
	if (!ok) throw Error(code);
}
function encode(value: unknown) {
	const text = JSON.stringify(value, (_key, v) => {
		check(
			v !== undefined && (typeof v !== "number" || Number.isFinite(v)),
			"INVALID_PAYLOAD",
		);
		return v;
	});
	check(typeof text === "string", "INVALID_PAYLOAD");
	return text;
}
const digest = (...parts: unknown[]) =>
	createHash("sha256").update(encode(parts)).digest("hex");
const terminal = (s: PaperStopCloudState) =>
	["ended", "halted", "failed"].includes(s.status);

// One live actor per DO incarnation. Rebuild only from a contiguous, verified log.
export class StopCloudJournal {
	private readonly sessionId: string;
	private readonly actor: ReturnType<typeof createPaperStopCloud>;
	private seq = 0;
	private head: string;
	private uncertain = false;
	private unusable = false;
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly productId: string,
	) {
		this.sessionId = `LOCAL-STOP-${productId}`;
		this.actor = createPaperStopCloud(this.sessionId, productId).start();
		this.head = digest("P2.1a", this.sessionId, productId, this.state);
		storage.transactionSync(() => {
			const names = this.sql(
				`SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' ORDER BY name`,
			);
			if (!names.length) {
				this.sql(
					`CREATE TABLE stop_control (id INTEGER PRIMARY KEY CHECK(id=1), session TEXT NOT NULL, seq INTEGER NOT NULL, state TEXT NOT NULL, head TEXT NOT NULL) STRICT`,
				);
				this.sql(
					`CREATE TABLE stop_events (seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT NOT NULL, reservation TEXT UNIQUE, head TEXT NOT NULL) STRICT`,
				);
				this.sql(
					"INSERT INTO stop_control VALUES(1,?,0,?,?)",
					this.sessionId,
					encode(this.state),
					this.head,
				);
			} else {
				check(
					names.length === 2 &&
						names[0]?.name === "stop_control" &&
						names[1]?.name === "stop_events",
				);
				for (const row of storage.sql.exec(
					"SELECT * FROM stop_events ORDER BY seq",
				)) {
					check(row.seq === this.seq + 1 && typeof row.event === "string");
					const reservation = this.apply(row.event);
					check(row.reservation === reservation && row.head === this.head);
				}
				this.verify();
			}
		});
		// Only reservations found at cold start are uncertain. A hot snapshot is inert.
		this.uncertain = this.state.pending !== null;
	}
	private sql(query: string, ...values: (string | number | null)[]) {
		return this.storage.sql.exec(query, ...values).toArray();
	}
	private get state() {
		return this.actor.getSnapshot().context.cloud;
	}
	private verify() {
		const [tip] = this.sql("SELECT * FROM stop_control WHERE id=1");
		check(
			!this.unusable &&
				tip?.session === this.sessionId &&
				tip.seq === this.seq &&
				tip.head === this.head &&
				tip.state === encode(this.state),
		);
	}
	private apply(text: string) {
		const event: PaperStopCloudEvent = JSON.parse(text);
		check(
			event &&
				typeof event.type === "string" &&
				event.type !== "RESET" &&
				encode(event) === text,
			"INVALID_EVENT",
		);
		check(!terminal(this.state), "TERMINAL");
		this.actor.send(event);
		check(this.actor.getSnapshot().status !== "error");
		this.seq++;
		this.head = digest(this.head, this.seq, text, this.state);
		return event.type === "RESERVE" && this.state.code === "RESERVED"
			? (this.state.pending?.key ?? null)
			: null;
	}
	snapshot(): Snapshot {
		this.verify();
		return { seq: this.seq, state: this.state };
	}
	recover(now: number): Snapshot {
		if (terminal(this.state) || this.state.status === "idle")
			return this.snapshot();
		return this.append(this.seq + 1, {
			type: "RECOVER",
			sessionId: this.sessionId,
			productId: this.productId,
			now,
		});
	}
	append(seq: number, event: PaperStopCloudEvent): Snapshot {
		check(seq === this.seq + 1, "CONFLICT");
		check(
			!this.uncertain || event?.type === "RECOVER" || event?.type === "STOP",
			"RECOVERY_REQUIRED",
		);
		const text = encode(event);
		const prior = this.head;
		try {
			this.storage.transactionSync(() => {
				this.verify();
				const key = this.apply(text);
				this.sql(
					"INSERT INTO stop_events VALUES(?,?,?,?)",
					seq,
					text,
					key,
					this.head,
				);
				const changed = this.sql(
					`UPDATE stop_control SET seq=?,state=?,head=? WHERE id=1 AND seq=? AND head=? RETURNING seq`,
					seq,
					encode(this.state),
					this.head,
					seq - 1,
					prior,
				);
				check(changed[0]?.seq === seq, "CONFLICT");
			});
		} catch (error) {
			// A storage failure after actor.send must not leak a phantom authorization.
			if (this.seq === seq || this.actor.getSnapshot().status === "error")
				this.unusable = true;
			throw error;
		}
		this.uncertain = false;
		return { seq, state: this.state };
	}
}
