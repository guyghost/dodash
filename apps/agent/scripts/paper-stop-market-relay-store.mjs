import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { initialStopMarketRelay, resolveStopMarketRelay } from "@dodash/models";

const schema = [
	`CREATE TABLE market_relay_exit(session TEXT,productId TEXT,enteredAt INTEGER,seq INTEGER NOT NULL REFERENCES market_relay_log(seq),fill TEXT NOT NULL,PRIMARY KEY(session,productId,enteredAt)) STRICT`,
	`CREATE TABLE market_relay_head(singleton INTEGER PRIMARY KEY CHECK(singleton=1),seq INTEGER NOT NULL CHECK(seq>=0),digest TEXT NOT NULL,state TEXT NOT NULL) STRICT`,
	`CREATE TABLE market_relay_log(seq INTEGER PRIMARY KEY CHECK(seq>0),eventKey TEXT NOT NULL UNIQUE,event TEXT NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL) STRICT`,
];
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const terminal = (state) =>
	["ended", "failed", "halted"].includes(state.status);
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
	check(info.isFile() && info.nlink === 1n && (info.mode & 0o077n) === 0n);
	return info;
}
function connect(path, create, readOnly) {
	for (const suffix of ["-journal", "-wal", "-shm"])
		check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
	if (create) closeSync(openSync(path, "wx", 0o600));
	const original = identity(path);
	if (!create) {
		// Reject foreign WAL files before SQLite can create any auxiliary files.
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
	return { db: new DatabaseSync(path, { readOnly }), original };
}
function initial() {
	const state = initialStopMarketRelay();
	return { seq: 0, state, digest: hash(["P2.1v-v1", state]) };
}
// Neither a revised generation nor a different reply may reuse a consumed
// observation slot. A calculation starts at its one designated UTC deadline.
function eventKey(e) {
	switch (e?.type) {
		case "RESERVE":
		case "BOOK":
		case "MISS":
			return JSON.stringify([
				e.type === "RESERVE" ? "request" : "response",
				e.productId,
				e.slotAt,
			]);
		case "BEGIN":
			return JSON.stringify([e.type, e.now]);
		case "RESULT":
		case "PUBLISH":
			return JSON.stringify([e.type, e.token.revision]);
		case "START":
		case "VERIFIED":
		case "STOP":
		case "RECOVER":
		case "FAIL":
			return e.type;
		default:
			throw Error("INVALID_JOURNAL");
	}
}
const slotFields = [
	"productId",
	"enteredAt",
	"slotAt",
	"generation",
	"revision",
	"parentHash",
];
const fields = {
	START: [
		"sessionId",
		"step",
		"hash",
		"sourceHash",
		"traceHash",
		"checkpointHash",
	],
	RESERVE: slotFields,
	MISS: slotFields,
	BOOK: [...slotFields, "raw", "sentAt", "receivedAt", "fill"],
	BEGIN: ["connectorHash"],
	RESULT: ["token", "step", "hash"],
	PUBLISH: ["token", "book", "hash"],
	VERIFIED: ["hash"],
	FAIL: ["code"],
	STOP: [],
	RECOVER: [],
};
function advance(head, event, payload) {
	check(!terminal(head.state) && Number.isSafeInteger(event.now));
	const required = fields[event.type];
	check(
		Object.keys(event).length === required.length + 2 &&
			required.every((k) => Object.hasOwn(event, k)),
	);
	if (event.type === "RECOVER")
		check(
			event.now === head.state.lastAt &&
				(head.state.inFlight || head.state.status === "computing"),
		);
	if (event.type === "BEGIN") {
		check(
			Array.isArray(payload) &&
				payload.length === 4 &&
				payload.every((pair) => Array.isArray(pair) && pair.length === 2),
		);
		check(hash(payload) === event.connectorHash);
	} else check(payload === null);
	if (event.type === "START" || event.type === "RESULT") {
		check(
			event.step?.book &&
				["operations", "decisions", "omissions"].every((k) =>
					Array.isArray(event.step[k]),
				) &&
				hash(event.step) === event.hash,
		);
	}
	if (event.type === "PUBLISH")
		check(event.book && hash(event.book) === event.hash);
	if (event.type === "BOOK")
		check(event.fill === null || typeof event.fill === "object");
	if (event.type === "FAIL")
		check(
			[
				"INVALID_SOURCE",
				"INVALID_BOOK",
				"INVALID_TIME",
				"INVALID_SEQUENCE",
				"INVALID_SETTLEMENT",
				"INVALID_STEP",
				"INVALID_JOURNAL",
				"EXPIRED",
				"MISMATCH",
			].includes(event.code),
		);
	const state = resolveStopMarketRelay(head.state, event);
	check(state !== head.state && state.lastAt === event.now);
	check(
		state.status !== "failed" ||
			(event.type === "FAIL" && state.code === event.code),
	);
	const seq = head.seq + 1;
	return {
		seq,
		state,
		digest: hash([head.digest, seq, event, payload, state]),
	};
}
function ledger(before, next, event) {
	const { state, seq } = next;
	if (event.type !== "BOOK" || event.fill === null) return null;
	check(!before.state.fill && state.exit && same(event.fill, state.fill));
	const { productId, enteredAt } = state.exit;
	check(productId === event.productId && enteredAt === event.enteredAt);
	return [
		state.sessionId,
		productId,
		enteredAt,
		seq,
		JSON.stringify(state.fill),
	];
}
function verify(db, size, events, payloads) {
	const tables = db
		.prepare(
			"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
		)
		.all();
	check(
		same(
			tables.map((t) => t.sql),
			schema,
		),
	);
	const { page_count } = db.prepare("PRAGMA page_count").get();
	const { page_size } = db.prepare("PRAGMA page_size").get();
	check(BigInt(page_size) * BigInt(page_count) === size);
	check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
	let head = initial();
	const exits = [];
	const rows = db.prepare(
		`SELECT *, instr(eventKey,char(0)) OR instr(event,char(0)) OR instr(payload,char(0)) OR instr(digest,char(0)) AS truncated FROM market_relay_log ORDER BY seq`,
	);
	for (const row of rows.iterate()) {
		check(!row.truncated && row.seq === head.seq + 1);
		const event = JSON.parse(row.event),
			payload = JSON.parse(row.payload);
		check(
			JSON.stringify(event) === row.event &&
				JSON.stringify(payload) === row.payload &&
				eventKey(event) === row.eventKey,
		);
		const next = advance(head, event, payload);
		check(row.digest === next.digest);
		const exit = ledger(head, next, event);
		if (exit) exits.push(exit);
		events.push(event);
		payloads.push(payload);
		head = next;
	}
	check(
		db
			.prepare(
				"SELECT 1 FROM market_relay_head WHERE singleton=1 AND seq=? AND digest=? AND state=?",
			)
			.get(head.seq, head.digest, JSON.stringify(head.state)),
	);
	check(
		db.prepare("SELECT count(*) n FROM market_relay_exit").get().n ===
			exits.length,
	);
	const match = db.prepare(
		"SELECT 1 FROM market_relay_exit WHERE session=? AND productId=? AND enteredAt=? AND seq=? AND fill=?",
	);
	for (const exit of exits) check(match.get(...exit));
	return head;
}
function one(result) {
	check(result.changes === 1);
}
export function openMarketRelay(
	file,
	{ readOnly = false, resume = false } = {},
) {
	let db;
	try {
		check(
			typeof file === "string" &&
				file.length &&
				typeof readOnly === "boolean" &&
				typeof resume === "boolean" &&
				!(resume && readOnly),
		);
		const path = resolve(file),
			create = !resume && !readOnly;
		const connection = connect(path, create, readOnly);
		db = connection.db;
		if (!readOnly) db.exec("PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON");
		const events = [],
			payloads = [];
		const version = () => db.prepare("PRAGMA data_version").get().data_version;
		let observed;
		let head = transaction(db, create, () => {
			observed = version();
			if (!create) return verify(db, identity(path).size, events, payloads);
			db.exec(schema.join(";"));
			const genesis = initial();
			one(
				db
					.prepare("INSERT INTO market_relay_head VALUES(1,0,?,?)")
					.run(genesis.digest, JSON.stringify(genesis.state)),
			);
			return genesis;
		});
		let closed = false;
		function snapshot(value) {
			check(!closed);
			return structuredClone(value);
		}
		function append(event, payload = null) {
			check(!closed && !readOnly);
			try {
				const raw = JSON.stringify(event),
					data = JSON.stringify(payload);
				check(same(event, JSON.parse(raw)) && same(payload, JSON.parse(data)));
				event = JSON.parse(raw);
				payload = JSON.parse(data);
				const key = eventKey(event);
				const next = transaction(db, true, () => {
					// A different connection's commit invalidates this entire verified prefix.
					const info = identity(path);
					check(
						info.dev === connection.original.dev &&
							info.ino === connection.original.ino &&
							version() === observed,
					);
					const prior = db
						.prepare(
							"SELECT event,payload FROM market_relay_log WHERE eventKey=?",
						)
						.get(key);
					if (prior) {
						check(prior.event === raw && prior.payload === data);
						return null;
					}
					const updated = advance(head, event, payload);
					const exit = ledger(head, updated, event);
					one(
						db
							.prepare("INSERT INTO market_relay_log VALUES(?,?,?,?,?)")
							.run(updated.seq, key, raw, data, updated.digest),
					);
					if (exit)
						one(
							db
								.prepare("INSERT INTO market_relay_exit VALUES(?,?,?,?,?)")
								.run(...exit),
						);
					one(
						db
							.prepare(
								"UPDATE market_relay_head SET seq=?,digest=?,state=? WHERE singleton=1 AND seq=? AND digest=?",
							)
							.run(
								updated.seq,
								updated.digest,
								JSON.stringify(updated.state),
								head.seq,
								head.digest,
							),
					);
					return updated;
				});
				if (next) {
					head = next;
					events.push(event);
					payloads.push(payload);
				}
				return snapshot(head.state);
			} catch {
				throw Error("INVALID_JOURNAL");
			}
		}
		if (
			resume &&
			!terminal(head.state) &&
			(head.state.inFlight || head.state.status === "computing")
		)
			append({ type: "RECOVER", now: head.state.lastAt });
		return {
			append,
			read: () => snapshot(head.state),
			events: () => snapshot(events),
			payloads: () => snapshot(payloads),
			close() {
				if (!closed) db.close();
				closed = true;
			},
		};
	} catch {
		db?.close();
		throw Error("INVALID_JOURNAL");
	}
}
