import {
	autonomousPolicy,
	autonomousQualificationImage as image,
	initialAutonomousQualification,
	autonomousQualificationOwner as owner,
	resolveAutonomousQualification,
} from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import {
	qualificationJournal,
	replayQualification,
} from "./qualification-journal.mjs";
import { identity, reply } from "./wire.mjs";

const probeAt = Date.UTC(2026, 11, 28),
	version = "d7977ce2-fc62-4940-8aba-84df034468c0";
const binding = { owner, probeAt, version };
const tick = {
	type: "TICK",
	at: probeAt,
	...binding,
	scheduledTime: probeAt,
	image,
};
const start = {
	type: "START",
	at: probeAt + 1,
	running: false,
	alarmAt: probeAt + 360000,
};
const ready = {
	type: "READY",
	at: probeAt + 2,
	status: 403,
	bytes: 0,
	attempts: 1,
};
function fixture() {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	const open = () => qualificationJournal(storage);
	const sql = (q) => storage.sql.exec(q).toArray();
	return { storage, open, sql, j: open() };
}
// Wire-shaped fixtures isolate the journal; native amounts belong to V3.
function pair({ state, rows }) {
	const seq = state.seq + 1,
		kind = [
			"CANDIDATE",
			"PUBLISH",
			"CANDIDATE",
			"PUBLISH",
			"BOOK",
			"BOOK",
			"CANDIDATE",
			"PUBLISH",
		][seq - 1];
	const generation = state.generation,
		revision = state.revision + Number(kind !== "BOOK"),
		parentHash = state.bookHash;
	const close = 1000000 + revision * 300000,
		slotAt = close + (seq === 5 ? 115000 : 120000);
	const data =
		kind === "CANDIDATE"
			? { close }
			: kind === "PUBLISH"
				? digest(rows.at(-1).payload.result)
				: {
						productId: "SOL-USD",
						slotAt,
						sentAt: slotAt + 5,
						receivedAt: slotAt + 20,
						raw: { levels: [] },
					};
	const body = {
		...identity({ owner, run: owner, manifestHash: digest(autonomousPolicy) }),
		seq,
		generation,
		parentHash,
		revision,
		kind,
		data,
	};
	const requestHash = digest(body),
		frame = { ...body, digest: requestHash };
	const book = { revision, closeAt: close, sold: seq >= 6 };
	const result =
		kind === "CANDIDATE"
			? { book, operations: [], omissions: [], decisions: [] }
			: kind === "PUBLISH"
				? book
				: seq === 5
					? { unchanged: parentHash }
					: {
							book,
							fill: { productId: "SOL-USD", lastTradeAt: data.receivedAt },
						};
	const envelope = reply(frame, result);
	const event = {
		type: "RESERVE",
		at: state.at + 1,
		seq,
		kind,
		generation,
		revision,
		parentHash,
		requestHash,
	};
	const ack = {
		type: "ACK",
		at: state.at + 2,
		seq,
		requestHash,
		responseHash: envelope.digest,
		bookHash: digest(book),
		sale: seq === 6,
	};
	return { event, frame, ack, envelope };
}
async function prefix(j, count = 0) {
	for (const event of [tick, start, ready]) await j.append(event);
	for (let seq = 1; seq <= count; seq++) {
		if (seq === 5) {
			const { state, root } = j.read();
			await j.append({
				type: "RESUME",
				...binding,
				root,
				at: state.at + 1,
				generation: state.generation,
				bookHash: state.bookHash,
			});
		}
		const { event, frame, ack, envelope } = pair(j.read());
		await j.append(event, frame);
		await j.append(ack, envelope);
	}
	return j.read();
}
it("does not create a table on construction, empty read or invalid admission", async () => {
	const { j, sql } = fixture();
	expect(j.read()).toEqual(replayQualification([]));
	for (const event of [
		{ ...tick, owner: "foreign" },
		{ ...tick, at: probeAt + 60000 },
		{ ...tick, unknown: true },
		{ type: "RESET", at: probeAt },
	])
		await expect(j.append(event)).rejects.toThrow();
	await expect(j.append(tick, {})).rejects.toThrow();
	expect(sql("SELECT name FROM sqlite_master")).toEqual([]);
});
it("records eight full exchanges, checkpoint, one sale and independent closure; cold replay matches SQLite bytes", async () => {
	const { j, sql, open } = fixture();
	const seal = await prefix(j, 8);
	expect(seal.state).toMatchObject({
		phase: "sealed",
		seq: 8,
		sales: 1,
		checkpointRoot: seal.rows[10].root,
	});
	const stop = {
		type: "STOP",
		...binding,
		root: seal.root,
		at: seal.state.at + 1,
	};
	await expect(
		j.append({ ...stop, root: seal.state.checkpointRoot }),
	).rejects.toThrow();
	await j.append(stop);
	const final = await j.append({
		type: "CLOSED",
		at: stop.at + 1,
		running: false,
		alarmAt: null,
		inFlight: false,
	});
	expect(final.state).toMatchObject({
		phase: "ended",
		code: "RECORDED",
		stopRoot: seal.root,
	});
	expect(final.rows).toHaveLength(22);
	expect(sql("SELECT * FROM qualification ORDER BY id")).toEqual(
		final.rows.map(({ event, payload, root }, i) => ({
			id: i + 1,
			event: JSON.stringify(event),
			payload: JSON.stringify(payload),
			root,
		})),
	);
	expect(replayQualification(final.rows)).toEqual(final);
	expect(open().read()).toEqual(final);
	await expect(j.append(tick)).rejects.toThrow();
});
it("a bare veto after the eighth ACK cannot manufacture STOPPING or RECORDED", async () => {
	const { j } = fixture();
	const seal = await prefix(j, 8);
	expect(
		(await j.append({ type: "STOP", at: seal.state.at + 1 })).state,
	).toMatchObject({ phase: "halted", code: "STOP", sales: 1 });
});
it("rejects checkpoint substitution and a stale writer even if it reads a fresh projection", async () => {
	const { j, open } = fixture();
	const { state, root } = await prefix(j, 4);
	const other = open();
	other.read();
	const event = {
		type: "RESUME",
		...binding,
		root,
		at: state.at + 1,
		generation: state.generation,
		bookHash: state.bookHash,
	};
	await expect(j.append({ ...event, root: state.bookHash })).rejects.toThrow();
	await j.append(event);
	other.read();
	const { event: e, frame } = pair(j.read());
	await expect(other.append(e, frame)).rejects.toThrow("CONFLICT");
});
it("lost sync consumes the reservation, refuses a repeat or ACK and allows terminal evidence", async () => {
	const { j, storage, open } = fixture();
	const { event, frame, ack, envelope } = pair(await prefix(j));
	storage.sync = async () => {
		throw Error("lost");
	};
	await expect(j.append(event, frame)).rejects.toThrow("lost");
	storage.sync = async () => {};
	expect(open().read().state.phase).toBe("pending");
	await expect(open().append(event, frame)).rejects.toThrow();
	await expect(open().append(ack, envelope)).rejects.toThrow("UNCERTAIN");
	await expect(j.append(ack, envelope)).rejects.toThrow("UNCERTAIN");
	const final = await j.append({
		type: "FAIL",
		at: ack.at,
		code: "INVALID_PROOF",
	});
	expect(final.state.phase).toBe("failed");
	expect(final.rows.at(-2).payload).toEqual(frame);
});
it("rolls back a failed reservation transaction without publishing a partial row", async () => {
	const { storage, j } = fixture();
	const prior = await prefix(j);
	const { event, frame } = pair(prior);
	const transaction = storage.transactionSync;
	storage.transactionSync = (fn) =>
		transaction(() => {
			fn();
			throw Error("interrupted");
		});
	await expect(j.append(event, frame)).rejects.toThrow("interrupted");
	expect(j.read()).toEqual(prior);
});
it("rejects an oversized frame and a forged identity even when the frame digest is recomputed", async () => {
	const { j } = fixture();
	const prior = await prefix(j);
	const { event, frame } = pair(prior);
	const { digest: _, ...body } = frame;
	for (const draft of [
		{ ...body, owner: "foreign" },
		{ ...body, data: { ...body.data, extra: "é".repeat(524288) } },
	]) {
		const requestHash = digest(draft);
		await expect(
			j.append({ ...event, requestHash }, { ...draft, digest: requestHash }),
		).rejects.toThrow();
	}
	expect(j.read()).toEqual(prior);
});
it("an ALARM racing sync wins the CAS; no late reservation can escape", async () => {
	const { storage, j, open } = fixture();
	const { event, frame } = pair(await prefix(j));
	storage.sync = async () => {
		storage.sync = async () => {};
		await open().append({ type: "ALARM", at: probeAt + 360000 });
	};
	await expect(j.append(event, frame)).rejects.toThrow("CONFLICT");
	expect(open().read().state).toMatchObject({
		phase: "halted",
		code: "EXPIRED",
	});
});
it.each([
	"UPDATE qualification SET payload=payload||char(0) WHERE id=2",
	"UPDATE qualification SET payload='null ' WHERE id=3",
	"DELETE FROM qualification WHERE id=2",
	"UPDATE qualification SET root='bad' WHERE id=2",
	"UPDATE qualification SET event='{}' WHERE id=1",
])("sync reread refuses corrupt evidence: %s", async (q) => {
	const { storage, j, sql } = fixture();
	await j.append(tick);
	await j.append(start);
	storage.sync = async () => {
		sql(q);
	};
	await expect(j.append(ready)).rejects.toThrow();
	expect(() => j.read()).toThrow();
});
it("rejects rehashed event/payload substitutions independently of the SQL chain", async () => {
	const { j } = fixture();
	const { rows } = await prefix(j, 1);
	function rekey(change) {
		const copy = structuredClone(rows);
		change(copy);
		let state = initialAutonomousQualification(),
			root = digest(["P2.1z4-v1", state]);
		for (const [i, row] of copy.entries()) {
			state = resolveAutonomousQualification(state, row.event);
			root = row.root = digest([root, i + 1, row.event, row.payload, state]);
		}
		return copy;
	}
	for (const change of [
		(r) => {
			r[3].payload.owner = "other";
		},
		(r) => {
			r[3].payload.data.close++;
		},
		(r) => {
			r[4].payload.result.book.closeAt++;
		},
		(r) => {
			r[4].event.bookHash = "a".repeat(64);
		},
		(r) => {
			r[4].event.responseHash = "f".repeat(64);
		},
		(r) => {
			r[4].payload.code = "STOP";
		},
		(r) => {
			r[2].payload = {};
		},
	])
		expect(() => replayQualification(rekey(change))).toThrow();
});
