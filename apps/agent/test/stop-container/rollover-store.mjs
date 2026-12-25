import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { STOP_ROLLOVER_HASH } from "@dodash/models";

const branches = ["control", "eth", "xrp", "both"];
const schema = [
	`CREATE TABLE rollover_head(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,hash TEXT NOT NULL,digest TEXT NOT NULL) STRICT`,
	`CREATE TABLE rollover_journal(id TEXT REFERENCES rollover_head(id),revision INTEGER,parent TEXT NOT NULL,hash TEXT NOT NULL,snapshot BLOB NOT NULL,operations TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(id,revision)) STRICT`,
];
const sha = (value) => createHash("sha256").update(value).digest("hex");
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
function initial(id) {
	const hash = STOP_ROLLOVER_HASH[id];
	return {
		id,
		revision: 16,
		hash,
		digest: sha(JSON.stringify([id, 16, hash])),
	};
}
function advance(head, { id, revision, parent, hash }, operations) {
	check(
		id === head.id &&
			revision === head.revision + 1 &&
			revision <= (id === "both" ? 445 : 17) &&
			parent === head.hash,
	);
	return {
		id,
		revision,
		hash,
		digest: sha(
			JSON.stringify([head.digest, id, revision, parent, hash, operations]),
		),
	};
}
function encode(input) {
	try {
		const { id, revision, parent, hash, snapshot, operations } = input;
		if (
			!branches.includes(id) ||
			!Number.isSafeInteger(revision) ||
			typeof parent !== "string" ||
			!/^[0-9a-f]{64}$/.test(parent) ||
			typeof snapshot !== "string" ||
			!snapshot ||
			!snapshot.isWellFormed() ||
			sha(snapshot) !== hash ||
			!Array.isArray(operations)
		)
			return null;
		const text = JSON.stringify(operations);
		if (
			!same(input, {
				id,
				revision,
				parent,
				hash,
				snapshot,
				operations: JSON.parse(text),
			})
		)
			return null;
		return {
			id,
			revision,
			parent,
			hash,
			snapshot: Buffer.from(snapshot),
			operations: text,
		};
	} catch {
		return null;
	}
}
function replay(db, id, output) {
	let head = initial(id);
	const query = db.prepare(
		`SELECT *, (instr(parent,char(0)) OR instr(hash,char(0)) OR instr(digest,char(0)) OR instr(operations,char(0))) AS truncated FROM rollover_journal WHERE id=? ORDER BY revision`,
	);
	for (const row of query.iterate(id)) {
		const { revision, parent, hash, operations, digest } = row;
		head = advance(head, row, operations);
		check(
			!row.truncated && head.digest === digest && sha(row.snapshot) === hash,
		);
		const parsed = JSON.parse(operations);
		check(Array.isArray(parsed) && JSON.stringify(parsed) === operations);
		if (output)
			output.push({
				id,
				revision,
				parent,
				hash,
				snapshot: new TextDecoder("utf-8", {
					fatal: true,
					ignoreBOM: true,
				}).decode(row.snapshot),
				operations: parsed,
			});
	}
	check(
		db
			.prepare(
				"SELECT 1 FROM rollover_head WHERE id=? AND revision=? AND hash=? AND digest=?",
			)
			.get(id, head.revision, head.hash, head.digest),
	);
}
// External commits invalidate the verified prefix. Stream it one snapshot at a
// time on open or after a competing writer, never on each local append.
function audit(db) {
	check(
		db.prepare("SELECT count(*) AS n FROM rollover_head").get().n ===
			branches.length,
	);
	check(!db.prepare("PRAGMA foreign_key_check").get());
	for (const id of branches) replay(db, id);
}
function connect(file) {
	check(typeof file === "string" && file.length > 0);
	const path = resolve(file);
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) {
		for (const suffix of ["-wal", "-shm", "-journal"])
			check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
		closeSync(openSync(path, "wx", 0o600));
	} else check(stat.isFile() && stat.nlink === 1);
	const db = new DatabaseSync(path);
	try {
		db.exec(
			"PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000",
		);
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, !stat, () => {
			if (!stat) {
				db.exec(schema.join(";"));
				const insert = db.prepare("INSERT INTO rollover_head VALUES(?,?,?,?)");
				for (const id of branches) {
					const { revision, hash, digest } = initial(id);
					insert.run(id, revision, hash, digest);
				}
			} else {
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

export function openStopRollover(path) {
	const connection = connect(path);
	const { db, version } = connection;
	const current = db.prepare("SELECT * FROM rollover_head WHERE id=?");
	const previous = db.prepare(
		"SELECT 1 FROM rollover_journal WHERE id=? AND revision=? AND parent=? AND hash=? AND snapshot=? AND operations=?",
	);
	const insert = db.prepare(
		"INSERT INTO rollover_journal VALUES(?,?,?,?,?,?,?)",
	);
	const update = db.prepare(
		"UPDATE rollover_head SET revision=?,hash=?,digest=? WHERE id=? AND revision=? AND digest=?",
	);
	return {
		append(input) {
			const record = encode(input);
			if (!record) return "CONFLICT";
			const { id, revision, parent, hash, snapshot, operations } = record;
			return transaction(db, true, () => {
				const stamp = version.get().data_version;
				if (stamp !== connection.stamp) {
					audit(db);
					connection.stamp = stamp;
				}
				const head = current.get(id);
				if (revision <= head.revision)
					return previous.get(id, revision, parent, hash, snapshot, operations)
						? "DUPLICATE"
						: "CONFLICT";
				let next;
				try {
					next = advance(head, record, operations);
				} catch {
					return "CONFLICT";
				}
				check(
					insert.run(
						id,
						revision,
						parent,
						hash,
						snapshot,
						operations,
						next.digest,
					).changes === 1,
				);
				check(
					update.run(
						revision,
						hash,
						next.digest,
						id,
						head.revision,
						head.digest,
					).changes === 1,
				);
				return "APPLIED";
			});
		},
		readAll(id) {
			if (id === "shallow") return [];
			check(branches.includes(id));
			return transaction(db, false, () => {
				const records = [];
				replay(db, id, records);
				return records;
			});
		},
		close() {
			db.close();
		},
	};
}
