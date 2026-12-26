import {
	chmodSync,
	cpSync,
	linkSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { marketClockQuote } from "./paper-stop-market-clock-fixture.mjs";
import {
	readClockTrace,
	writeClockTrace,
} from "./paper-stop-market-clock-trace.mjs";
import {
	relayDigest as hash,
	relayConnector,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "clock-proof-"));
let source, dir, file, db;
beforeAll(async () => {
	const { bookHash, ...prefix } = await computeMarketWindow(
		T + 60000,
		windowCandles(T + 60000, 12),
		root,
	);
	source = {
		type: "START",
		now: T + 73205,
		sessionId: "clock-INJECTED",
		hash: bookHash,
		...prefix,
	};
}, 180000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "clock-trace-"));
	cpSync(root, dir, { recursive: true });
	file = join(dir, "clock-trace.json");
	db = join(dir, "relay.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const stamp = (type, now) => ({ type, now, civil: now });
function sample({
	tamper = false,
	connector = null,
	mirror = false,
	start = source,
} = {}) {
	const store = openMarketRelay(db),
		events = [];
	function commit(event, payload = null) {
		const state = store.append(event, payload);
		events.push({
			...stamp(event.type === "START" ? "ARM" : "COMMIT", event.now),
			event,
		});
		return state;
	}
	try {
		let state = commit(start);
		do {
			const {
				nextAt: slotAt,
				revision,
				generation,
				hash: parentHash,
				observer: { position },
			} = state;
			const { enteredAt, productId } = position;
			const key = {
				slotAt,
				enteredAt,
				productId,
				revision,
				generation,
				parentHash,
			};
			events.push(stamp("WAKE", slotAt));
			commit({ type: "RESERVE", now: slotAt, ...key });
			const sentAt = slotAt + 1,
				receivedAt = slotAt + 2;
			const raw = marketClockQuote(slotAt, position, sentAt);
			if (tamper) raw.levels[1][0].sz = "21";
			state = commit({
				type: "BOOK",
				now: receivedAt,
				...key,
				sentAt,
				receivedAt,
				raw,
				fill: null,
			});
		} while (connector && state.nextAt < T + 360000);
		if (connector) {
			events.push(stamp("WAKE", T + 360000));
			state = commit(
				{ type: "BEGIN", now: T + 360000, connectorHash: hash(connector) },
				connector,
			);
		}
		const now = state.lastAt + 1;
		if (mirror) events.push({ ...stamp("FAIL", now), code: "UNCERTAIN" });
		commit({ type: "STOP", now });
		return events;
	} finally {
		store.close();
	}
}
const write = (events) => writeClockTrace(dir, "INJECTED", events);
const read = () => readClockTrace(dir);
const invalid = (fn) => expect(fn).toThrow(/^INVALID_TRACE$/);
function forge(change) {
	const body = JSON.parse(readFileSync(file, "utf8"));
	delete body.traceHash;
	change(body);
	writeFileSync(file, JSON.stringify({ ...body, traceHash: hash(body) }));
}
it("binds every durable row and returns a derived halt, never raw books on disk or a claimed PASS", () => {
	const events = sample(),
		prior = readFileSync(db);
	const result = write(events);
	expect(statSync(file).mode & 0o777).toBe(0o600);
	const raw = readFileSync(file, "utf8");
	expect(raw).not.toMatch(/candles|pockets|levels|sessionId|PASS/);
	const rows = events.flatMap((e) => (e.event ? [e.event] : []));
	expect(result.journalHash).toBe(hash([rows, rows.map(() => null)]));
	expect(
		JSON.parse(raw)
			.events.filter((e) => e.event)
			.map((e) => e.event),
	).toEqual(rows.map((e, i) => ({ seq: i + 1, digest: hash(e) })));
	const proof = read();
	expect(proof.events).toEqual(events);
	expect(proof).toMatchObject({
		...result,
		mode: "INJECTED",
		state: { status: "halted", code: "STOP", observations: 1 },
	});
	invalid(() => write(events));
	expect(readFileSync(db).equals(prior)).toBe(true);
});
it("preserves the original clock failure through a single terminal cleanup commit", () => {
	const events = sample({ mirror: true });
	write(events);
	expect(read().state.code).toBe("UNCERTAIN");
	forge((b) => b.events.push(stamp("STOP", T + 76000)));
	invalid(read);
});
it("refuses a rehashed clock failure whose durable mirror is STOP instead of FAIL", () => {
	write(sample({ mirror: true }));
	forge((body) => {
		body.events.at(-2).code = "INVALID_SEQUENCE";
	});
	invalid(read);
});
it("does not certify a journal abandoned without durable termination", () => {
	const store = openMarketRelay(db);
	try {
		store.append(source);
	} finally {
		store.close();
	}
	invalid(() =>
		write([
			{ ...stamp("ARM", source.now), event: source },
			stamp("STOP", source.now),
		]),
	);
});
it("refuses another mode, omitted records, a divergent in-memory event and extra metadata before creating a trace", () => {
	const events = sample();
	invalid(() => writeClockTrace(dir, "WALL", events));
	invalid(() => write(events.slice(0, -1)));
	invalid(() => write([...events, stamp("STOP", T + 76000)]));
	const altered = structuredClone(events);
	altered[2].event.slotAt++;
	invalid(() => write(altered));
	invalid(() =>
		write([{ ...events[0], diagnostic: "extra" }, ...events.slice(1)]),
	);
	write(events);
});
it.each(["mode", "index", "digest", "root", "type", "claim", "truncated"])(
	"rejects rehashed %s substitution against an unchanged journal",
	(field) => {
		write(sample());
		forge((body) => {
			switch (field) {
				case "mode":
					body.mode = "WALL";
					break;
				case "index":
					body.events[2].event.seq = 1;
					break;
				case "digest":
					body.events[2].event.digest = body.events[0].event.digest;
					break;
				case "root":
					body.journalHash = "0".repeat(64);
					break;
				case "type":
					body.events[2].type = "ARM";
					break;
				case "claim":
					body.state = { code: "PASS" };
					break;
				case "truncated":
					body.events.pop();
					break;
			}
		});
		invalid(read);
	},
);
it("rejects a valid relay quote with substituted depth", () =>
	invalid(() => write(sample({ tamper: true }))));
it("rejects a valid session declaring a different prefix proof", () =>
	invalid(() =>
		write(sample({ start: { ...source, traceHash: "f".repeat(64) } })),
	));
it.each(["control", "native"])(
	"requires the exact control connector, not merely a matching hash (%s)",
	(name) => {
		const connector = relayConnector(name, 13);
		const events = sample({ connector });
		if (name === "native") invalid(() => write(events));
		else {
			write(events);
			expect(read().events).toEqual(events);
		}
	},
	30000,
);
it("checks source evidence and the SQLite chain again on read", () => {
	write(sample());
	const prefix = join(dir, "engine-12.json"),
		bytes = readFileSync(prefix);
	writeFileSync(prefix, "{}");
	invalid(read);
	writeFileSync(prefix, bytes);
	const client = new DatabaseSync(db);
	try {
		client.exec("UPDATE market_relay_log SET digest='0' WHERE seq=1");
	} finally {
		client.close();
	}
	invalid(read);
});
it("refuses public paths, aliases and noncanonical bytes", () => {
	write(sample());
	chmodSync(dir, 0o755);
	invalid(read);
	chmodSync(dir, 0o700);
	chmodSync(file, 0o644);
	invalid(read);
	chmodSync(file, 0o600);
	const other = `${file}.copy`;
	linkSync(file, other);
	invalid(read);
	rmSync(file);
	symlinkSync(other, file);
	invalid(read);
	rmSync(file);
	writeFileSync(file, `${readFileSync(other, "utf8")}\n`, { mode: 0o600 });
	invalid(read);
});
