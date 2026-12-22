import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { createPaperStopCampaign, STOP_CAMPAIGN } from "@dodash/models";

const manifest = JSON.stringify(STOP_CAMPAIGN);
const schema = [
	`CREATE TABLE campaign_control (id INTEGER PRIMARY KEY CHECK(id=1),
    manifest TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>=0),
    state TEXT NOT NULL, head TEXT NOT NULL) STRICT`,
	`CREATE TABLE campaign_events (seq INTEGER PRIMARY KEY CHECK(seq>0),
    event TEXT NOT NULL, head TEXT NOT NULL) STRICT`,
];
const hash = (...values) =>
	createHash("sha256").update(JSON.stringify(values)).digest("hex");
function check(condition, code = "INVALID_JOURNAL") {
	if (!condition) throw Error(code);
}
// Only durable rehearsal inputs, never ARM/RESET or arbitrary market payloads.
// Revision, clock and coverage semantics belong to the actor, not SQLite.
function fields(value, keys) {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((k) => Object.hasOwn(value, k))
	);
}
function validEvent(e) {
	const keys = ["type", "runId", "now", "revision"];
	if (e?.type === "COMMIT") {
		keys.push("coverage");
		const counts = ["eligible", "attempts", "valid"];
		if (
			!fields(e.coverage, ["fast", "slow"]) ||
			![e.coverage.fast, e.coverage.slow].every(
				(c) => fields(c, counts) && counts.every((k) => Number.isFinite(c[k])),
			)
		)
			return false;
	} else if (
		!["SIMULATE", "TICK", "STOP", "RATE_LIMIT", "LOST"].includes(e?.type)
	)
		return false;
	return (
		fields(e, keys) &&
		typeof e.runId === "string" &&
		Number.isFinite(e.now) &&
		Number.isFinite(e.revision)
	);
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
function database(file, mode) {
	check(typeof file === "string" && file.length > 0);
	const path = resolve(file);
	if (mode === "create") {
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(
				!lstatSync(path + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(path, "wx", 0o600));
	}
	check(lstatSync(path).isFile());
	return new DatabaseSync(path, { readOnly: mode === "read" });
}

// The chain covers both the durable event and the model's interpretation.
function journal(file, mode) {
	const db = database(file, mode);
	const actor = createPaperStopCampaign().start();
	const campaign = () => actor.getSnapshot().context.campaign;
	const events = [];
	let state = JSON.stringify(campaign());
	let head = hash("paper-stop-campaign/v1", manifest, state);
	let closed = false;
	function close() {
		if (!closed) {
			closed = true;
			actor.stop();
			db.close();
		}
	}
	function advance(event, text) {
		check(validEvent(event), "INVALID_EVENT");
		check(
			!["halted", "failed", "ended"].includes(campaign().status),
			"TERMINAL",
		);
		actor.send(event);
		check(actor.getSnapshot().status !== "error", "REJECTED_EVENT");
		state = JSON.stringify(campaign());
		head = hash(head, events.length + 1, text, state);
		events.push(event);
	}
	try {
		db.exec("PRAGMA trusted_schema=OFF");
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, mode === "create", () => {
			if (mode === "create") {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO campaign_control VALUES(1,?,0,?,?)").run(
					manifest,
					state,
					head,
				);
			} else {
				const tables = db
					.prepare("SELECT sql FROM sqlite_schema ORDER BY name")
					.all();
				check(
					tables.length === schema.length &&
						tables.every((row, i) => row.sql === schema[i]),
				);
				// SQLite can zero-fill the last page on a short read. A valid
				// standalone journal must contain exactly the declared whole pages.
				const { page_count } = db.prepare("PRAGMA page_count").get();
				const { page_size } = db.prepare("PRAGMA page_size").get();
				check(lstatSync(file).size === page_count * page_size);
				check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
				const control = db
					.prepare("SELECT * FROM campaign_control WHERE id=1")
					.get();
				check(control?.manifest === manifest);
				for (const row of db
					.prepare("SELECT * FROM campaign_events ORDER BY seq")
					.iterate()) {
					check(row.seq === events.length + 1 && row.seq <= control.seq);
					const event = JSON.parse(row.event);
					check(JSON.stringify(event) === row.event);
					advance(event, row.event);
					check(head === row.head);
				}
				check(
					control.seq === events.length &&
						control.state === state &&
						control.head === head,
				);
			}
			return version.get().data_version;
		});
		// SQLite changes this connection's data_version only for external commits.
		// A changed prefix requires a fresh replay, even if its tail still matches.
		function current() {
			check(!closed, "CLOSED");
			check(version.get().data_version === stamp, "CONFLICT");
		}
		function snapshot() {
			current();
			return {
				state: JSON.parse(state),
				events: structuredClone(events),
				head,
			};
		}
		if (mode === "read") return { snapshot, close };
		const insert = db.prepare("INSERT INTO campaign_events VALUES(?,?,?)");
		const cas = db.prepare(`UPDATE campaign_control SET seq=seq+1,state=?,head=?
      WHERE id=1 AND manifest=? AND seq=? AND state=? AND head=?`);
		function append(input) {
			check(!closed, "CLOSED");
			const text = JSON.stringify(input);
			const event = JSON.parse(text);
			check(isDeepStrictEqual(event, input), "INVALID_EVENT");
			const seq = events.length;
			try {
				transaction(db, true, () => {
					current();
					const priorState = state,
						priorHead = head;
					advance(event, text);
					check(
						cas.run(state, head, manifest, seq, priorState, priorHead)
							.changes === 1,
						"CONFLICT",
					);
					insert.run(seq + 1, text, head);
				});
			} catch (error) {
				// Never reuse an actor that has advanced past a rolled-back/uncertain write.
				if (events.length !== seq || actor.getSnapshot().status === "error")
					close();
				throw error;
			}
			return JSON.parse(state);
		}
		return { snapshot, append, close };
	} catch (error) {
		close();
		throw error;
	}
}
export function createCampaignJournal(file) {
	return journal(file, "create");
}
export function openCampaignJournal(file, now) {
	const writer = journal(file, "resume");
	try {
		const { state } = writer.snapshot();
		if (state.status === "pending") {
			check(Number.isSafeInteger(now) && now >= state.lastAt, "INVALID_TIME");
			writer.append({
				type: "LOST",
				runId: STOP_CAMPAIGN.localId,
				now,
				revision: state.cursor + 1,
			});
		}
		return writer;
	} catch (error) {
		writer.close();
		throw error;
	}
}
export function readCampaignJournal(file) {
	const reader = journal(file, "read");
	try {
		return reader.snapshot();
	} finally {
		reader.close();
	}
}
