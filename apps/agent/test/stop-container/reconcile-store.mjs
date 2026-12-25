import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	createStopReconciliationActor,
	initialStopReconciliation,
	resolveStopReconciliation,
	STOP_RECONCILED_HASH,
	STOP_RESTORE_SNAPSHOTS,
} from "@dodash/models";
import { snapshotDigest } from "./reconcile-settlement.mjs";

const branches = ["crossing", "control"];
const schema = `
CREATE TABLE reconcile_head(
 id TEXT PRIMARY KEY CHECK(id IN ('crossing','control')),seq INTEGER NOT NULL CHECK(seq BETWEEN 0 AND 2),
 state TEXT NOT NULL,digest TEXT NOT NULL
) STRICT;
CREATE TABLE reconcile_journal(
 id TEXT NOT NULL REFERENCES reconcile_head(id),seq INTEGER NOT NULL CHECK(seq IN (1,2)),
 event TEXT NOT NULL,state TEXT NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(id,seq)
) STRICT;
CREATE TABLE reconcile_exit(
 id TEXT PRIMARY KEY CHECK(id='crossing'),seq INTEGER NOT NULL CHECK(seq=1),
 positionId TEXT NOT NULL,exit TEXT NOT NULL,UNIQUE(id,positionId),
 FOREIGN KEY(id,seq) REFERENCES reconcile_journal(id,seq)
) STRICT;`;

function check(ok) {
	if (!ok) throw Error("CORRUPT");
}
function transaction(db, write, fn) {
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const value = fn();
		db.exec("COMMIT");
		return value;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
const digest = (...tuple) =>
	createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
function ledgerEntry({ exit, broker }) {
	const positionId = JSON.stringify([
		exit.productId,
		exit.side,
		exit.enteredAt,
	]);
	return { positionId, exit: JSON.stringify({ exit, broker }) };
}

// The event proof and the raw bytes have different trust boundaries. Bind them
// before replay; the model independently checks the settlement and witnesses.
function validRecord(id, seq, event, snapshot, first) {
	if (
		event?.id !== id ||
		typeof snapshot !== "string" ||
		Buffer.byteLength(snapshot) > 1048576
	)
		return false;
	const hash = snapshotDigest(snapshot);
	if (seq === 1)
		return (
			event.type === "RECONCILE" &&
			event.settledHash === hash &&
			hash ===
				(id === "crossing"
					? STOP_RECONCILED_HASH
					: STOP_RESTORE_SNAPSHOTS[13].snapshotHash)
		);
	if (
		event.type !== "RESUME" ||
		Object.keys(event).length !== 7 ||
		event.parent !== first.event.settledHash ||
		event.snapshotHash !== hash
	)
		return false;
	const { revision, book } = JSON.parse(snapshot);
	return (
		revision === 14 &&
		book.revision === revision &&
		book.closeAt === event.closeAt &&
		same(Object.keys(book.pockets), event.products) &&
		event.products.every((product) => {
			const pocket = book.pockets[product];
			return (
				pocket.productId === product &&
				pocket.revision === revision &&
				pocket.closeAt === book.closeAt
			);
		})
	);
}
function initialize(db) {
	if (
		db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get()
	)
		return;
	db.exec(schema);
	// Create both heads only once. Never repair missing control rows on reopen.
	const insert = db.prepare("INSERT INTO reconcile_head VALUES(?,0,?,?)");
	for (const id of branches)
		insert.run(id, JSON.stringify(initialStopReconciliation()), digest(id));
}

// Replay into a new actor each time. Uncommitted state cannot leak to the next
// transaction, and stale handles never decide from their own cached heads.
function replay(db, id) {
	const actor = createStopReconciliationActor().start();
	try {
		const head = db
			.prepare("SELECT seq,state,digest FROM reconcile_head WHERE id=?")
			.get(id);
		const rows = db
			.prepare(
				"SELECT seq,event,state,snapshot FROM reconcile_journal WHERE id=? ORDER BY seq LIMIT 3",
			)
			.all(id);
		check(head && head.seq === rows.length && rows.length <= 2);
		const records = [];
		let state = initialStopReconciliation(),
			chain = digest(id);
		for (const row of rows) {
			const event = JSON.parse(row.event);
			check(
				row.seq === records.length + 1 && JSON.stringify(event) === row.event,
			);
			check(validRecord(id, row.seq, event, row.snapshot, records[0]));
			actor.send(event);
			const snapshot = actor.getSnapshot();
			state = snapshot.context.control;
			check(
				snapshot.status !== "error" &&
					state.status === (row.seq === 1 ? "settled" : "ended") &&
					JSON.stringify(state) === row.state,
			);
			chain = digest(chain, row.seq, row.event, row.state, row.snapshot);
			records.push({ event, snapshot: row.snapshot });
		}
		check(head.digest === chain && head.state === JSON.stringify(state));
		const ledger = db
			.prepare("SELECT seq,positionId,exit FROM reconcile_exit WHERE id=?")
			.get(id);
		if (id === "crossing" && records.length) {
			const expected = ledgerEntry(records[0].event);
			check(
				ledger?.seq === 1 &&
					ledger.positionId === expected.positionId &&
					ledger.exit === expected.exit,
			);
		} else check(!ledger);
		return { records, state, chain };
	} catch {
		throw Error("CORRUPT");
	} finally {
		actor.stop();
	}
}

export function openReconciliation(path, id) {
	if (!branches.includes(id)) throw Error("INVALID_BRANCH");
	const db = new DatabaseSync(path);
	try {
		db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
		transaction(db, true, () => {
			initialize(db);
			replay(db, id);
		});
	} catch (error) {
		db.close();
		throw error;
	}
	return {
		read() {
			return transaction(db, false, () => replay(db, id).records);
		},
		append(event, snapshot) {
			return transaction(db, true, () => {
				const { records, state, chain } = replay(db, id);
				const seq =
					event?.type === "RECONCILE" ? 1 : event?.type === "RESUME" ? 2 : 0;
				const previous = records[seq - 1];
				if (previous)
					return previous.snapshot === snapshot && same(previous.event, event)
						? "DUPLICATE"
						: "CONFLICT";
				if (seq !== records.length + 1) return "CONFLICT";
				let payload, next;
				try {
					payload = JSON.stringify(event);
					const decoded = JSON.parse(payload);
					if (
						!same(decoded, event) ||
						!validRecord(id, seq, decoded, snapshot, records[0])
					)
						return "CONFLICT";
					next = resolveStopReconciliation(state, decoded);
					if (next.status !== (seq === 1 ? "settled" : "ended"))
						return "CONFLICT";
				} catch {
					return "CONFLICT";
				}
				const saved = JSON.stringify(next);
				check(
					db
						.prepare("INSERT INTO reconcile_journal VALUES(?,?,?,?,?)")
						.run(id, seq, payload, saved, snapshot).changes === 1,
				);
				if (id === "crossing" && seq === 1) {
					const entry = ledgerEntry(event);
					check(
						db
							.prepare("INSERT INTO reconcile_exit VALUES(?,1,?,?)")
							.run(id, entry.positionId, entry.exit).changes === 1,
					);
				}
				check(
					db
						.prepare(
							"UPDATE reconcile_head SET seq=?,state=?,digest=? WHERE id=? AND seq=?",
						)
						.run(
							seq,
							saved,
							digest(chain, seq, payload, saved, snapshot),
							id,
							seq - 1,
						).changes === 1,
				);
				return "APPLIED";
			});
		},
		close() {
			db.close();
		},
	};
}
