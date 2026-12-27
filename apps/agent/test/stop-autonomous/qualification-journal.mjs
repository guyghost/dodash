import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousPolicy,
	initialAutonomousQualification,
	resolveAutonomousQualification,
	autonomousQualificationOwner as run,
} from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { identity, limit, reply } from "./wire.mjs";

// TICK, START, READY, eight request/response pairs, RESUME, STOP, CLOSED.
const maxRows = 22;
const schema = `CREATE TABLE qualification(id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 22),event TEXT NOT NULL,payload TEXT NOT NULL,root TEXT NOT NULL) STRICT`;
function check(ok, code = "INVALID_PROOF") {
	if (!ok) throw Error(code);
}
function exact(value, keys) {
	check(
		value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.keys(value).length === keys.length &&
			keys.every((k) => Object.hasOwn(value, k)),
	);
}
function encode(value, max) {
	const text = JSON.stringify(value);
	check(
		typeof text === "string" &&
			text.length <= max &&
			new TextEncoder().encode(text).length <= max &&
			same(JSON.parse(text), value),
	);
	return text;
}
function decode(text) {
	check(typeof text === "string");
	const value = JSON.parse(text);
	check(JSON.stringify(value) === text);
	return value;
}
const terminal = (s) => ["ended", "failed", "halted"].includes(s.phase);
const binding = identity({
	owner: run,
	run,
	manifestHash: digest(autonomousPolicy),
});
const fields = {
	TICK: ["probeAt", "scheduledTime", "version", "image", "owner"],
	START: ["alarmAt", "running"],
	READY: ["attempts", "status", "bytes"],
	RESERVE: [
		"seq",
		"kind",
		"generation",
		"revision",
		"parentHash",
		"requestHash",
	],
	ACK: ["seq", "requestHash", "responseHash", "bookHash", "sale"],
	RESUME: ["owner", "probeAt", "version", "root", "generation", "bookHash"],
	STOP: ["owner", "probeAt", "version", "root"],
	CLOSED: ["running", "inFlight", "alarmAt"],
	WATCH_LOST: [],
	UNCERTAIN: [],
	ALARM: [],
	FAIL: ["code"],
};
const phases = {
	TICK: ["reserved"],
	START: ["starting"],
	READY: ["running"],
	RESERVE: ["pending"],
	ACK: ["running", "checkpoint", "sealed"],
	RESUME: ["running"],
	STOP: ["stopping", "halted"],
	CLOSED: ["ended"],
	WATCH_LOST: ["halted"],
	UNCERTAIN: ["halted"],
	ALARM: ["halted"],
	FAIL: ["failed"],
};
function accepted(e, state) {
	return (
		phases[e.type].includes(state.phase) &&
		(e.type !== "FAIL" || state.code === e.code)
	);
}
function request(e, frame, last) {
	const { seq, generation, parentHash, revision, kind, requestHash } = e;
	const data = frame?.data;
	const body = {
		...binding,
		seq,
		generation,
		parentHash,
		revision,
		kind,
		data,
	};
	check(
		digest(body) === requestHash &&
			JSON.stringify(frame) ===
				JSON.stringify({ ...body, digest: requestHash }),
	);
	if (kind === "CANDIDATE") check(Number.isSafeInteger(data?.close));
	else if (kind === "BOOK") {
		exact(data, ["productId", "slotAt", "sentAt", "receivedAt", "raw"]);
		check(
			data.productId === "SOL-USD" &&
				Number.isSafeInteger(data.slotAt) &&
				data.sentAt === data.slotAt + 5 &&
				data.receivedAt === data.slotAt + 20,
		);
	} else
		check(
			kind === "PUBLISH" &&
				last?.event.type === "ACK" &&
				data === digest(last.payload.result),
		);
}
function response(e, envelope, last) {
	check(last?.event.type === "RESERVE");
	const frame = last.payload,
		result = envelope?.result;
	check(
		result &&
			e.seq === frame.seq &&
			e.requestHash === frame.digest &&
			e.responseHash === envelope.digest &&
			JSON.stringify(reply(frame, result)) === JSON.stringify(envelope),
	);
	if (frame.kind === "BOOK" && e.sale === false) {
		exact(result, ["unchanged"]);
		check(
			result.unchanged === frame.parentHash && e.bookHash === frame.parentHash,
		);
		return;
	}
	const book = frame.kind === "PUBLISH" ? result : result.book;
	check(book?.revision === frame.revision && e.bookHash === digest(book));
	if (frame.kind === "CANDIDATE")
		check(
			book.closeAt === frame.data.close &&
				Array.isArray(result.decisions) &&
				Array.isArray(result.operations) &&
				Array.isArray(result.omissions),
		);
	check(e.sale === (frame.kind === "BOOK"));
	if (e.sale)
		check(
			result.fill?.productId === frame.data.productId &&
				result.fill.lastTradeAt === frame.data.receivedAt,
		);
}
function validate(e, payload, { rows, root }) {
	check(
		e &&
			typeof e.type === "string" &&
			Object.hasOwn(fields, e.type) &&
			Number.isSafeInteger(e.at),
	);
	const bare = e.type === "STOP" && !Object.hasOwn(e, "root");
	exact(e, bare ? ["type", "at"] : ["type", "at", ...fields[e.type]]);
	if (e.type === "RESUME" || (e.type === "STOP" && !bare))
		check(e.root === root);
	if (e.type === "RESERVE") request(e, payload, rows.at(-1));
	else if (e.type === "ACK") response(e, payload, rows.at(-1));
	else check(payload === null);
}
function genesis() {
	const state = initialAutonomousQualification();
	return { state, root: digest(["P2.1z4-v1", state]), rows: [] };
}
function advance(previous, event, payload) {
	const { state: before, root: parent, rows } = previous;
	check(!terminal(before) && rows.length < maxRows);
	validate(event, payload, previous);
	const state = resolveAutonomousQualification(before, event);
	check(state !== before && state.at === event.at && accepted(event, state));
	const root = digest([parent, rows.length + 1, event, payload, state]);
	return { state, root, rows: [...rows, { event, payload, root }] };
}
export function replayQualification(rows) {
	check(Array.isArray(rows) && rows.length <= maxRows);
	let result = genesis();
	for (const row of rows) {
		exact(row, ["event", "payload", "root"]);
		encode(row.event, 4096);
		encode(row.payload, limit);
		result = advance(result, row.event, row.payload);
		check(result.root === row.root);
	}
	return result;
}
function load(sql) {
	const exists = sql
		.exec(
			"SELECT name FROM sqlite_master WHERE type='table' AND name='qualification'",
		)
		.toArray();
	if (!exists.length) return genesis();
	const records = sql
		.exec(
			`SELECT id,event,payload,root,length(CAST(event AS BLOB)) AS eventSize,
    length(CAST(payload AS BLOB)) AS payloadSize,length(CAST(root AS BLOB)) AS rootSize,
    instr(event,char(0)) OR instr(payload,char(0)) OR instr(root,char(0)) AS truncated
    FROM qualification ORDER BY id LIMIT 23`,
		)
		.toArray();
	check(records.length > 0 && records.length <= maxRows);
	// SQL values are already text: verify canonical bytes once rather than
	// serializing every archived candle twice on the 2s BOOK path.
	let result = genesis();
	for (const [i, row] of records.entries()) {
		check(
			!row.truncated &&
				row.id === i + 1 &&
				row.eventSize <= 4096 &&
				row.payloadSize <= limit &&
				row.rootSize === 64,
		);
		result = advance(result, decode(row.event), decode(row.payload));
		check(result.root === row.root);
	}
	return result;
}
// Block other handles on this owner while the transaction is awaiting
// acknowledgment, including after a rejected sync. Never block revocation.
const unconfirmed = new WeakSet();
export function qualificationJournal(storage) {
	const { sql } = storage;
	let cursor;
	function read() {
		const result = load(sql);
		cursor ??= result.root;
		return result;
	}
	async function append(event, payload = null) {
		const eventText = encode(event, 4096),
			payloadText = encode(payload, limit);
		const veto =
			["ALARM", "FAIL", "UNCERTAIN", "WATCH_LOST"].includes(event.type) ||
			(event.type === "STOP" && !Object.hasOwn(event, "owner"));
		check(!unconfirmed.has(storage) || veto, "UNCERTAIN");
		const next = storage.transactionSync(() => {
			const prior = read();
			check(prior.root === cursor, "CONFLICT");
			const entry = decode(eventText);
			const result = advance(prior, entry, decode(payloadText));
			if (!prior.rows.length) sql.exec(schema);
			check(
				sql.exec(
					"INSERT INTO qualification(id,event,payload,root) VALUES(?,?,?,?)",
					result.rows.length,
					eventText,
					payloadText,
					result.root,
				).rowsWritten === 1,
			);
			return result;
		});
		// The committed head can be observed while sync is in progress. Never
		// authorize the next effect until the exact chain is reread. A veto can win.
		cursor = next.root;
		unconfirmed.add(storage);
		await storage.sync();
		const confirmed = read();
		check(confirmed.root === next.root, "CONFLICT");
		unconfirmed.delete(storage);
		return confirmed;
	}
	return { read, append };
}
