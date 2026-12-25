import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	createStopInterlockActor,
	initialStopInterlock,
	resolveStopInterlock,
} from "@dodash/models";

const schema = `
CREATE TABLE interlock_head(runId TEXT PRIMARY KEY,seq INTEGER NOT NULL CHECK(seq>=0),state TEXT NOT NULL,digest TEXT NOT NULL) STRICT;
CREATE TABLE interlock_journal(runId TEXT NOT NULL,seq INTEGER NOT NULL CHECK(seq>0),event TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(runId,seq)) STRICT;
CREATE TABLE interlock_exit(runId TEXT PRIMARY KEY,seq INTEGER NOT NULL,positionId TEXT NOT NULL,exit TEXT NOT NULL,UNIQUE(runId,positionId),FOREIGN KEY(runId,seq) REFERENCES interlock_journal(runId,seq)) STRICT;`;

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
// Also bind raw event fields that the projected state need not retain.
const hash = (...tuple) =>
	createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
// Check only the serializable event contract. The model decides sequence,
// clocks and generation; the relay alone interprets the opaque BOOK payload.
function validEvent(e) {
	const number = Number.isFinite;
	if (!e || typeof e !== "object" || Array.isArray(e)) return false;
	const count = Object.keys(e).length;
	if (e.type === "BEGIN" || e.type === "HALT")
		return count === 2 && number(e.now);
	if (typeof e.productId !== "string" || !number(e.revision)) return false;
	if (e.type === "MISS" || e.type === "BOOK") {
		if (!number(e.slotAt) || !number(e.generation)) return false;
		return e.type === "MISS"
			? count === 5
			: count === 8 &&
					number(e.sentAt) &&
					number(e.receivedAt) &&
					Object.hasOwn(e, "raw");
	}
	const p = e.position;
	if (
		!number(e.closeAt) ||
		!number(e.publishedAt) ||
		!(
			p === null ||
			(p &&
				Object.keys(p).length === 4 &&
				typeof p.side === "string" &&
				[p.stop, p.enteredAt, p.quantity].every(number))
		)
	)
		return false;
	return e.type === "PUBLISH"
		? count === 6
		: e.type === "RESULT" &&
				count === 7 &&
				number(e.token?.generation) &&
				number(e.token?.revision) &&
				Object.keys(e.token).length === 2;
}
function encode(event) {
	try {
		const text = JSON.stringify(event);
		const decoded = JSON.parse(text);
		if (validEvent(decoded) && same(decoded, event)) return text;
	} catch {}
	throw Error("INVALID_EVENT");
}
function positionId(exit) {
	return JSON.stringify([exit.productId, exit.side, exit.enteredAt]);
}

// A fresh actor verifies committed history, never speculative SQL. No actor
// survives rollback, a competing writer, or a failed verification.
function replay(db, runId, expectedSeq, event) {
	const actor = createStopInterlockActor().start();
	try {
		let seq = 0,
			state = initialStopInterlock(),
			digest = hash(runId),
			duplicate = false;
		const head = db
			.prepare("SELECT seq,state,digest FROM interlock_head WHERE runId=?")
			.get(runId);
		check(head);
		for (const row of db
			.prepare(
				"SELECT seq,event,state FROM interlock_journal WHERE runId=? ORDER BY seq",
			)
			.iterate(runId)) {
			check(row.seq === ++seq && seq <= head.seq && !state.exit);
			const saved = JSON.parse(row.event);
			check(validEvent(saved) && JSON.stringify(saved) === row.event);
			if (seq === expectedSeq + 1) duplicate = same(saved, event);
			actor.send(saved);
			const snapshot = actor.getSnapshot();
			const next = snapshot.context.control;
			check(
				snapshot.status !== "error" &&
					!same(next, state) &&
					JSON.stringify(next) === row.state,
			);
			state = next;
			digest = hash(digest, seq, row.event, row.state);
		}
		check(
			seq === head.seq &&
				JSON.stringify(state) === head.state &&
				digest === head.digest,
		);
		const exit = db
			.prepare("SELECT seq,positionId,exit FROM interlock_exit WHERE runId=?")
			.get(runId);
		if (state.exit)
			check(
				exit?.seq === seq &&
					exit.positionId === positionId(state.exit) &&
					exit.exit === JSON.stringify(state.exit),
			);
		else check(!exit);
		return { seq, state, digest, duplicate };
	} catch {
		throw Error("CORRUPT");
	} finally {
		actor.stop();
	}
}

export function openInterlock(path, runId) {
	check(
		typeof runId === "string" && runId.trim() && !runId.includes("\0"),
		"INVALID_RUN",
	);
	const db = new DatabaseSync(path);
	try {
		db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
		transaction(db, true, () => {
			if (
				!db
					.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1")
					.get()
			)
				db.exec(schema);
			if (
				!db.prepare("SELECT seq FROM interlock_head WHERE runId=?").get(runId)
			) {
				db.prepare("INSERT INTO interlock_head VALUES(?,0,?,?)").run(
					runId,
					JSON.stringify(initialStopInterlock()),
					hash(runId),
				);
			}
			replay(db, runId);
		});
	} catch (error) {
		db.close();
		throw error;
	}
	return {
		read() {
			return transaction(db, false, () => {
				const { seq, state } = replay(db, runId);
				return { seq, state };
			});
		},
		append(expectedSeq, event) {
			check(
				Number.isSafeInteger(expectedSeq) && expectedSeq >= 0,
				"INVALID_SEQUENCE",
			);
			const text = encode(event);
			return transaction(db, true, () => {
				const { seq, state, digest, duplicate } = replay(
					db,
					runId,
					expectedSeq,
					event,
				);
				if (seq !== expectedSeq)
					return { seq, state, code: duplicate ? "DUPLICATE" : "CONFLICT" };
				const next = resolveStopInterlock(state, JSON.parse(text));
				if (same(next, state)) return { seq, state, code: "IGNORED" };
				const saved = JSON.stringify(next),
					version = seq + 1;
				check(
					db
						.prepare("INSERT INTO interlock_journal VALUES(?,?,?,?)")
						.run(runId, version, text, saved).changes === 1,
				);
				if (state.exit === null && next.exit !== null)
					check(
						db
							.prepare("INSERT INTO interlock_exit VALUES(?,?,?,?)")
							.run(
								runId,
								version,
								positionId(next.exit),
								JSON.stringify(next.exit),
							).changes === 1,
					);
				check(
					db
						.prepare(
							"UPDATE interlock_head SET seq=?,state=?,digest=? WHERE runId=? AND seq=?",
						)
						.run(version, saved, hash(digest, version, text, saved), runId, seq)
						.changes === 1,
				);
				return { seq: version, state: next, code: "APPLIED" };
			});
		},
		close() {
			db.close();
		},
	};
}
