import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialStopMarketWindow,
	resolveStopMarketWindow,
} from "@dodash/models";

const schema = [
	`CREATE TABLE market_window_exit(productId TEXT,enteredAt INTEGER,seq INTEGER NOT NULL REFERENCES market_window_log(seq),fill TEXT NOT NULL,PRIMARY KEY(productId,enteredAt)) STRICT`,
	`CREATE TABLE market_window_head(singleton INTEGER PRIMARY KEY CHECK(singleton=1),seq INTEGER NOT NULL CHECK(seq>=0),digest TEXT NOT NULL,state TEXT NOT NULL) STRICT`,
	`CREATE TABLE market_window_log(seq INTEGER PRIMARY KEY CHECK(seq>0),event TEXT NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL) STRICT`,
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
function connect(path, readOnly) {
	for (const suffix of ["-journal", "-wal", "-shm"])
		check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
	if (!readOnly) closeSync(openSync(path, "wx", 0o600));
	const original = identity(path);
	if (readOnly) {
		// Inspect the rollback-mode header before opening SQLite: even read-only
		// WAL connections can create sidecars, which are outside this protocol.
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
	const state = initialStopMarketWindow();
	return { seq: 0, state, digest: hash(["P2.1u-v1", state]) };
}
// Only these envelopes are evidence. In particular reserve/response metadata
// must not absorb a transport object, credentials or arbitrary error text.
const expired = Error("EXPIRED");
function validEvent(e) {
	if (!Number.isSafeInteger(e?.now)) return false;
	for (const field of ["hash", "traceHash", "checkpointHash"])
		if (
			Object.hasOwn(e, field) &&
			!(typeof e[field] === "string" && /^[a-f0-9]{64}$/.test(e[field]))
		)
			return false;
	const keys = (...fields) =>
		Object.keys(e).length === 2 + fields.length &&
		fields.every((k) => Object.hasOwn(e, k));
	switch (e.type) {
		case "START":
			return keys() || (keys("public") && e.public === true);
		case "RESERVE":
			return keys("productId", "revision");
		case "RESULT":
			return keys("productId", "revision", "ok") && typeof e.ok === "boolean";
		case "PUBLISHED":
			return keys("book", "hash", "traceHash", "checkpointHash");
		case "RESERVE_L2":
		case "MISS":
			return keys("productId", "slotAt");
		case "BOOK":
			return keys("productId", "slotAt", "sentAt", "receivedAt", "raw");
		case "SETTLED":
			return keys("fills", "hash") && Array.isArray(e.fills);
		case "GRID_VERIFIED":
		case "NEXT_GRID_VERIFIED":
		case "ADVANCED":
		case "VERIFIED":
			return keys("hash");
		case "STOP":
		case "RATE_LIMIT":
		case "RECOVER":
		case "SEAL":
			return keys();
		case "FAIL":
			return (
				keys("code") &&
				[
					"INVALID_SOURCE",
					"INVALID_BOOK",
					"INVALID_STEP",
					"INVALID_SETTLEMENT",
					"INVALID_JOURNAL",
					"EXPIRED",
					"MISMATCH",
				].includes(e.code)
			);
		default:
			return false;
	}
}
// Rehashing a changed balance is not a settlement proof. Project only the
// model-approved sales over the original native book, preserving other fields.
function correctedBook(source, state) {
	const pockets = { ...source.pockets },
		equity = { ...source.equity },
		exposure = { ...source.exposure };
	for (const { productId, equity: value } of state.fills) {
		pockets[productId] = { ...pockets[productId], ...state.pockets[productId] };
		equity[productId] = value;
		exposure[productId] = 0;
	}
	return { ...source, pockets, equity, exposure };
}
function advance(head, event, payload, events) {
	check(!terminal(head.state) && validEvent(event));
	if (event.type === "RESULT" && event.ok) check(Array.isArray(payload));
	else if (event.type === "SETTLED")
		check(
			payload?.revision === 12 &&
				payload.closeAt === head.state.closeAt &&
				hash(payload) === event.hash,
		);
	else if (event.type === "ADVANCED")
		check(
			payload?.book?.revision === 13 &&
				Object.keys(payload).length === 4 &&
				["decisions", "operations", "omissions"].every((k) =>
					Array.isArray(payload[k]),
				) &&
				hash(payload) === event.hash,
		);
	else check(payload === null);
	const state = resolveStopMarketWindow(head.state, event);
	check(state !== head.state && state.lastAt === event.now);
	if (event.type === "FAIL") check(state.code === event.code);
	else if (
		state.code === "EXPIRED" &&
		["GRID_VERIFIED", "NEXT_GRID_VERIFIED", "SETTLED", "ADVANCED"].includes(
			event.type,
		)
	) {
		// The runner records FAIL/EXPIRED; never commit an expired settlement or step.
		throw expired;
	} else check(state.code !== "INVALID_JOURNAL");
	if (event.type === "SETTLED") {
		check(state.settledHash === event.hash && state.status !== "failed");
		const publication = events.find((e) => e.type === "PUBLISHED");
		check(same(payload, correctedBook(publication.book, state)));
	}
	if (["GRID_VERIFIED", "NEXT_GRID_VERIFIED", "ADVANCED"].includes(event.type))
		check(state.code === event.type);
	const seq = head.seq + 1;
	return {
		seq,
		state,
		digest: hash([head.digest, seq, event, payload, state]),
	};
}
function ledger({ state, seq }) {
	check(state.fills.length === state.exits.length);
	return state.fills.map((fill) => {
		const exit = state.exits.find((exit) => exit.productId === fill.productId);
		check(exit?.side === "LONG");
		return [exit.productId, exit.enteredAt, seq, JSON.stringify(fill)];
	});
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
		`SELECT *, instr(event,char(0)) OR instr(payload,char(0)) OR instr(digest,char(0)) AS truncated FROM market_window_log ORDER BY seq`,
	);
	for (const row of rows.iterate()) {
		check(!row.truncated && row.seq === head.seq + 1);
		const event = JSON.parse(row.event),
			payload = JSON.parse(row.payload);
		check(
			JSON.stringify(event) === row.event &&
				JSON.stringify(payload) === row.payload,
		);
		head = advance(head, event, payload, events);
		check(row.digest === head.digest);
		if (event.type === "SETTLED") exits.push(...ledger(head));
		events.push(event);
		payloads.push(payload);
	}
	check(
		db
			.prepare(
				"SELECT 1 FROM market_window_head WHERE singleton=1 AND seq=? AND digest=? AND state=?",
			)
			.get(head.seq, head.digest, JSON.stringify(head.state)),
	);
	check(
		db.prepare("SELECT count(*) n FROM market_window_exit").get().n ===
			exits.length,
	);
	const match = db.prepare(
		"SELECT 1 FROM market_window_exit WHERE productId=? AND enteredAt=? AND seq=? AND fill=?",
	);
	for (const exit of exits) check(match.get(...exit));
	return head;
}

// Recovery is an inspection-only projection. A pending reservation can never
// become a second transport request, nor add a fictitious row to this chain.
function inspection(state) {
	if (terminal(state) || !state.inFlight.length) return state;
	const recovered = resolveStopMarketWindow(state, {
		type: "RECOVER",
		now: state.lastAt,
	});
	check(recovered.status === "halted" && recovered.code === "UNCERTAIN");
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
		const events = [],
			payloads = [];
		const version = db.prepare("PRAGMA data_version");
		const { tip, stamp } = transaction(db, !readOnly, () => {
			let tip;
			if (readOnly) tip = verify(db, original.size, events, payloads);
			else {
				db.exec(schema.join(";"));
				tip = initial();
				db.prepare("INSERT INTO market_window_head VALUES(1,0,?,?)").run(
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
			payloads: () => snapshot(payloads),
			close,
		};
		if (readOnly) return reader;
		const insert = db.prepare("INSERT INTO market_window_log VALUES(?,?,?,?)");
		const exit = db.prepare("INSERT INTO market_window_exit VALUES(?,?,?,?)");
		const update = db.prepare(
			"UPDATE market_window_head SET seq=?,digest=?,state=? WHERE singleton=1 AND seq=? AND digest=?",
		);
		function append(input, data = null) {
			let event, payload, next;
			try {
				[event, payload] = JSON.parse(JSON.stringify([input, data]));
				check(same([input, data], [event, payload]));
				next = advance(head, event, payload, events);
			} catch (error) {
				throw Error(error === expired ? "EXPIRED" : "INVALID_JOURNAL");
			}
			try {
				transaction(db, true, () => {
					current();
					check(
						insert.run(
							next.seq,
							JSON.stringify(event),
							JSON.stringify(payload),
							next.digest,
						).changes === 1,
					);
					if (event.type === "SETTLED")
						for (const row of ledger(next))
							check(exit.run(...row).changes === 1);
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
				// Expose an accepted reservation only after the commit is durable. A failed
				// or uncertain commit invalidates this writer permanently.
				stat = identity(path);
				current();
				events.push(event);
				payloads.push(payload);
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
export function openMarketWindow(file, options = {}) {
	try {
		check(
			typeof file === "string" &&
				file.length > 0 &&
				typeof options === "object" &&
				!Array.isArray(options),
		);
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
