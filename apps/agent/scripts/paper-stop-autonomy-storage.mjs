import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { createPaperStopAutonomy } from "@dodash/models";

const schema = [
	`CREATE TABLE autonomy_control (id INTEGER PRIMARY KEY CHECK(id=1), root TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>=0), head TEXT NOT NULL, state TEXT NOT NULL) STRICT`,
	`CREATE TABLE autonomy_log (seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT NOT NULL, head TEXT NOT NULL) STRICT`,
];
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
function transaction(db, write, run) {
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const result = run();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
function connect(path, mode) {
	if (mode === "create") {
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(
				!lstatSync(path + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(path, "wx", 0o600));
	}
	const original = lstatSync(path, { bigint: true });
	check(original.isFile());
	const db = new DatabaseSync(path, { readOnly: mode === "read" });
	return { db, original };
}
function verify(db, path, root, apply) {
	const tables = db
		.prepare("SELECT sql FROM sqlite_schema ORDER BY name")
		.all();
	check(
		tables.length === schema.length &&
			tables.every((t, i) => t.sql === schema[i]),
	);
	const { page_count } = db.prepare("PRAGMA page_count").get();
	const { page_size } = db.prepare("PRAGMA page_size").get();
	check(lstatSync(path).size === page_count * page_size);
	check(db.prepare("PRAGMA quick_check").get().quick_check === "ok");
	const tip = db.prepare("SELECT * FROM autonomy_control WHERE id=1").get();
	check(tip?.root === root);
	for (const row of db
		.prepare("SELECT * FROM autonomy_log ORDER BY seq")
		.iterate()) {
		const event = JSON.parse(row.event);
		check(JSON.stringify(event) === row.event);
		const { seq, head } = apply(event);
		check(row.seq === seq && seq <= tip.seq && row.head === head);
	}
	return tip;
}
// Limit the durable wire format to the simulation. The actor owns all
// decisions about time, order, admission, budget and terminal vetoes.
function validEvent(e) {
	if (!Number.isFinite(e?.now)) return false;
	const keys = Object.keys(e).length;
	switch (e.type) {
		case "SIMULATE":
		case "STOP":
		case "RECOVER":
		case "FINISH":
			return keys === 2;
		case "RESERVE":
		case "SKIP":
		case "RATE_LIMIT":
			return keys === 3 && Number.isFinite(e.index);
		case "RESULT":
			return (
				keys === 4 &&
				Number.isFinite(e.index) &&
				["OK", "UNAVAILABLE"].includes(e.outcome)
			);
		default:
			return false;
	}
}
function journal(file, input, cHead, mode) {
	check(
		typeof file === "string" &&
			file.length > 0 &&
			typeof cHead === "string" &&
			/^[a-f0-9]{64}$/.test(cHead) &&
			Array.isArray(input),
		"INVALID_SOURCE",
	);
	// The caller validates plan semantics. Take a single detached copy so later
	// mutations cannot change the actor's interpretation under the same root.
	const plan = JSON.parse(JSON.stringify(input));
	check(same(plan, input), "INVALID_SOURCE");
	const root = digest(["P2.1g-v1", cHead, plan]);
	const path = resolve(file);
	const { db, original } = connect(path, mode);
	let actor,
		closed = false;
	function close() {
		if (!closed) {
			closed = true;
			actor?.stop();
			db.close();
		}
	}
	try {
		actor = createPaperStopAutonomy(plan).start();
		const control = () => actor.getSnapshot().context.control;
		let seq = 0,
			head = root,
			state = JSON.stringify(control());
		function apply(event) {
			check(
				!["ended", "failed", "halted"].includes(control().status),
				"TERMINAL",
			);
			check(validEvent(event), "INVALID_EVENT");
			actor.send(event);
			check(actor.getSnapshot().status !== "error", "INVALID_EVENT");
			state = JSON.stringify(control());
			head = digest([head, ++seq, event, control()]);
			return { seq, head };
		}
		db.exec("PRAGMA trusted_schema=OFF");
		const version = db.prepare("PRAGMA data_version");
		const create = mode === "create";
		const stamp = transaction(db, create, () => {
			if (create) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO autonomy_control VALUES(1,?,0,?,?)").run(
					root,
					head,
					state,
				);
			} else {
				const tip = verify(db, path, root, apply);
				check(tip.seq === seq && tip.head === head && tip.state === state);
			}
			return version.get().data_version;
		});
		let stat = lstatSync(path, { bigint: true });
		function current() {
			check(!closed, "CLOSED");
			const now = lstatSync(path, { bigint: true });
			check(
				now.ino === original.ino &&
					now.dev === original.dev &&
					now.size === stat.size &&
					now.mtimeNs === stat.mtimeNs &&
					version.get().data_version === stamp,
				"CONFLICT",
			);
		}
		function snapshot() {
			current();
			return { state: JSON.parse(state), head, seq };
		}
		if (mode === "read") return { snapshot, close };
		const insert = db.prepare("INSERT INTO autonomy_log VALUES(?,?,?)");
		const cas = db.prepare(
			"UPDATE autonomy_control SET seq=?,head=?,state=? WHERE id=1 AND root=? AND seq=? AND head=? AND state=?",
		);
		function append(input) {
			check(!closed, "CLOSED");
			const text = JSON.stringify(input);
			check(text !== undefined, "INVALID_EVENT");
			const event = JSON.parse(text);
			check(same(input, event), "INVALID_EVENT");
			check(mode !== "stop" || event?.type === "STOP", "STOP_ONLY");
			const before = [seq, head, state];
			try {
				transaction(db, true, () => {
					current();
					apply(event);
					check(
						cas.run(seq, head, state, root, ...before).changes === 1,
						"CONFLICT",
					);
					insert.run(seq, text, head);
				});
				stat = lstatSync(path, { bigint: true });
			} catch (error) {
				// Never expose a successful reservation from a rolled-back actor.
				if (seq !== before[0] || actor.getSnapshot().status === "error")
					close();
				throw error;
			}
			return JSON.parse(state);
		}
		// Inspection and a concurrent STOP are not restarts of the sender.
		if (
			mode === "resume" &&
			control().status === "running" &&
			control().inFlight.length
		)
			append({ type: "RECOVER", now: control().lastAt });
		return { append, snapshot, close };
	} catch (error) {
		close();
		throw error;
	}
}
export function createAutonomyJournal(file, plan, head) {
	return journal(file, plan, head, "create");
}
export function openAutonomyJournal(file, plan, head, readOnly = false) {
	check(typeof readOnly === "boolean" || readOnly === "stop", "INVALID_MODE");
	return journal(
		file,
		plan,
		head,
		readOnly === "stop" ? "stop" : readOnly ? "read" : "resume",
	);
}
