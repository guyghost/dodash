import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialStopDepthSettlement,
	resolveStopDepthSettlement,
} from "@dodash/models";

const schema = [
	`CREATE TABLE depth_directory(singleton INTEGER PRIMARY KEY CHECK(singleton=1),digest TEXT NOT NULL) STRICT`,
	`CREATE TABLE depth_head(trialId TEXT PRIMARY KEY,seq INTEGER NOT NULL CHECK(seq>0),state TEXT NOT NULL,digest TEXT NOT NULL) STRICT`,
	`CREATE TABLE depth_journal(trialId TEXT REFERENCES depth_head(trialId),seq INTEGER CHECK(seq>0),eventKey TEXT NOT NULL,event TEXT NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(trialId,seq),UNIQUE(trialId,eventKey)) STRICT`,
	`CREATE TABLE depth_exit(trialId TEXT,productId TEXT,enteredAt INTEGER,seq INTEGER NOT NULL,fill TEXT NOT NULL,PRIMARY KEY(trialId,productId,enteredAt),FOREIGN KEY(trialId,seq) REFERENCES depth_journal(trialId,seq)) STRICT`,
];
function check(ok) {
	if (!ok) throw Error("INVALID_JOURNAL");
}
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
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
// Binding the sorted heads detects removal of an entire trial, including a
// no-contact witness with no ledger rows of its own.
function directory(db) {
	return db
		.prepare("SELECT trialId,seq,digest FROM depth_head ORDER BY trialId")
		.all();
}
function verifyDirectory(db) {
	const heads = directory(db);
	check(
		db
			.prepare("SELECT 1 FROM depth_directory WHERE singleton=1 AND digest=?")
			.get(digest(heads)),
	);
	check(!db.prepare("PRAGMA foreign_key_check").get());
	return heads;
}
function eventKey(event) {
	// A given product's observation cannot be both missed and received.
	return event.type === "BOOK" || event.type === "MISS"
		? JSON.stringify([event.productId, event.slotAt])
		: event.type;
}
function start(trialId) {
	return {
		seq: 0,
		state: initialStopDepthSettlement(),
		digest: digest(["P2.1t", trialId]),
	};
}
const validId = (id) =>
	typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
// Apply only the model-approved fill fields to the original publication. No
// unrelated pocket, candle, parameter or daily window may change at settlement.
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
function advance(trialId, head, event, payload, source) {
	check(validId(trialId) && event && typeof event.type === "string");
	if (!head.seq) check(event.type === "PUBLISH");
	if (event.type === "FAIL")
		check(
			["INVALID_JOURNAL", "INVALID_STEP", "INVALID_SETTLEMENT"].includes(
				event.code,
			),
		);
	if (Object.hasOwn(event, "trialId")) check(event.trialId === trialId);
	const state = resolveStopDepthSettlement(head.state, event);
	check(
		state !== head.state &&
			state.trialId === trialId &&
			(state.status !== "failed" ||
				(event.type === "FAIL" && event.code === state.code)),
	);
	switch (event.type) {
		case "SETTLED":
			check(same(payload, correctedBook(source, state)));
			break;
		case "STEP_VERIFIED":
		case "NEXT_VERIFIED":
			check(
				payload &&
					Object.keys(payload).length === 4 &&
					same(payload.book, event.book) &&
					["decisions", "operations", "omissions"].every((k) =>
						Array.isArray(payload[k]),
					),
			);
			break;
		default:
			check(payload === null);
	}
	const seq = head.seq + 1;
	return {
		seq,
		state,
		digest: digest([head.digest, seq, event, payload, state]),
	};
}
function ledger({ seq, state }) {
	check(state.fills.length === state.exits.length);
	return state.fills.map((fill) => {
		const exit = state.exits.find((e) => e.productId === fill.productId);
		check(exit?.side === "LONG");
		return [exit.productId, exit.enteredAt, seq, JSON.stringify(fill)];
	});
}
function replay(db, trialId) {
	const events = [],
		payloads = [],
		exits = [];
	let head = start(trialId);
	const rows = db.prepare(
		`SELECT *, instr(eventKey,char(0)) OR instr(event,char(0)) OR instr(payload,char(0)) OR instr(state,char(0)) OR instr(digest,char(0)) AS truncated FROM depth_journal WHERE trialId=? ORDER BY seq`,
	);
	for (const row of rows.iterate(trialId)) {
		const event = JSON.parse(row.event),
			payload = JSON.parse(row.payload);
		check(
			!row.truncated &&
				row.seq === head.seq + 1 &&
				row.eventKey === eventKey(event),
		);
		check(
			JSON.stringify(event) === row.event &&
				JSON.stringify(payload) === row.payload,
		);
		head = advance(trialId, head, event, payload, events[0]?.book);
		check(
			row.digest === head.digest && JSON.stringify(head.state) === row.state,
		);
		events.push(event);
		payloads.push(payload);
		if (event.type === "SETTLED") exits.push(...ledger(head));
	}
	const { seq, state } = head;
	if (seq)
		check(
			db
				.prepare(
					"SELECT 1 FROM depth_head WHERE trialId=? AND seq=? AND state=? AND digest=?",
				)
				.get(trialId, seq, JSON.stringify(state), head.digest),
		);
	else
		check(!db.prepare("SELECT 1 FROM depth_head WHERE trialId=?").get(trialId));
	check(
		db.prepare("SELECT count(*) n FROM depth_exit WHERE trialId=?").get(trialId)
			.n === exits.length,
	);
	for (const exit of exits)
		check(
			db
				.prepare(
					"SELECT 1 FROM depth_exit WHERE trialId=? AND productId=? AND enteredAt=? AND seq=? AND fill=?",
				)
				.get(trialId, ...exit),
		);
	return { seq, state, events, payloads };
}
function audit(db) {
	for (const { trialId, seq } of verifyDirectory(db))
		check(replay(db, trialId).seq === seq);
}
function connect(file, create) {
	check(
		typeof create === "boolean" && typeof file === "string" && file.length > 0,
	);
	const path = resolve(file);
	if (create) {
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
		closeSync(openSync(path, "wx", 0o600));
	} else {
		const stat = lstatSync(path);
		check(stat.isFile() && stat.nlink === 1);
	}
	const db = new DatabaseSync(path);
	try {
		db.exec(
			"PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000",
		);
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, create, () => {
			if (create) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO depth_directory VALUES(1,?)").run(digest([]));
			} else {
				const tables = db
					.prepare(
						"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
					)
					.all();
				check(
					same(
						tables.map((t) => t.sql),
						schema.toSorted(),
					),
				);
				check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
				audit(db);
			}
			return version.get().data_version;
		});
		return { db, version, stamp };
	} catch (error) {
		db.close();
		throw error;
	}
}

export function openDepthStore(file, create = true) {
	const connection = connect(file, create);
	const { db, version } = connection;
	function put(sql, ...values) {
		check(db.prepare(sql).run(...values).changes === 1);
	}
	// The local prefix was verified on open and every accepted local append.
	// A competing connection invalidates it, even when it wrote a different trial.
	function current() {
		const stamp = version.get().data_version;
		if (stamp !== connection.stamp) {
			audit(db);
			connection.stamp = stamp;
		}
	}
	function append(id, priorSeq, input, data = null) {
		if (!validId(id) || !Number.isSafeInteger(priorSeq) || priorSeq < 0)
			return "CONFLICT";
		let event, payload, key;
		try {
			[event, payload] = JSON.parse(JSON.stringify([input, data]));
			if (!same([event, payload], [input, data])) return "CONFLICT";
			key = eventKey(event);
			if (typeof key !== "string") return "CONFLICT";
		} catch {
			return "CONFLICT";
		}
		return transaction(db, true, () => {
			current();
			const prior = db
				.prepare(
					"SELECT event,payload FROM depth_journal WHERE trialId=? AND eventKey=?",
				)
				.get(id, key);
			if (prior)
				return same(JSON.parse(prior.event), event) &&
					same(JSON.parse(prior.payload), payload)
					? "DUPLICATE"
					: "CONFLICT";
			const row = db
				.prepare("SELECT seq,state,digest FROM depth_head WHERE trialId=?")
				.get(id);
			const before = row ? { ...row, state: JSON.parse(row.state) } : start(id);
			if (before.seq !== priorSeq) return "CONFLICT";
			const source =
				event.type === "SETTLED" && row
					? JSON.parse(
							db
								.prepare(
									"SELECT event FROM depth_journal WHERE trialId=? AND seq=1",
								)
								.get(id).event,
						).book
					: null;
			let next;
			try {
				next = advance(id, before, event, payload, source);
			} catch {
				return "CONFLICT";
			}
			const { seq, state, digest: chain } = next;
			const saved = JSON.stringify(state);
			if (!row)
				put("INSERT INTO depth_head VALUES(?,?,?,?)", id, seq, saved, chain);
			else
				put(
					"UPDATE depth_head SET seq=?,state=?,digest=? WHERE trialId=? AND seq=? AND digest=?",
					seq,
					saved,
					chain,
					id,
					before.seq,
					before.digest,
				);
			put(
				"INSERT INTO depth_journal VALUES(?,?,?,?,?,?,?)",
				id,
				seq,
				key,
				JSON.stringify(event),
				JSON.stringify(payload),
				saved,
				chain,
			);
			if (event.type === "SETTLED")
				for (const exit of ledger(next))
					put("INSERT INTO depth_exit VALUES(?,?,?,?,?)", id, ...exit);
			put(
				"UPDATE depth_directory SET digest=? WHERE singleton=1",
				digest(directory(db)),
			);
			return "APPLIED";
		});
	}
	return {
		append,
		read(id) {
			check(validId(id));
			return transaction(db, false, () => {
				current();
				return replay(db, id);
			});
		},
		close() {
			db.close();
		},
	};
}
