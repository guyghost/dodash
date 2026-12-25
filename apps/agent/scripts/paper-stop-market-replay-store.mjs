import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialStopMarketReplay,
	resolveStopMarketReplay,
} from "@dodash/models";

const schema = [
	`CREATE TABLE market_replay_head(singleton INTEGER PRIMARY KEY CHECK(singleton=1),seq INTEGER NOT NULL CHECK(seq>=0),digest TEXT NOT NULL,state TEXT NOT NULL) STRICT`,
	`CREATE TABLE market_replay_log(seq INTEGER PRIMARY KEY CHECK(seq>0),event TEXT NOT NULL,digest TEXT NOT NULL) STRICT`,
];
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function check(ok) {
	if (!ok) throw Error("INVALID_JOURNAL");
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
function identity(path) {
	const info = lstatSync(path, { bigint: true });
	check(info.isFile() && info.nlink === 1n);
	return info;
}
function connect(path, readOnly) {
	for (const suffix of ["-journal", "-wal", "-shm"])
		check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
	if (!readOnly) closeSync(openSync(path, "wx", 0o600));
	const original = identity(path);
	if (readOnly) {
		// A WAL-mode file can create auxiliary files even in read-only mode.
		const fd = openSync(path, "r");
		try {
			const mode = Buffer.alloc(2);
			check(
				readSync(fd, mode, 0, 2, 18) === 2 && mode[0] === 1 && mode[1] === 1,
			);
		} finally {
			closeSync(fd);
		}
	}
	const db = new DatabaseSync(path, { readOnly });
	return { db, original };
}
function initial() {
	const state = initialStopMarketReplay();
	return { seq: 0, state, digest: hash(["P2.1s-v1", state]) };
}
// Only the declared event envelope is journalled. In particular a candle
// result contains no response body; only a successful L2 frame carries raw.
function validEvent(e) {
	if (!Number.isSafeInteger(e?.now)) return false;
	const keys = (...names) =>
		Object.keys(e).length === names.length + 2 &&
		names.every((k) => Object.hasOwn(e, k));
	switch (e.type) {
		case "START":
			return keys() || (keys("public") && e.public === true);
		case "RESERVE":
			return keys("kind", "productId", "slotAt");
		case "RESULT": {
			const fields = ["kind", "productId", "slotAt", "ok"];
			if (typeof e.ok !== "boolean") return false;
			return e.kind === "L2" && e.ok
				? keys(...fields, "raw", "sentAt", "receivedAt")
				: keys(...fields);
		}
		case "MISS":
			return keys("productId", "slotAt");
		case "GRID_VERIFIED":
			return keys("hash");
		case "PUBLISHED":
			return (
				keys("positions", "hash", "checkpointHash", "traceHash") &&
				Object.values(e.positions).every(
					(p) =>
						p === null ||
						(Object.keys(p).length === 4 &&
							["side", "quantity", "stop", "enteredAt"].every((k) =>
								Object.hasOwn(p, k),
							)),
				)
			);
		case "REPLAY_VERIFIED":
			return keys("resumedHash", "fullHash");
		case "OBSERVATION_ENDED":
		case "STOP":
		case "RATE_LIMIT":
		case "RECOVER":
			return keys();
		case "FAIL":
			return (
				keys("code") &&
				[
					"INVALID_SOURCE",
					"INVALID_STEP",
					"INVALID_JOURNAL",
					"EXPIRED",
					"MISMATCH",
				].includes(e.code)
			);
		default:
			return false;
	}
}
function advance(head, event) {
	check(!terminal(head.state) && validEvent(event));
	const state = resolveStopMarketReplay(head.state, event);
	check(state !== head.state && state.lastAt === event.now);
	// GRID_VERIFIED is also refused as INVALID_SOURCE when out of order.
	// Never persist that as a second grid or authorize a later calculation.
	if (event.type === "GRID_VERIFIED") check(state.code === "GRID_VERIFIED");
	if (event.type === "FAIL") check(state.code === event.code);
	else check(state.code !== "INVALID_JOURNAL");
	const seq = head.seq + 1;
	return { state, seq, digest: hash([head.digest, seq, event, state]) };
}
function verify(db, size, events) {
	check(
		same(
			db
				.prepare("SELECT sql FROM sqlite_schema ORDER BY name")
				.all()
				.map((row) => row.sql),
			schema,
		),
	);
	const { page_count } = db.prepare("PRAGMA page_count").get();
	const { page_size } = db.prepare("PRAGMA page_size").get();
	check(BigInt(page_size) * BigInt(page_count) === size);
	check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
	let head = initial();
	for (const row of db
		.prepare(
			`SELECT *, instr(event,char(0)) OR instr(digest,char(0)) AS truncated FROM market_replay_log ORDER BY seq`,
		)
		.iterate()) {
		check(!row.truncated && row.seq === head.seq + 1);
		const event = JSON.parse(row.event);
		check(row.event === JSON.stringify(event));
		head = advance(head, event);
		check(row.digest === head.digest);
		events.push(event);
	}
	check(
		db
			.prepare(
				"SELECT 1 FROM market_replay_head WHERE singleton=1 AND seq=? AND digest=? AND state=?",
			)
			.get(head.seq, head.digest, JSON.stringify(head.state)),
	);
	return head;
}

const terminal = (state) =>
	["ended", "failed", "halted"].includes(state.status);
// An inspection never authorizes another request. Project recovery without
// extending the committed event sequence or mutating the source file.
function inspection(state) {
	if (terminal(state)) return state;
	const recovered = resolveStopMarketReplay(state, {
		type: "RECOVER",
		now: state.lastAt ?? 0,
	});
	check(terminal(recovered));
	return recovered;
}

function journal(path, readOnly) {
	const { db, original } = connect(path, readOnly);
	let closed = false;
	function close() {
		if (!closed) {
			closed = true;
			db.close();
		}
	}
	try {
		db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL");
		const version = db.prepare("PRAGMA data_version");
		const events = [];
		const { stamp, tip } = transaction(db, !readOnly, () => {
			let tip;
			if (readOnly) tip = verify(db, original.size, events);
			else {
				db.exec(schema.join(";"));
				tip = initial();
				db.prepare("INSERT INTO market_replay_head VALUES(1,0,?,?)").run(
					tip.digest,
					JSON.stringify(tip.state),
				);
			}
			return { tip, stamp: version.get().data_version };
		});
		let head = tip;
		let stat = readOnly ? original : identity(path);
		const recovered = readOnly ? inspection(head.state) : null;
		function current() {
			check(!closed);
			const now = identity(path);
			check(
				now.dev === original.dev &&
					now.ino === original.ino &&
					now.size === stat.size &&
					now.mtimeNs === stat.mtimeNs &&
					version.get().data_version === stamp,
			);
		}
		function snapshot(value) {
			try {
				current();
				return structuredClone(value);
			} catch {
				close();
				throw Error("INVALID_JOURNAL");
			}
		}
		const reader = {
			read: () => snapshot(recovered ?? head.state),
			events: () => snapshot(events),
			close,
		};
		if (readOnly) return reader;
		const insert = db.prepare("INSERT INTO market_replay_log VALUES(?,?,?)");
		const update = db.prepare(
			"UPDATE market_replay_head SET seq=?,digest=?,state=? WHERE singleton=1 AND seq=? AND digest=?",
		);
		function append(input) {
			let event, text, next;
			try {
				text = JSON.stringify(input);
				event = JSON.parse(text);
				check(same(input, event));
				next = advance(head, event);
			} catch {
				throw Error("INVALID_JOURNAL");
			}
			try {
				transaction(db, true, () => {
					current();
					check(insert.run(next.seq, text, next.digest).changes === 1);
					check(
						update.run(
							next.seq,
							next.digest,
							JSON.stringify(next.state),
							head.seq,
							head.digest,
						).changes === 1,
					);
				});
				// Publish only after durable commit. Never retry a write with an uncertain outcome.
				stat = identity(path);
				current();
				events.push(event);
				head = next;
				return structuredClone(head.state);
			} catch {
				close();
				throw Error("INVALID_JOURNAL");
			}
		}
		return { ...reader, append };
	} catch (error) {
		close();
		throw error;
	}
}
export function openMarketReplay(file, options = {}) {
	try {
		check(typeof file === "string" && file.length > 0);
		const { readOnly = false } = options;
		check(
			typeof readOnly === "boolean" &&
				Object.keys(options).every((k) => k === "readOnly"),
		);
		return journal(resolve(file), readOnly);
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}
