import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	settlementIds,
	validateSettlementRecord,
} from "./settlement-engine.mjs";

const schema = [
	`CREATE TABLE settlement_batch(id TEXT PRIMARY KEY,raw15 TEXT NOT NULL,raw16 TEXT NOT NULL,snapshot TEXT NOT NULL,events TEXT NOT NULL,state TEXT NOT NULL,passive TEXT NOT NULL,projection TEXT NOT NULL,digest TEXT NOT NULL) STRICT`,
	`CREATE TABLE settlement_cancel(id TEXT REFERENCES settlement_batch(id),parentId TEXT,cancellation TEXT NOT NULL,PRIMARY KEY(id,parentId)) STRICT`,
	`CREATE TABLE settlement_fill(id TEXT REFERENCES settlement_batch(id),productId TEXT,side TEXT,enteredAt INTEGER,fill TEXT NOT NULL,PRIMARY KEY(id,productId,side,enteredAt)) STRICT`,
	`CREATE TABLE settlement_head(singleton INTEGER PRIMARY KEY CHECK(singleton=1),n INTEGER NOT NULL,digest TEXT NOT NULL) STRICT`,
];

function check(ok, code = "CORRUPT") {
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
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A control trial can have neither fills nor cancellations. Seal the batch
// directory too, so deleting that whole trial is not mistaken for a fresh id.
function directory(db) {
	const rows = db
		.prepare("SELECT id,digest FROM settlement_batch ORDER BY id LIMIT ?")
		.all(settlementIds.length + 1);
	check(
		!db
			.prepare(
				"SELECT 1 FROM settlement_batch WHERE instr(id,char(0)) OR instr(digest,char(0))",
			)
			.get(),
	);
	check(
		rows.length <= settlementIds.length &&
			rows.every((row) => settlementIds.includes(row.id)),
	);
	return { n: rows.length, digest: digest(rows) };
}
function verifyDirectory(db) {
	const current = directory(db);
	check(
		db
			.prepare(
				"SELECT 1 FROM settlement_head WHERE singleton=1 AND n=? AND digest=?",
			)
			.get(current.n, current.digest),
	);
	check(!db.prepare("PRAGMA foreign_key_check").get());
}

// Never create tables in a source or unrelated database. Reopening an existing
// file is only valid for a complete journal with the original strict schema.
function connect(file, readOnly) {
	check(typeof file === "string" && file.length > 0, "INVALID_PATH");
	const path = resolve(file);
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (readOnly) {
		check(stat?.isFile() && stat.nlink === 1, "INVALID_PATH");
		// Even a read-only SQLite connection may create sidecars in WAL mode.
		const fd = openSync(path, "r");
		try {
			const mode = Buffer.alloc(2);
			check(
				readSync(fd, mode, 0, 2, 18) === 2 && mode[0] === 1 && mode[1] === 1,
				"INVALID_PATH",
			);
		} finally {
			closeSync(fd);
		}
	}
	if (!stat || readOnly) {
		for (const suffix of ["-wal", "-shm", "-journal"])
			check(
				!lstatSync(path + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		if (!stat) closeSync(openSync(path, "wx", 0o600));
	} else check(stat.isFile() && stat.nlink === 1, "INVALID_PATH");
	const db = new DatabaseSync(path, { readOnly });
	try {
		db.exec(
			"PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL",
		);
		transaction(db, !stat, () => {
			if (!stat) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO settlement_head VALUES(1,0,?)").run(digest([]));
			} else {
				const tables = db
					.prepare(
						"SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
					)
					.all();
				check(
					same(
						tables.map((row) => row.sql),
						schema.toSorted(),
					),
				);
				check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
				verifyDirectory(db);
				for (const { id } of db
					.prepare("SELECT id FROM settlement_batch")
					.all())
					readBatch(db, id);
			}
		});
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

function columns({
	id,
	raw15,
	raw16,
	snapshot,
	events,
	state,
	passive,
	projection,
}) {
	const values = [
		id,
		raw15,
		raw16,
		snapshot,
		...[events, state, passive, projection].map((v) => JSON.stringify(v)),
	];
	return [...values, digest(values)];
}
function ledger({ id, state, passive }) {
	const fills = state.fills.map((fill) => {
		const { side, enteredAt } = state.exits.find(
			(exit) => exit.productId === fill.productId,
		);
		return [id, fill.productId, side, enteredAt, JSON.stringify(fill)];
	});
	const prior = passive?.PRIOR_STOP;
	return {
		fills,
		cancellations: prior ? [[id, prior.parentId, JSON.stringify(prior)]] : [],
	};
}
function readBatch(db, id) {
	const row = db.prepare("SELECT * FROM settlement_batch WHERE id=?").get(id);
	if (!row) return null;
	const { raw15, raw16, snapshot } = row;
	const record = {
		id,
		raw15,
		raw16,
		snapshot,
		events: JSON.parse(row.events),
		state: JSON.parse(row.state),
		passive: JSON.parse(row.passive),
		projection: JSON.parse(row.projection),
	};
	// Compare in SQLite as well: TEXT returned by node:sqlite can truncate at NUL.
	check(
		db
			.prepare(
				"SELECT 1 FROM settlement_batch WHERE id=? AND raw15=? AND raw16=? AND snapshot=? AND events=? AND state=? AND passive=? AND projection=? AND digest=?",
			)
			.get(...columns(record)),
	);
	validateSettlementRecord(record);
	const { fills, cancellations } = ledger(record);
	check(
		db.prepare("SELECT count(*) AS n FROM settlement_fill WHERE id=?").get(id)
			.n === fills.length,
	);
	for (const fill of fills)
		check(
			db
				.prepare(
					"SELECT 1 FROM settlement_fill WHERE id=? AND productId=? AND side=? AND enteredAt=? AND fill=?",
				)
				.get(...fill),
		);
	check(
		db.prepare("SELECT count(*) AS n FROM settlement_cancel WHERE id=?").get(id)
			.n === cancellations.length,
	);
	for (const cancel of cancellations)
		check(
			db
				.prepare(
					"SELECT 1 FROM settlement_cancel WHERE id=? AND parentId=? AND cancellation=?",
				)
				.get(...cancel),
		);
	return record;
}

export function openStopSettlement(path, { readOnly = false } = {}) {
	const db = connect(path, readOnly);
	const reader = {
		read(id) {
			return transaction(db, false, () => {
				verifyDirectory(db);
				return readBatch(db, id);
			});
		},
		close() {
			db.close();
		},
	};
	if (readOnly) return reader;
	return {
		...reader,
		append(input) {
			return transaction(db, true, () => {
				verifyDirectory(db);
				let record;
				try {
					record = JSON.parse(JSON.stringify(input));
					if (!settlementIds.includes(record.id) || !same(input, record))
						return "CONFLICT";
				} catch {
					return "CONFLICT";
				}
				const previous = readBatch(db, record.id);
				if (previous) return same(previous, record) ? "DUPLICATE" : "CONFLICT";
				try {
					validateSettlementRecord(record);
				} catch {
					return "CONFLICT";
				}
				const { fills, cancellations } = ledger(record);
				function insert(sql, values) {
					check(db.prepare(sql).run(...values).changes === 1);
				}
				insert(
					"INSERT INTO settlement_batch VALUES(?,?,?,?,?,?,?,?,?)",
					columns(record),
				);
				for (const cancel of cancellations)
					insert("INSERT INTO settlement_cancel VALUES(?,?,?)", cancel);
				for (const fill of fills)
					insert("INSERT INTO settlement_fill VALUES(?,?,?,?,?)", fill);
				const head = directory(db);
				check(
					db
						.prepare(
							"UPDATE settlement_head SET n=?,digest=? WHERE singleton=1",
						)
						.run(head.n, head.digest).changes === 1,
				);
				return "APPLIED";
			});
		},
	};
}
