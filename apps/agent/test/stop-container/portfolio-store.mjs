import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import {
	createStopPortfolioActor,
	initialStopPortfolio,
	resolveStopPortfolio,
} from "@dodash/models";

const schema = [
	`CREATE TABLE portfolio_head(
 id TEXT PRIMARY KEY,seq INTEGER NOT NULL CHECK(seq>=0),state TEXT NOT NULL,digest TEXT NOT NULL
) STRICT`,
	`CREATE TABLE portfolio_journal(
 id TEXT NOT NULL REFERENCES portfolio_head(id),seq INTEGER NOT NULL CHECK(seq>0),
 eventKey TEXT NOT NULL,event TEXT NOT NULL,state TEXT NOT NULL,
 PRIMARY KEY(id,seq),UNIQUE(id,eventKey)
) STRICT`,
	`CREATE TABLE portfolio_exit(
 id TEXT NOT NULL,seq INTEGER NOT NULL,productId TEXT NOT NULL,side TEXT NOT NULL,
 enteredAt INTEGER NOT NULL,exit TEXT NOT NULL,PRIMARY KEY(id,productId,side,enteredAt),
 FOREIGN KEY(id,seq) REFERENCES portfolio_journal(id,seq)
) STRICT`,
];
const digest = (...parts) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");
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

// A fresh trial must never initialize tables in an unrelated file. Only our
// exact schema can be reopened for a second reader or a process replacement.
function connect(file) {
	check(typeof file === "string" && file.length > 0, "INVALID_PATH");
	const path = resolve(file);
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) {
		for (const suffix of ["-wal", "-shm", "-journal"])
			check(
				!lstatSync(path + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(path, "wx", 0o600));
	} else check(stat.isFile() && stat.nlink === 1, "INVALID_PATH");
	const db = new DatabaseSync(path);
	try {
		db.exec(
			"PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL",
		);
		if (!stat) transaction(db, true, () => db.exec(schema.join(";")));
		else {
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
		}
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

// A MISS and a BOOK compete for the same slot. BEGIN and RESULT each have
// just one logical identity for the whole trial, independent of delivery time.
function eventKey(event) {
	switch (event?.type) {
		case "PUBLISH":
		case "BEGIN":
		case "RESULT":
		case "HALT":
			return event.type;
		case "BOOK":
		case "MISS": {
			const { productId, revision, generation, slotAt } = event;
			check(
				typeof productId === "string" &&
					[revision, generation, slotAt].every(Number.isFinite),
				"INVALID_EVENT",
			);
			return JSON.stringify([productId, revision, generation, slotAt]);
		}
		default:
			throw Error("INVALID_EVENT");
	}
}
function encode(event) {
	try {
		const text = JSON.stringify(event);
		if (same(JSON.parse(text), event)) return text;
	} catch {}
	throw Error("INVALID_EVENT");
}
function addedExit(before, after, seq) {
	for (const prior of before.exits)
		check(after.exits.some((exit) => same(exit, prior)));
	if (before.exits.length === after.exits.length) return null;
	check(after.exits.length === before.exits.length + 1);
	const exit = after.exits.find(
		(value) => !before.exits.some((prior) => same(prior, value)),
	);
	check(exit);
	return [seq, exit.productId, exit.side, exit.enteredAt, JSON.stringify(exit)];
}

// A fresh actor verifies only committed input. A speculative transition that
// rolls back never leaks into the next reader's reservation or exit list.
function replay(db, id, key) {
	const actor = createStopPortfolioActor().start();
	try {
		const head = db
			.prepare("SELECT seq,state,digest FROM portfolio_head WHERE id=?")
			.get(id);
		check(head);
		let state = initialStopPortfolio(),
			seq = 0,
			chain = digest(id),
			prior = null;
		const exits = [];
		for (const row of db
			.prepare(
				"SELECT seq,eventKey,event,state FROM portfolio_journal WHERE id=? ORDER BY seq",
			)
			.iterate(id)) {
			check(row.seq === ++seq && seq <= head.seq);
			const event = JSON.parse(row.event);
			check(
				eventKey(event) === row.eventKey && JSON.stringify(event) === row.event,
			);
			if (event.type === "PUBLISH") check(event.trialId === id);
			if (key === row.eventKey) prior = event;
			actor.send(event);
			const snapshot = actor.getSnapshot();
			const next = snapshot.context.control;
			check(
				snapshot.status !== "error" &&
					!same(state, next) &&
					JSON.stringify(next) === row.state,
			);
			const entry = addedExit(state, next, seq);
			if (entry) exits.push(entry);
			state = next;
			chain = digest(chain, seq, row.eventKey, row.event, row.state);
		}
		check(
			seq === head.seq &&
				chain === head.digest &&
				JSON.stringify(state) === head.state,
		);
		const ledger = db
			.prepare(
				"SELECT seq,productId,side,enteredAt,exit FROM portfolio_exit WHERE id=? ORDER BY seq",
			)
			.all(id);
		check(
			same(
				ledger.map((row) => Object.values(row)),
				exits,
			),
		);
		return { seq, state, chain, prior };
	} catch {
		throw Error("CORRUPT");
	} finally {
		actor.stop();
	}
}
export function openStopPortfolio(path, id) {
	check(
		typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id),
		"INVALID_TRIAL",
	);
	const db = connect(path);
	try {
		transaction(db, true, () => {
			if (!db.prepare("SELECT 1 FROM portfolio_head WHERE id=?").get(id)) {
				check(
					!db
						.prepare(
							"SELECT 1 FROM portfolio_journal WHERE id=? UNION ALL SELECT 1 FROM portfolio_exit WHERE id=? LIMIT 1",
						)
						.get(id, id),
				);
				db.prepare("INSERT INTO portfolio_head VALUES(?,0,?,?)").run(
					id,
					JSON.stringify(initialStopPortfolio()),
					digest(id),
				);
			}
			replay(db, id);
		});
	} catch (error) {
		db.close();
		throw error;
	}
	return {
		read() {
			return transaction(db, false, () => {
				const { seq, state } = replay(db, id);
				return { seq, state };
			});
		},
		append(expectedSeq, input) {
			check(
				Number.isSafeInteger(expectedSeq) && expectedSeq >= 0,
				"INVALID_SEQUENCE",
			);
			const text = encode(input),
				event = JSON.parse(text),
				key = eventKey(event);
			return transaction(db, true, () => {
				const { seq, state, chain, prior } = replay(db, id, key);
				if (prior) return same(prior, event) ? "DUPLICATE" : "CONFLICT";
				if (
					expectedSeq !== seq ||
					(event.type === "PUBLISH" && event.trialId !== id)
				)
					return "CONFLICT";
				const next = resolveStopPortfolio(state, event);
				if (same(next, state)) return "IGNORED";
				const version = seq + 1,
					saved = JSON.stringify(next);
				check(
					db
						.prepare("INSERT INTO portfolio_journal VALUES(?,?,?,?,?)")
						.run(id, version, key, text, saved).changes === 1,
				);
				const entry = addedExit(state, next, version);
				if (entry)
					check(
						db
							.prepare("INSERT INTO portfolio_exit VALUES(?,?,?,?,?,?)")
							.run(id, ...entry).changes === 1,
					);
				check(
					db
						.prepare(
							"UPDATE portfolio_head SET seq=?,state=?,digest=? WHERE id=? AND seq=?",
						)
						.run(
							version,
							saved,
							digest(chain, version, key, text, saved),
							id,
							seq,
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
