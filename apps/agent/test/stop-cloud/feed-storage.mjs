import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { STOP_DELIVERY } from "@dodash/models";

// ordinal is local and gapless. seq is the product's RPC sequence, which
// includes PUBLISH events recorded only by the economic delivery journal.
const schema = [
	`CREATE TABLE feed_control (id INTEGER PRIMARY KEY CHECK(id=1), ordinal INTEGER NOT NULL CHECK(ordinal>=0), seal TEXT NOT NULL) STRICT`,
	`CREATE TABLE feed_events (ordinal INTEGER PRIMARY KEY CHECK(ordinal>0), head TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), event TEXT NOT NULL, seal TEXT NOT NULL) STRICT`,
];
const hash = (...parts) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const root = hash("P2.1c", STOP_DELIVERY);
function check(ok, code = "INVALID_FEED_JOURNAL") {
	if (!ok) throw Error(code);
}
function transaction(db, begin, fn) {
	db.exec(begin);
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
const time = (n) => Number.isSafeInteger(n) && n >= 0;
function entry(head, seq, text, latest) {
	check(
		typeof head === "string" &&
			/^[a-f0-9]{64}$/.test(head) &&
			Number.isSafeInteger(seq) &&
			seq > 0,
	);
	const event = JSON.parse(text);
	check(event && JSON.stringify(event) === text);
	const { type, productId, sessionId } = event;
	check(
		STOP_DELIVERY.products.includes(productId) &&
			sessionId === `LOCAL-STOP-${productId}`,
	);
	if (["RESERVE", "BOOK", "MISS", "UNAVAILABLE"].includes(type)) {
		check(
			Number.isSafeInteger(event.revision) &&
				event.revision > 0 &&
				time(event.slotAt),
		);
		if (type === "BOOK")
			check(
				Object.hasOwn(event, "raw") &&
					time(event.sentAt) &&
					time(event.receivedAt),
			);
	} else
		check(
			["STOP", "RATE_LIMIT", "RECOVER", "END"].includes(type) &&
				time(event.now),
		);
	const prior = latest.get(productId);
	// The caller interleaves the actual publications and verifies every RPC
	// sequence and economic head against the replayed relay before proceeding.
	if (prior)
		check(
			seq > prior.seq && (head !== prior.head || seq === prior.seq + 1),
			"INVALID_SEQUENCE",
		);
	return { head, seq, event };
}
function journal(file, create) {
	if (create) {
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(
				!lstatSync(file + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(file, "wx", 0o600));
	}
	const fingerprint = () => lstatSync(file, { bigint: true });
	const original = fingerprint();
	check(original.isFile());
	const db = new DatabaseSync(file);
	const entries = [],
		latest = new Map();
	let seal = root,
		closed = false;
	function remember(row, next) {
		seal = next;
		entries.push(row);
		latest.set(row.event.productId, row);
	}
	try {
		db.exec("PRAGMA trusted_schema=OFF");
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, create ? "BEGIN IMMEDIATE" : "BEGIN", () => {
			if (create) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO feed_control VALUES(1,0,?)").run(root);
			} else {
				const tables = db
					.prepare("SELECT sql FROM sqlite_schema ORDER BY name")
					.all();
				check(
					tables.length === schema.length &&
						tables.every((r, i) => r.sql === schema[i]),
				);
				check(
					lstatSync(file).size ===
						db.prepare("PRAGMA page_count").get().page_count *
							db.prepare("PRAGMA page_size").get().page_size,
				);
				check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
				for (const { ordinal, head, seq, event, seal: next } of db
					.prepare("SELECT * FROM feed_events ORDER BY ordinal")
					.iterate()) {
					check(
						ordinal === entries.length + 1 &&
							next === hash(seal, ordinal, head, seq, event),
					);
					remember(entry(head, seq, event, latest), next);
				}
				const tip = db.prepare("SELECT * FROM feed_control WHERE id=1").get();
				check(tip?.ordinal === entries.length && tip.seal === seal);
			}
			return version.get().data_version;
		});
		const tip = db.prepare("SELECT ordinal,seal FROM feed_control WHERE id=1");
		const insert = db.prepare("INSERT INTO feed_events VALUES(?,?,?,?,?)");
		const cas = db.prepare(
			"UPDATE feed_control SET ordinal=ordinal+1,seal=? WHERE id=1 AND ordinal=? AND seal=?",
		);
		// SQLite data_version covers other connections, not raw filesystem edits.
		let lastWrite = fingerprint();
		function current() {
			check(!closed, "CLOSED");
			const stat = fingerprint(),
				saved = tip.get();
			check(
				stat.dev === original.dev &&
					stat.ino === original.ino &&
					stat.mtimeNs === lastWrite.mtimeNs &&
					stat.size === lastWrite.size &&
					stamp === version.get().data_version &&
					saved?.ordinal === entries.length &&
					saved.seal === seal,
				"CONFLICT",
			);
		}
		return {
			append(head, seq, event) {
				check(!closed, "CLOSED");
				const text = JSON.stringify(event);
				const row = entry(head, seq, text, latest);
				check(isDeepStrictEqual(row.event, event), "INVALID_PAYLOAD");
				const ordinal = entries.length + 1,
					next = hash(seal, ordinal, head, seq, text);
				transaction(db, "BEGIN IMMEDIATE", () => {
					current();
					insert.run(ordinal, head, seq, text, next);
					check(cas.run(next, entries.length, seal).changes === 1, "CONFLICT");
				});
				lastWrite = fingerprint();
				remember(row, next);
			},
			snapshot() {
				current();
				return structuredClone(entries);
			},
			close() {
				if (!closed) {
					closed = true;
					db.close();
				}
			},
		};
	} catch (error) {
		db.close();
		throw error;
	}
}
export function createFeedJournal(file) {
	return journal(resolve(file), true);
}
export function openFeedJournal(file) {
	return journal(resolve(file), false);
}
