import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
	ABC_PROTOCOL,
	createPaperStopDelivery,
	STOP_DELIVERY,
} from "@dodash/models";
import { deliveryBatches, validateDeliveryStep } from "./economy.mjs";

const { products, intervalMs, firstDelivery } = STOP_DELIVERY;
const schema = [
	`CREATE TABLE delivery_control (id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL, state TEXT NOT NULL, seal TEXT NOT NULL) STRICT`,
	`CREATE TABLE delivery_events (seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT NOT NULL, step TEXT, seal TEXT NOT NULL) STRICT`,
];
function check(ok, code = "INVALID_JOURNAL") {
	if (!ok) throw Error(code);
}
function encode(value) {
	const text = JSON.stringify(value, (_k, v) => {
		check(
			v !== undefined && (typeof v !== "number" || Number.isFinite(v)),
			"INVALID_PAYLOAD",
		);
		return v;
	});
	check(typeof text === "string", "INVALID_PAYLOAD");
	return text;
}
const digest = (value) =>
	createHash("sha256").update(encode(value)).digest("hex");
const root = digest(["P2.1b", STOP_DELIVERY]);
function transaction(db, fn) {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

// Validate the rolling 200 bars against the fixture and the previous persisted
// book. Reopening checks evidence only; it never re-runs a portfolio step.
function commitEvent(step, steps, previous, batches) {
	validateDeliveryStep(step);
	const { book, publications } = step;
	const { revision, closeAt } = book;
	const batch = batches[steps.length];
	const prior = steps.at(-1)?.book;
	check(
		batch &&
			revision === steps.length + 1 &&
			closeAt === batch.close &&
			closeAt === batches[0].close + steps.length * intervalMs &&
			book.arm === STOP_DELIVERY.arm &&
			book.configHash === STOP_DELIVERY.configHash,
		"INVALID_STEP",
	);
	for (const [i, id] of products.entries()) {
		const { productId, candles } = batch.series[i];
		// An outstanding passive intent settles exactly once at the next close.
		// Any immediate market settlement belongs to the current step instead.
		const pending = prior?.pockets[id]?.pending;
		const decision = step.decisions[i];
		const carried = decision.settlements.filter(
			(s) => s.parentClose !== closeAt,
		);
		check(
			decision.productId === id &&
				decision.closeAt === closeAt &&
				(pending
					? carried.length === 1 &&
						carried[0].parentClose === prior.closeAt &&
						carried[0].clientOrderId === pending.clientOrderId
					: carried.length === 0),
			"INVALID_SETTLEMENT",
		);
		const expected = prior
			? [...prior.candles[id].slice(1), candles.at(-1)]
			: candles.slice(-ABC_PROTOCOL.warmup);
		check(
			productId === id &&
				(!prior || isDeepStrictEqual(prior.candles[id].at(-1), candles[0])) &&
				isDeepStrictEqual(book.candles[id], expected),
			"INVALID_STEP",
		);
	}
	const operations = new Set(
		steps.flatMap((s) => s.operations.map((o) => encode([o.product, o.id]))),
	);
	for (const op of step.operations) {
		const key = encode([op.product, op.id]);
		check(!operations.has(key), "DUPLICATE_OPERATION");
		operations.add(key);
	}
	return {
		type: "COMMIT",
		revision,
		closeAt,
		previous,
		head: digest([previous, step]),
		projections: publications.map((p) => ({
			productId: p.productId,
			digest: digest(p),
			seq: revision - firstDelivery + 1,
		})),
	};
}
function journal(file, start) {
	const batches = deliveryBatches();
	if (start) {
		check(
			start.firstClose === STOP_DELIVERY.firstClose &&
				start.firstClose === batches[0].close,
			"INVALID_FIRST_CLOSE",
		);
		for (const suffix of ["-journal", "-wal", "-shm"])
			check(
				!lstatSync(file + suffix, { throwIfNoEntry: false }),
				"DESTINATION_EXISTS",
			);
		closeSync(openSync(file, "wx", 0o600));
	}
	check(lstatSync(file).isFile());
	const db = new DatabaseSync(file);
	const steps = [],
		events = [];
	let actor = createPaperStopDelivery().start(),
		seal = root,
		closed = false;
	const state = () => actor.getSnapshot().context.delivery;
	function close() {
		if (!closed) {
			closed = true;
			actor.stop();
			db.close();
		}
	}
	function apply(event) {
		check(
			["START", "COMMIT", "ACK", "STOP", "FAIL"].includes(event.type),
			"INVALID_EVENT",
		);
		check((events.length === 0) === (event.type === "START"));
		if (event.type === "START") check(event.firstClose === batches[0].close);
		actor.send(event);
		check(actor.getSnapshot().status !== "error");
		if (event.type === "START")
			check(state().status === "ready", "INVALID_FIRST_CLOSE");
		if (event.type === "COMMIT")
			check(
				["ready", "pending"].includes(state().status) &&
					state().head === event.head &&
					state().revision === event.revision,
				"INVALID_STEP",
			);
		return digest([seal, events.length + 1, event, state()]);
	}
	try {
		db.exec("PRAGMA trusted_schema=OFF");
		const version = db.prepare("PRAGMA data_version");
		const stamp = transaction(db, () => {
			if (start) {
				db.exec(schema.join(";"));
				seal = apply(start);
				db.prepare("INSERT INTO delivery_control VALUES(1,1,?,?)").run(
					encode(state()),
					seal,
				);
				db.prepare("INSERT INTO delivery_events VALUES(1,?,NULL,?)").run(
					encode(start),
					seal,
				);
				events.push(start);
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
				const tip = db
					.prepare("SELECT * FROM delivery_control WHERE id=1")
					.get();
				check(tip?.seq > 0);
				for (const row of db
					.prepare("SELECT * FROM delivery_events ORDER BY seq")
					.iterate()) {
					check(row.seq === events.length + 1 && row.seq <= tip.seq);
					const event = JSON.parse(row.event);
					check(encode(event) === row.event);
					if (event.type === "COMMIT") {
						const step = JSON.parse(row.step);
						check(
							encode(step) === row.step &&
								isDeepStrictEqual(
									event,
									commitEvent(step, steps, state().head, batches),
								),
						);
						steps.push(step);
					} else check(row.step === null);
					seal = apply(event);
					check(row.seal === seal);
					events.push(event);
				}
				check(
					tip.seq === events.length &&
						tip.state === encode(state()) &&
						tip.seal === seal,
				);
			}
			return version.get().data_version;
		});
		const insert = db.prepare("INSERT INTO delivery_events VALUES(?,?,?,?)");
		const cas = db.prepare(
			`UPDATE delivery_control SET seq=seq+1,state=?,seal=? WHERE id=1 AND seq=? AND state=? AND seal=?`,
		);
		const tip = db.prepare("SELECT seq,seal FROM delivery_control WHERE id=1");
		function current() {
			check(!closed, "CLOSED");
			// data_version also detects edits to an older row. The tip check covers
			// an uncertain local COMMIT (not visible in our own data_version).
			const saved = tip.get();
			check(
				stamp === version.get().data_version &&
					saved?.seq === events.length &&
					saved.seal === seal,
				"CONFLICT",
			);
		}
		function write(event, step = null) {
			const before = encode(state());
			let next;
			try {
				next = transaction(db, () => {
					current();
					const value = apply(event);
					const after = encode(state());
					if (after === before) return null; // Strict duplicate ACK or stable veto.
					insert.run(
						events.length + 1,
						encode(event),
						step === null ? null : encode(step),
						value,
					);
					check(
						cas.run(after, value, events.length, before, seal).changes === 1,
						"CONFLICT",
					);
					return value;
				});
			} catch (error) {
				// Roll back the in-memory actor too. Replay only compact delivery events.
				actor.stop();
				actor = createPaperStopDelivery().start();
				for (const prior of events) actor.send(prior);
				throw error;
			}
			if (next !== null) {
				seal = next;
				events.push(event);
				if (step) steps.push(step);
			}
			return structuredClone(state());
		}
		return {
			snapshot() {
				current();
				return structuredClone({ state: state(), steps });
			},
			commit(input) {
				current();
				check(state().status === "ready", "NOT_READY");
				const step = JSON.parse(encode(input));
				return write(commitEvent(step, steps, state().head, batches), step);
			},
			ack(input) {
				current();
				const event = JSON.parse(encode(input));
				check(event?.type === "ACK", "INVALID_ACK");
				return write(event);
			},
			stop() {
				current();
				return write({ type: "STOP" });
			},
			fail() {
				current();
				return write({ type: "FAIL" });
			},
			close,
		};
	} catch (error) {
		close();
		throw error;
	}
}
export function createDeliveryJournal(file, firstClose) {
	return journal(resolve(file), { type: "START", firstClose });
}
export function openDeliveryJournal(file) {
	return journal(resolve(file), null);
}
