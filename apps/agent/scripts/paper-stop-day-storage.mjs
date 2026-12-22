import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { ABC_PROTOCOL, createPaperStopDay, STOP_DAY } from "@dodash/models";

const schema = [
	`CREATE TABLE day_control (id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL CHECK(seq>=0), head TEXT, state TEXT NOT NULL) STRICT`,
	`CREATE TABLE day_log (seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT NOT NULL, step TEXT, head TEXT NOT NULL) STRICT`,
];
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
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
function decode(text) {
	const value = JSON.parse(text);
	check(JSON.stringify(value) === text);
	return value;
}
function encode(value) {
	const text = JSON.stringify(value);
	check(text !== undefined && same(JSON.parse(text), value), "INVALID_PAYLOAD");
	return text;
}
// Hash the canonical JSON tuple without copying the entire history or
// reserializing the candle windows for each event.
function digest(prior, seq, event, step, state) {
	return createHash("sha256")
		.update(`[${JSON.stringify(prior)},${seq},${event},`)
		.update(step ?? "null")
		.update(`,${state}]`)
		.digest("hex");
}
function fields(value, keys) {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((k) => Object.hasOwn(value, k))
	);
}
// SQLite binds each checkpoint to its batch. Economic replay is separate:
// reopening the log never runs the engine or generates another decision.
function validate(event, step, cursor) {
	if (event?.type !== "COMMIT") {
		check(
			fields(event, ["type", "runId", "now", "revision"]) &&
				["SIMULATE", "TICK", "STOP", "RECOVER", "RATE_LIMIT"].includes(
					event.type,
				) &&
				typeof event.runId === "string" &&
				Number.isFinite(event.now) &&
				Number.isFinite(event.revision),
			"INVALID_EVENT",
		);
		check(step === null, "INVALID_STEP");
		return;
	}
	const numbers = [
		"revision",
		"closeAt",
		"publishedAt",
		"decisions",
		"reads",
		"shared",
	];
	check(
		fields(event, ["type", ...numbers]) &&
			numbers.every((k) => Number.isFinite(event[k])),
		"INVALID_EVENT",
	);
	check(
		fields(step, ["book", "decisions", "operations", "omissions"]),
		"INVALID_STEP",
	);
	const { book, decisions, operations, omissions } = step;
	const { products, intervalMs, warmup } = ABC_PROTOCOL;
	const closeAt = STOP_DAY.firstClose + cursor * intervalMs;
	check(
		book?.version === 1 &&
			book.arm === "C" &&
			book.configHash === ABC_PROTOCOL.arms.C.configHash &&
			book.revision === cursor + 1 &&
			book.closeAt === closeAt &&
			book.revision === event.revision &&
			book.closeAt === event.closeAt &&
			Array.isArray(decisions) &&
			decisions.length === products.length &&
			Array.isArray(operations) &&
			Array.isArray(omissions),
		"INVALID_STEP",
	);
	for (const [i, id] of products.entries()) {
		const pocket = book.pockets?.[id],
			candles = book.candles?.[id];
		check(
			pocket?.productId === id &&
				pocket.revision === book.revision &&
				pocket.closeAt === closeAt &&
				pocket.arm === book.arm &&
				pocket.configHash === book.configHash &&
				Number.isFinite(book.equity?.[id]) &&
				Number.isFinite(book.exposure?.[id]) &&
				decisions[i]?.productId === id &&
				decisions[i].closeAt === closeAt &&
				Array.isArray(candles) &&
				candles.length === warmup &&
				candles.every(
					(c, j) => c?.start === closeAt - (warmup - j) * intervalMs,
				),
			"INVALID_STEP",
		);
	}
}
function open(file, create, readOnly) {
	check(
		typeof file === "string" &&
			file.length > 0 &&
			typeof readOnly === "boolean",
	);
	const path = resolve(file);
	if (create) {
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(
				!lstatSync(path + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(path, "wx", 0o600));
	}
	const original = lstatSync(path, { bigint: true });
	check(original.isFile());
	const db = new DatabaseSync(path, { readOnly });
	const actor = createPaperStopDay().start();
	const day = () => actor.getSnapshot().context.day;
	const steps = [];
	let seq = 0,
		head = null,
		state = JSON.stringify(day()),
		closed = false;
	function close() {
		if (!closed) {
			closed = true;
			actor.stop();
			db.close();
		}
	}
	function advance(event, eventText, step, stepText) {
		check(!["halted", "failed", "ended"].includes(day().status), "TERMINAL");
		validate(event, step, steps.length);
		actor.send(event);
		check(actor.getSnapshot().status !== "error", "INVALID_EVENT");
		if (event.type === "COMMIT" && ["waiting", "ended"].includes(day().status))
			steps.push(stepText);
		check(day().cursor === steps.length);
		state = JSON.stringify(day());
		head = digest(head, ++seq, eventText, stepText, state);
	}
	try {
		db.exec("PRAGMA trusted_schema=OFF");
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, create, () => {
			if (create) {
				db.exec(schema.join(";"));
				db.prepare("INSERT INTO day_control VALUES(1,0,NULL,?)").run(state);
			} else {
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
				const control = db
					.prepare("SELECT * FROM day_control WHERE id=1")
					.get();
				check(control);
				for (const row of db
					.prepare("SELECT * FROM day_log ORDER BY seq")
					.iterate()) {
					check(row.seq === seq + 1 && row.seq <= control.seq);
					check(row.step !== "null");
					advance(
						decode(row.event),
						row.event,
						row.step === null ? null : decode(row.step),
						row.step,
					);
					check(head === row.head);
				}
				check(
					control.seq === seq &&
						control.state === state &&
						control.head === head,
				);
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
			return {
				state: JSON.parse(state),
				head,
				steps: steps.map((text) => JSON.parse(text)),
			};
		}
		if (readOnly) return { snapshot, close };
		const insert = db.prepare("INSERT INTO day_log VALUES(?,?,?,?)");
		const update = db.prepare(
			"UPDATE day_control SET seq=?,head=?,state=? WHERE id=1 AND seq=? AND head IS ? AND state=?",
		);
		function append(event, step = null) {
			check(!closed, "CLOSED");
			const eventText = encode(event),
				stepText = step === null ? null : encode(step);
			const prior = seq;
			try {
				transaction(db, true, () => {
					current();
					const before = [seq, head, state];
					advance(event, eventText, step, stepText);
					check(
						update.run(seq, head, state, ...before).changes === 1,
						"CONFLICT",
					);
					insert.run(seq, eventText, stepText, head);
				});
				stat = lstatSync(path, { bigint: true });
			} catch (error) {
				// Never use an actor advanced by an uncertain or rolled back write.
				if (seq !== prior || actor.getSnapshot().status === "error") close();
				throw error;
			}
			return JSON.parse(state);
		}
		if (day().status === "pending")
			append({
				type: "RECOVER",
				runId: STOP_DAY.localId,
				revision: day().cursor + 1,
				now: day().lastAt,
			});
		return { append, snapshot, close };
	} catch (error) {
		close();
		throw error;
	}
}
export function createDayJournal(file) {
	return open(file, true, false);
}
export function openDayJournal(file, readOnly = false) {
	return open(file, false, readOnly);
}
