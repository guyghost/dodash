import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { marketRelayPublication } from "@dodash/models";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import {
	computeRelayCandidate,
	relayFill,
} from "./paper-stop-market-relay-engine.mjs";
import {
	relayDigest as hash,
	relayConnector,
	relayQuote,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const dir = mkdtempSync(join(tmpdir(), "relay-sqlite-"));
let source,
	reserve,
	sale,
	file,
	writer,
	index = 0;
const inspect = () => openMarketRelay(file, { readOnly: true });
function resume() {
	writer.close();
	writer = openMarketRelay(file, { resume: true });
	return writer.read();
}
function sql(fn) {
	const db = new DatabaseSync(file);
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
const connector = relayConnector("control", 13);
const begin = {
	type: "BEGIN",
	now: T + 360000,
	connectorHash: hash(connector),
};
function sell() {
	writer.append(source);
	writer.append(reserve);
	return writer.append(sale);
}
beforeAll(async () => {
	const { bookHash, ...prefix } = await computeMarketWindow(
		T + 60000,
		windowCandles(T + 60000, 12),
		dir,
	);
	source = {
		type: "START",
		sessionId: "private",
		now: T + 73205,
		hash: bookHash,
		...prefix,
	};
	const setup = openMarketRelay(join(dir, "fixture"));
	try {
		const {
			nextAt: slotAt,
			observer,
			revision,
			generation,
		} = setup.append(source);
		const { position } = observer;
		const key = {
			slotAt,
			enteredAt: position.enteredAt,
			productId: position.productId,
			revision,
			generation,
			parentHash: bookHash,
		};
		reserve = { type: "RESERVE", now: slotAt, ...key };
		const state = setup.append(reserve);
		const raw = {
			...relayQuote("maintain", T + 365000, position),
			time: slotAt + 30,
		};
		const quote = {
			type: "BOOK",
			now: slotAt + 50,
			...key,
			raw,
			sentAt: slotAt + 5,
			receivedAt: slotAt + 50,
		};
		sale = { ...quote, fill: await relayFill(state, quote) };
	} finally {
		setup.close();
	}
}, 180000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
	file = join(dir, `${++index}.sqlite`);
	writer = openMarketRelay(file);
});
afterEach(() => writer.close());
it("replays a committed sale, then a durable result, then its publication without repeating work", async () => {
	const sold = sell();
	expect(sold.code).toBe("SOLD");
	expect(resume()).toEqual(sold);
	expect(writer.append(sale)).toEqual(sold);
	expect(
		sql((db) => db.prepare("SELECT count(*) n FROM market_relay_exit").get().n),
	).toBe(1);
	const { token } = writer.append(begin, connector);
	const step = await computeRelayCandidate(writer.events(), connector);
	const result = {
		type: "RESULT",
		now: T + 363000,
		token,
		step,
		hash: hash(step),
	};
	expect(() => writer.append({ ...result, hash: source.hash })).toThrow(
		"INVALID_JOURNAL",
	);
	const ready = writer.append(result);
	expect(ready.status).toBe("ready");
	expect(resume()).toEqual(ready);
	const book = marketRelayPublication(ready);
	const publish = {
		type: "PUBLISH",
		now: T + 369264,
		token,
		book,
		hash: hash(book),
	};
	expect(() => writer.append({ ...publish, hash: source.hash })).toThrow(
		"INVALID_JOURNAL",
	);
	const published = writer.append(publish);
	expect(published.revision).toBe(13);
	expect(resume()).toEqual(published);
	expect(writer.append(result)).toEqual(published);
	expect(writer.events()).toEqual([
		source,
		reserve,
		sale,
		begin,
		result,
		publish,
	]);
	expect(writer.payloads()).toEqual([null, null, null, connector, null, null]);
}, 120000);
it.each(["RESERVE", "BEGIN"])(
	"inspects without mutation and recovers unresolved %s exactly once",
	(type) => {
		writer.append(source);
		writer.append(reserve);
		if (type === "BEGIN") {
			writer.append(sale);
			writer.append(begin, connector);
		}
		const state = writer.read();
		writer.close();
		const bytes = readFileSync(file);
		const reader = inspect();
		try {
			expect(reader.read()).toEqual(state);
			expect(() => reader.append(source)).toThrow("INVALID_JOURNAL");
		} finally {
			reader.close();
		}
		expect(readFileSync(file).equals(bytes)).toBe(true);
		const halted = resume();
		expect(halted).toMatchObject({ status: "halted", code: "UNCERTAIN" });
		expect(resume()).toEqual(halted);
		expect(writer.events().filter((e) => e.type === "RECOVER")).toEqual([
			{ type: "RECOVER", now: state.lastAt },
		]);
		expect(() => writer.append({ type: "STOP", now: state.lastAt })).toThrow(
			"INVALID_JOURNAL",
		);
	},
);
it("refuses stale writers, divergent duplicates and reuse of a consumed reservation", () => {
	writer.append(source);
	const rival = openMarketRelay(file, { resume: true });
	try {
		writer.append(reserve);
		expect(() => rival.append({ type: "STOP", now: reserve.now })).toThrow(
			"INVALID_JOURNAL",
		);
	} finally {
		rival.close();
	}
	const sold = writer.append(sale);
	expect(writer.append(reserve)).toEqual(sold);
	expect(() => writer.append({ ...sale, now: sale.now + 1 })).toThrow(
		"INVALID_JOURNAL",
	);
	expect(() =>
		writer.append({ ...reserve, type: "MISS", now: sale.now }),
	).toThrow("INVALID_JOURNAL");
	expect(resume()).toEqual(sold);
});
it("rolls back log, state and sale together on failed COMMIT", () => {
	writer.append(source);
	const before = writer.append(reserve);
	sql((db) => {
		db.exec("BEGIN;SELECT * FROM market_relay_head");
		expect(() => writer.append(sale)).toThrow("INVALID_JOURNAL");
		db.exec("ROLLBACK");
		expect(db.prepare("SELECT seq FROM market_relay_head").get().seq).toBe(2);
		for (const table of ["market_relay_log", "market_relay_exit"])
			expect(
				db.prepare(`SELECT count(*) n FROM ${table} WHERE seq=3`).get().n,
			).toBe(0);
	});
	expect(writer.read()).toEqual(before);
	expect(writer.append(sale).code).toBe("SOLD");
});
it("refuses extra fields, false recovery, invalid errors and terminal reset", () => {
	expect(() => writer.append({ ...source, metadata: "extra" })).toThrow(
		"INVALID_JOURNAL",
	);
	writer.append(source);
	const now = source.now;
	expect(() => writer.append({ type: "RECOVER", now })).toThrow(
		"INVALID_JOURNAL",
	);
	expect(() => writer.append({ type: "FAIL", now, code: "arbitrary" })).toThrow(
		"INVALID_JOURNAL",
	);
	const failed = writer.append({ type: "FAIL", now, code: "INVALID_JOURNAL" });
	expect(failed.status).toBe("failed");
	expect(resume()).toEqual(failed);
	expect(() => writer.append({ type: "RESET", now })).toThrow(
		"INVALID_JOURNAL",
	);
});
it("rejects altered proofs or payloads and returns detached copies", () => {
	expect(() => writer.append({ ...source, hash: "0".repeat(64) })).toThrow(
		"INVALID_JOURNAL",
	);
	expect(() => writer.append(source, [])).toThrow("INVALID_JOURNAL");
	sell();
	expect(() => writer.append(begin, connector.slice(1))).toThrow(
		"INVALID_JOURNAL",
	);
	expect(() => writer.append(begin, connector.toReversed())).toThrow(
		"INVALID_JOURNAL",
	);
	writer.append(begin, connector);
	writer.events()[0].hash = "";
	writer.payloads()[3].pop();
	writer.read().book.revision = 0;
	expect(writer.events()[0].hash).toBe(source.hash);
	expect(writer.payloads()[3]).toEqual(connector);
	expect(writer.read().revision).toBe(12);
});
it.each([
	"UPDATE market_relay_log SET eventKey='wrong' WHERE seq=1",
	"UPDATE market_relay_log SET digest=digest||char(0) WHERE seq=2",
	"UPDATE market_relay_log SET event=json_set(event,'$.now',1) WHERE seq=3",
	"UPDATE market_relay_log SET payload='null' WHERE seq=4",
	"DELETE FROM market_relay_log WHERE seq=2",
	"DELETE FROM market_relay_exit",
	"UPDATE market_relay_exit SET fill='{}'",
	"UPDATE market_relay_head SET state='{}'",
	"UPDATE market_relay_head SET seq=seq-1",
	"UPDATE market_relay_head SET digest='0'",
	"CREATE TABLE foreign_table(k TEXT)",
])("rejects corrupt evidence on inspection and resume: %s", (statement) => {
	sell();
	writer.append(begin, connector);
	writer.close();
	sql((db) => db.exec(statement));
	expect(inspect).toThrow("INVALID_JOURNAL");
	expect(resume).toThrow("INVALID_JOURNAL");
});
it("rejects file reuse, auxiliary files, symlinks, public permissions and trailing bytes", () => {
	writer.close();
	expect(() => openMarketRelay(file)).toThrow("INVALID_JOURNAL");
	symlinkSync(file, `${file}.link`);
	expect(() => openMarketRelay(`${file}.link`, { resume: true })).toThrow(
		"INVALID_JOURNAL",
	);
	writeFileSync(`${file}-wal`, "");
	expect(inspect).toThrow("INVALID_JOURNAL");
	rmSync(`${file}-wal`);
	chmodSync(file, 0o644);
	expect(inspect).toThrow("INVALID_JOURNAL");
	chmodSync(file, 0o600);
	writeFileSync(file, "x", { flag: "a" });
	expect(inspect).toThrow("INVALID_JOURNAL");
});
