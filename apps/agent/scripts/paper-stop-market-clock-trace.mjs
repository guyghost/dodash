import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { initialStopMarketClock, resolveStopMarketClock } from "@dodash/models";
import { marketClockQuote } from "./paper-stop-market-clock-fixture.mjs";
import {
	relayDigest as hash,
	relayConnector,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";
import { marketWindowPrefix } from "./paper-stop-market-replay-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const version = "P2.1w-v1";
const file = (dir) => join(dir, "clock-trace.json");
const limit = 4194304;
function check(ok) {
	if (!ok) throw Error("INVALID_TRACE");
}
function directory(dir) {
	const info = lstatSync(dir);
	check(info.isDirectory() && (info.mode & 0o777) === 0o700);
}
function journal(dir) {
	const store = openMarketRelay(join(dir, "relay.sqlite"), { readOnly: true });
	try {
		const events = store.events(),
			payloads = store.payloads();
		return {
			events,
			payloads,
			state: store.read(),
			journalHash: hash([events, payloads]),
		};
	} finally {
		store.close();
	}
}
// START binds the complete native step, not just its published pocket balances.
function source(dir, event) {
	const {
		data,
		trace,
		expected: { bookHash, ...proof },
	} = marketWindowPrefix.evidence(dir);
	const start = T + 60000;
	check(
		data.source.start === start &&
			same(data.source.responses, windowCandles(start, 12)),
	);
	check(
		same(event, {
			type: "START",
			now: T + 73205,
			sessionId: event.sessionId,
			step: trace[11],
			hash: bookHash,
			...proof,
		}),
	);
}
function fixture(dir, relay, event, payload) {
	if (event.type === "START") source(dir, event);
	if (event.type === "BEGIN") {
		const expected = relayConnector("control", relay.revision + 1);
		check(same(payload, expected) && event.connectorHash === hash(expected));
	}
	if (event.type === "BOOK") {
		check(
			same(
				event.raw,
				marketClockQuote(event.slotAt, relay.observer.position, event.sentAt),
			),
		);
	}
}
const terminal = (s) => ["ended", "failed", "halted"].includes(s.status);
const fields = {
	ARM: ["event"],
	COMMIT: ["event"],
	WAKE: [],
	STOP: [],
	FAIL: ["code"],
	LAUNCH: ["launchedAt"],
	DELIVER: ["launchedAt", "workerAt", "startedAt", "finishedAt", "deliveredAt"],
};
function validateEnvelope(e) {
	check(typeof e.type === "string" && Object.hasOwn(fields, e.type));
	const extra = fields[e.type];
	check(
		Object.keys(e).length === 3 + extra.length &&
			Number.isSafeInteger(e.now) &&
			Number.isSafeInteger(e.civil),
	);
	for (const field of extra) {
		if (field === "event") check(Object.hasOwn(e, field));
		else if (field === "code")
			check(
				[
					"INVALID_TIME",
					"INVALID_SEQUENCE",
					"INVALID_TRACE",
					"INVALID_JOURNAL",
					"INVALID_STEP",
					"EXPIRED",
					"MISMATCH",
					"UNCERTAIN",
					"INCOMPLETE",
				].includes(e.code),
			);
		else check(Number.isSafeInteger(e[field]));
	}
}
// Do not accept a reported verdict or a state snapshot. Derive both from the
// full sequence, consuming exactly one authenticated journal row per commit.
function reconstruct(dir, mode, entries, reading) {
	check(
		["INJECTED", "WALL"].includes(mode) &&
			Array.isArray(entries) &&
			entries[0]?.type === "ARM",
	);
	const db = journal(dir);
	check(db.events[0]?.sessionId === `clock-${mode}`);
	let state = initialStopMarketClock(),
		seq = 0;
	const events = [],
		compact = [];
	for (const entry of entries) {
		validateEnvelope(entry);
		// Cleanup can persist the relay's final STOP/FAIL after the clock has
		// already halted. No other trailing rows, especially after PASS, are valid.
		if (terminal(state)) {
			const cleanup = db.events[seq];
			check(entry === entries.at(-1) && entry.type === "COMMIT");
			if (state.status === "halted") check(cleanup?.type === "STOP");
			else
				check(
					state.status === "failed" &&
						cleanup?.type === "FAIL" &&
						cleanup.code ===
							(state.code === "INVALID_TRACE" ? "INVALID_JOURNAL" : state.code),
				);
		}
		let full = entry,
			small = entry;
		if (entry.type === "ARM" || entry.type === "COMMIT") {
			check((seq === 0) === (entry.type === "ARM"));
			const event = db.events[seq],
				payload = db.payloads[seq];
			check(event);
			const ref = { seq: ++seq, digest: hash(event) };
			check(same(entry.event, reading ? ref : event));
			fixture(dir, state.relay, event, payload);
			full = { ...entry, event };
			small = { ...entry, event: ref };
		}
		state = resolveStopMarketClock(state, full);
		events.push(full);
		compact.push(small);
	}
	check(seq === db.events.length && terminal(state) && terminal(db.state));
	if (state.status === "ended") {
		check(
			state.code === "PASS" &&
				db.state.code === "MATCH" &&
				db.state.status === "ended" &&
				same(state.relay, db.state),
		);
		check(
			state.observations === 120 &&
				state.publications === 2 &&
				db.events.at(-1)?.type === "VERIFIED",
		);
	}
	const { journalHash } = db;
	const body = { version, mode, journalHash, events: compact };
	const traceHash = hash(body);
	const text = JSON.stringify({ ...body, traceHash });
	check(Buffer.byteLength(text) <= limit);
	return { text, result: { mode, events, state, journalHash, traceHash } };
}

export function writeClockTrace(dir, mode, events) {
	try {
		directory(dir);
		const snapshot = JSON.parse(JSON.stringify(events));
		check(same(snapshot, events));
		const { text, result } = reconstruct(dir, mode, snapshot, false);
		writeFileSync(file(dir), text, { flag: "wx", mode: 0o600, flush: true });
		return { journalHash: result.journalHash, traceHash: result.traceHash };
	} catch {
		throw Error("INVALID_TRACE");
	}
}
export function readClockTrace(dir) {
	try {
		directory(dir);
		const path = file(dir),
			info = lstatSync(path);
		check(
			info.isFile() &&
				info.nlink === 1 &&
				(info.mode & 0o777) === 0o600 &&
				info.size > 0 &&
				info.size <= limit,
		);
		const raw = readFileSync(path);
		const { mode, events } = JSON.parse(raw.toString("utf8"));
		const { text, result } = reconstruct(dir, mode, events, true);
		check(raw.equals(Buffer.from(text)));
		return result;
	} catch {
		throw Error("INVALID_TRACE");
	}
}
