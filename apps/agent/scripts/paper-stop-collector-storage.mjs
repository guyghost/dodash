import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { createPaperStopCollector } from "@dodash/models";

const schema = [
	`CREATE TABLE collector_control (id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL CHECK(seq>=0), head TEXT NOT NULL, state TEXT NOT NULL) STRICT`,
	`CREATE TABLE collector_log (seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT NOT NULL, head TEXT NOT NULL) STRICT`,
];
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
function transaction(db, write, fn) {
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
// Persist projections, not HTTP bodies. The actor decides whether the clock,
// revision, product, prices and sequence are admissible, including durable vetoes.
function validPosition(p) {
	return (
		p === null ||
		(typeof p === "object" &&
			Object.keys(p).length === 4 &&
			typeof p.side === "string" &&
			[p.quantity, p.enteredAt, p.stop].every(Number.isFinite))
	);
}
function validEvent(e) {
	if (!Number.isFinite(e?.now)) return false;
	const n = Object.keys(e).length;
	const product =
		typeof e.productId === "string" && Number.isFinite(e.revision);
	switch (e.type) {
		case "START":
			return n === 2 || (n === 3 && e.public === true);
		case "END":
		case "STOP":
		case "RATE_LIMIT":
		case "RECOVER":
			return n === 2;
		case "RESERVE_CANDLE":
		case "RESULT_CANDLE":
			return n === 4 && product;
		case "PUBLISH":
			return (
				n === 5 &&
				Number.isFinite(e.revision) &&
				typeof e.fingerprint === "string" &&
				e.positions !== null &&
				typeof e.positions === "object" &&
				!Array.isArray(e.positions) &&
				Object.values(e.positions).every(validPosition)
			);
		case "MISS":
		case "RESERVE_L2":
		case "UNAVAILABLE":
			return n === 5 && product && Number.isFinite(e.slotAt);
		case "BOOK":
			return (
				n === 8 &&
				product &&
				[e.slotAt, e.bookAt, e.bid, e.ask].every(Number.isFinite)
			);
		default:
			return false;
	}
}
function verify(db, path, apply) {
	const tables = db
		.prepare("SELECT sql FROM sqlite_schema ORDER BY name")
		.all();
	check(
		tables.length === schema.length &&
			tables.every((row, i) => row.sql === schema[i]),
	);
	const { page_count } = db.prepare("PRAGMA page_count").get();
	const { page_size } = db.prepare("PRAGMA page_size").get();
	check(lstatSync(path).size === page_count * page_size);
	check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
	const tip = db.prepare("SELECT * FROM collector_control WHERE id=1").get();
	check(tip);
	let seq = 0;
	for (const row of db
		.prepare("SELECT * FROM collector_log ORDER BY seq")
		.iterate()) {
		check(row.seq === ++seq && seq <= tip.seq);
		const event = JSON.parse(row.event);
		check(row.event === JSON.stringify(event) && row.head === apply(event));
	}
	check(seq === tip.seq);
	return tip;
}
function journal(file, mode) {
	check(typeof file === "string" && file.length > 0);
	const path = resolve(file);
	const create = mode === "create";
	if (create) {
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(
				!lstatSync(path + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(path, "wx", 0o600));
	}
	const original = lstatSync(path, { bigint: true });
	check(original.isFile());
	const db = new DatabaseSync(path, { readOnly: mode === "read" });
	let actor,
		closed = false;
	function close() {
		if (!closed) {
			closed = true;
			actor?.stop();
			db.close();
		}
	}
	try {
		actor = createPaperStopCollector().start();
		const control = () => actor.getSnapshot().context.control;
		const events = [];
		let head = hash(["P2.1i-v1", control()]),
			state = JSON.stringify(control());
		function apply(event) {
			check(
				!["ended", "failed", "halted"].includes(control().status),
				"TERMINAL",
			);
			check(validEvent(event), "INVALID_EVENT");
			actor.send(event);
			check(actor.getSnapshot().status !== "error", "INVALID_EVENT");
			events.push(event);
			state = JSON.stringify(control());
			head = hash([head, events.length, event, control()]);
			return head;
		}
		db.exec("PRAGMA trusted_schema=OFF");
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, create, () => {
			if (create) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO collector_control VALUES(1,0,?,?)").run(
					head,
					state,
				);
			} else {
				const tip = verify(db, path, apply);
				check(tip.head === head && tip.state === state);
			}
			return version.get().data_version;
		});
		let stat = lstatSync(path, { bigint: true });
		function current() {
			check(!closed, "CLOSED");
			const now = lstatSync(path, { bigint: true });
			check(
				now.ino === original.ino &&
					now.dev === original.dev &&
					now.size === stat.size &&
					now.mtimeNs === stat.mtimeNs &&
					version.get().data_version === stamp,
				"CONFLICT",
			);
		}
		function snapshot() {
			current();
			return {
				state: JSON.parse(state),
				seq: events.length,
				head,
				events: structuredClone(events),
			};
		}
		if (mode === "read") return { snapshot, close };
		const insert = db.prepare("INSERT INTO collector_log VALUES(?,?,?)");
		const cas = db.prepare(
			"UPDATE collector_control SET seq=seq+1,head=?,state=? WHERE id=1 AND seq=? AND head=? AND state=?",
		);
		function append(input) {
			check(!closed, "CLOSED");
			const text = JSON.stringify(input);
			check(text !== undefined, "INVALID_EVENT");
			const event = JSON.parse(text);
			check(same(event, input), "INVALID_EVENT");
			const seq = events.length;
			try {
				transaction(db, true, () => {
					current();
					const before = [seq, head, state];
					apply(event);
					check(cas.run(head, state, ...before).changes === 1, "CONFLICT");
					insert.run(seq + 1, text, head);
				});
				stat = lstatSync(path, { bigint: true });
			} catch (error) {
				// Never return a reservation from an actor ahead of the committed prefix.
				if (events.length !== seq || actor.getSnapshot().status === "error")
					close();
				throw error;
			}
			return JSON.parse(state);
		}
		// Only a clean synthetic session may resume. A public attempt is single-use
		// even when the last confirmed event left no outstanding request.
		if (
			mode === "resume" &&
			control().status === "running" &&
			(control().public || control().inFlight.length)
		)
			append({ type: "RECOVER", now: events.at(-1).now });
		return { append, snapshot, close };
	} catch (error) {
		close();
		throw error;
	}
}
export function createCollectorJournal(file) {
	return journal(file, "create");
}
export function openCollectorJournal(file, readOnly = false) {
	check(typeof readOnly === "boolean", "INVALID_MODE");
	return journal(file, readOnly ? "read" : "resume");
}
