import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_PROTOCOL,
	initialStopMarketWindow,
	resolveStopMarketWindow,
} from "@dodash/models";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	onTestFinished,
} from "vitest";
import { settleMarketWindow } from "../../../packages/backtest/src/depth-settlement.ts";
import {
	advanceMarketWindow,
	computeMarketWindow,
	marketWindowNextHash,
} from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";
import { openMarketWindow } from "./paper-stop-market-window-store.mjs";

const closeAt = Date.UTC(2026, 11, 26, 12),
	now = closeAt + 60000;
const start = { type: "START", now };
const reserve = {
	type: "RESERVE",
	now,
	revision: 12,
	productId: ABC_PROTOCOL.products[0],
};
const result = { ...reserve, type: "RESULT", ok: true };
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const responses = windowCandles(now, 12);
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "market-window-")),
		file = join(dir, "market.sqlite");
	const handles = [];
	onTestFinished(() => {
		for (const h of handles) h.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function open(readOnly = false) {
		const h = openMarketWindow(file, { readOnly });
		handles.push(h);
		return h;
	}
	return { file, dir, create: () => open(), inspect: () => open(true) };
}
function change(file, sql) {
	const db = new DatabaseSync(file);
	try {
		db.exec(sql);
	} finally {
		db.close();
	}
}

it("creates exclusively and refuses aliases, non-private permissions and orphan sidecars", () => {
	const { file, create, inspect } = fixture();
	expect(inspect).toThrow("INVALID_JOURNAL");
	expect(existsSync(file)).toBe(false);
	for (const suffix of ["-journal", "-wal", "-shm"]) {
		writeFileSync(file + suffix, "other");
		expect(create).toThrow("INVALID_JOURNAL");
		expect(existsSync(file)).toBe(false);
		rmSync(file + suffix);
	}
	const writer = create();
	expect(statSync(file).mode & 0o077).toBe(0);
	expect(create).toThrow("INVALID_JOURNAL");
	writer.close();
	expect(create).toThrow("INVALID_JOURNAL");
	chmodSync(file, 0o644);
	expect(inspect).toThrow();
	chmodSync(file, 0o600);
	symlinkSync(file, `${file}.alias`);
	expect(() => openMarketWindow(`${file}.alias`, { readOnly: true })).toThrow(
		"INVALID_JOURNAL",
	);
	linkSync(file, `${file}.hardlink`);
	expect(inspect).toThrow("INVALID_JOURNAL");
});

it("binds events, detached candle payloads and model state to the persisted chain", () => {
	const { file, create, inspect } = fixture();
	const writer = create();
	let state = initialStopMarketWindow();
	let digest = hash(["P2.1u-v1", state]);
	const events = [start, reserve, result, { type: "STOP", now }];
	const payloads = [null, null, responses[0], null];
	const expected = events.map((event, index) => {
		const payload = payloads[index],
			copy = JSON.parse(JSON.stringify(payload));
		const next = writer.append(event, copy);
		if (copy) copy.length = 0;
		state = resolveStopMarketWindow(state, event);
		expect(next).toEqual(state);
		next.status = "modified";
		digest = hash([digest, index + 1, event, payload, state]);
		return {
			seq: index + 1,
			event: JSON.stringify(event),
			payload: JSON.stringify(payload),
			digest,
		};
	});
	expect(writer.read()).toEqual(state);
	writer.events()[0].now = 0;
	writer.payloads()[2].length = 0;
	expect(writer.events()).toEqual(events);
	expect(writer.payloads()).toEqual(payloads);
	writer.close();
	const sql = new DatabaseSync(file, { readOnly: true });
	try {
		expect(
			sql.prepare("SELECT * FROM market_window_log ORDER BY seq").all(),
		).toEqual(expected);
		expect(sql.prepare("SELECT * FROM market_window_head").get()).toEqual({
			singleton: 1,
			seq: events.length,
			state: JSON.stringify(state),
			digest,
		});
	} finally {
		sql.close();
	}
	const reader = inspect();
	expect(reader.read()).toEqual(state);
	expect(reader.events()).toEqual(events);
	expect(reader.payloads()).toEqual(payloads);
	expect(reader.append).toBeUndefined();
});

it("projects uncertain candles as halted without writes, transport resume or a synthetic result", () => {
	const { file, dir, create, inspect } = fixture();
	const writer = create();
	writer.append(start);
	writer.append(reserve);
	writer.close();
	const bytes = readFileSync(file);
	const reader = inspect();
	expect(reader.read()).toMatchObject({ status: "halted", code: "UNCERTAIN" });
	expect(reader.events()).toEqual([start, reserve]);
	expect(reader.payloads()).toEqual([null, null]);
	expect(reader.append).toBeUndefined();
	reader.close();
	expect(create).toThrow();
	expect(readFileSync(file).equals(bytes)).toBe(true);
	expect(readdirSync(dir)).toEqual(["market.sqlite"]);
});

it("rejects duplicate or orphan events and wrongly attached payloads without disclosing errors", () => {
	const { create } = fixture();
	const writer = create();
	writer.append(start);
	for (const [event, data] of [
		[start],
		[result, responses[0]],
		[reserve, {}],
		[null],
		[{ ...reserve, extra: "sensitive" }],
		[{ type: "FAIL", code: "sensitive", now }],
	])
		expect(() => writer.append(event, data)).toThrow(/^INVALID_JOURNAL$/);
	writer.append(reserve);
	for (const [event, data] of [
		[reserve],
		[result],
		[result, {}],
		[result, [Infinity]],
		[{ ...result, ok: false }, []],
	])
		expect(() => writer.append(event, data)).toThrow(/^INVALID_JOURNAL$/);
	writer.append(result, responses[0]);
	expect(() => writer.append(result, responses[0])).toThrow("INVALID_JOURNAL");
	expect(writer.events()).toEqual([start, reserve, result]);
});

it.each([
	{ type: "STOP", now },
	{ type: "RATE_LIMIT", now },
	{ type: "FAIL", code: "INVALID_JOURNAL", now },
])(
	"preserves $type with reservations and rejects any later result",
	(event) => {
		const { create, inspect } = fixture();
		const writer = create();
		writer.append(start);
		writer.append(reserve);
		const terminal = writer.append(event);
		expect(terminal.code).toBe(event.code ?? event.type);
		expect(() => writer.append(result, responses[0])).toThrow(
			"INVALID_JOURNAL",
		);
		writer.close();
		expect(inspect().read()).toEqual(terminal);
	},
);

it.each([
	["gap", "DELETE FROM market_window_log WHERE seq=1"],
	["tail", "DELETE FROM market_window_log WHERE seq=3"],
	["event", "UPDATE market_window_log SET event='sensitive'"],
	["NUL", "UPDATE market_window_log SET event=event||char(0)||'sensitive'"],
	["payload", "UPDATE market_window_log SET payload='[]' WHERE seq=3"],
	["digest", "UPDATE market_window_log SET digest='other' WHERE seq=1"],
	["state", "UPDATE market_window_head SET state='{}'"],
	["tip", "UPDATE market_window_head SET digest='other'"],
	["schema", "CREATE TABLE unexpected(id INTEGER)"],
])("rejects external %s corruption both live and on cold replay", (_, sql) => {
	const { file, create, inspect } = fixture();
	const writer = create();
	writer.append(start);
	writer.append(reserve);
	writer.append(result, responses[0]);
	change(file, sql);
	expect(() => writer.append({ type: "STOP", now })).toThrow(
		/^INVALID_JOURNAL$/,
	);
	expect(inspect).toThrow(/^INVALID_JOURNAL$/);
});

function candles(writer, revision, rows, at) {
	for (const [index, productId] of ABC_PROTOCOL.products.entries()) {
		const key = { productId, revision, now: at };
		writer.append({ type: "RESERVE", ...key });
		writer.append({ type: "RESULT", ...key, ok: true }, rows[index]);
	}
}

describe("P2.1u V2: offline native SOL stop", () => {
	let root, publication;
	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), "window-engine-"));
		const { sourceHash, step, traceHash, checkpointHash, bookHash } =
			await computeMarketWindow(now, responses, root);
		publication = {
			sourceHash,
			event: {
				type: "PUBLISHED",
				now: now + 1000,
				book: step.book,
				hash: bookHash,
				traceHash,
				checkpointHash,
			},
		};
	}, 180000);
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const productId = "SOL-USD";
	function observe(writer) {
		writer.append(start);
		candles(writer, 12, responses, now);
		writer.append({ type: "GRID_VERIFIED", now, hash: publication.sourceHash });
		const { firstSlotAt: slotAt } = writer.append(publication.event);
		writer.append({ type: "RESERVE_L2", now: slotAt, productId, slotAt });
		return slotAt;
	}
	async function price(writer) {
		const slotAt = observe(writer),
			at = slotAt + 90;
		const level = (price) => [{ px: String(price), sz: "1000000", n: 1 }];
		const stop =
			publication.event.book.pockets[productId].protection.stopLossPrice;
		const raw = {
			coin: "SOL",
			time: slotAt + 10,
			levels: [level(stop * 0.99), level(stop)],
		};
		const quote = {
			type: "BOOK",
			raw,
			productId,
			slotAt,
			sentAt: slotAt,
			receivedAt: at,
			now: at,
		};
		expect(() => writer.append(quote, raw)).toThrow("INVALID_JOURNAL");
		writer.append(quote);
		writer.append({ type: "SEAL", now: at });
		const { book, fills } = await settleMarketWindow(writer.events());
		expect(fills).toHaveLength(1);
		return {
			book,
			event: { type: "SETTLED", now: at, hash: hash(book), fills },
		};
	}
	it("inspects an interrupted L2 request as UNCERTAIN without replaying it", () => {
		const { create, inspect } = fixture();
		const writer = create();
		observe(writer);
		writer.close();
		const reader = inspect();
		expect(reader.read()).toMatchObject({
			status: "halted",
			code: "UNCERTAIN",
			l2: 1,
		});
		expect(reader.events().at(-1).type).toBe("RESERVE_L2");
	});
	it("commits exactly one exit, binds both hashes, and restores the complete step 13", async () => {
		const { create, inspect, file } = fixture();
		const writer = create();
		const { book, event } = await price(writer);
		const forged = {
			...book,
			equity: { ...book.equity, [productId]: book.equity[productId] + 1 },
		};
		expect(() => writer.append(event, forged)).toThrow("INVALID_JOURNAL");
		expect(() =>
			writer.append({ ...event, hash: hash(forged) }, forged),
		).toThrow("INVALID_JOURNAL");
		expect(writer.append(event, book).status).toBe("waiting");
		expect(() => writer.append(event, book)).toThrow("INVALID_JOURNAL");
		const prefix = writer.events(),
			next = windowCandles(now, 13),
			at = closeAt + 360000;
		candles(writer, 13, next, at);
		writer.append({
			type: "NEXT_GRID_VERIFIED",
			hash: marketWindowNextHash(root, next),
			now: at,
		});
		const { step, bookHash } = await advanceMarketWindow(root, prefix, next);
		const advanced = { type: "ADVANCED", hash: bookHash, now: at + 1000 };
		expect(() => writer.append(advanced, { ...step, decisions: [] })).toThrow(
			"INVALID_JOURNAL",
		);
		expect(writer.append(advanced, step).status).toBe("verifying");
		expect(inspect().read().status).toBe("verifying");
		expect(() =>
			writer.append({ type: "VERIFIED", hash: "sensitive", now: at + 2000 }),
		).toThrow(/^INVALID_JOURNAL$/);
		const ended = writer.append({
			type: "VERIFIED",
			hash: bookHash,
			now: at + 2000,
		});
		writer.close();
		const reader = inspect();
		expect(reader.read()).toEqual(ended);
		expect(ended.code).toBe("MATCH");
		const payloads = reader.payloads();
		expect(payloads[prefix.length - 1]).toEqual(book);
		expect(payloads.at(-2)).toEqual(step);
		const sql = new DatabaseSync(file, { readOnly: true });
		try {
			expect(sql.prepare("SELECT * FROM market_window_exit").all()).toEqual([
				{
					productId,
					enteredAt: publication.event.book.pockets[productId].enteredAt,
					seq: prefix.length,
					fill: JSON.stringify(event.fills[0]),
				},
			]);
		} finally {
			sql.close();
		}
	}, 180000);
	it("allows a closed EXPIRED failure instead of persisting an unaccepted sale after the deadline", async () => {
		const { create, inspect } = fixture();
		const writer = create();
		const { event, book } = await price(writer);
		const deadline = closeAt + 410000;
		expect(() => writer.append({ ...event, now: deadline }, book)).toThrow(
			/^EXPIRED$/,
		);
		writer.append({ type: "FAIL", code: "EXPIRED", now: deadline });
		writer.close();
		const reader = inspect();
		expect(reader.read()).toMatchObject({
			status: "failed",
			code: "EXPIRED",
			fills: [],
		});
		expect(reader.events().some((e) => e.type === "SETTLED")).toBe(false);
	});
	it("rolls back both SETTLED and the unique sale on a blocked commit", async () => {
		const { file, create, inspect } = fixture();
		const writer = create();
		const { book, event } = await price(writer);
		const blocker = new DatabaseSync(file, { readOnly: true });
		try {
			blocker.exec("BEGIN;SELECT * FROM market_window_head");
			expect(() => writer.append(event, book)).toThrow(/^INVALID_JOURNAL$/);
		} finally {
			blocker.close();
		}
		expect(() => writer.append(event, book)).toThrow(/^INVALID_JOURNAL$/);
		expect(inspect().events().at(-1).type).toBe("SEAL");
	});
	it.each([
		"DELETE FROM market_window_exit",
		"UPDATE market_window_exit SET fill='{}'",
		"UPDATE market_window_exit SET enteredAt=enteredAt+1",
		"UPDATE market_window_log SET payload='null' WHERE json_extract(event,'$.type')='SETTLED'",
	])("rejects altered settlement evidence %s", async (sql) => {
		const { create, inspect, file } = fixture();
		const writer = create();
		const { book, event } = await price(writer);
		writer.append(event, book);
		writer.close();
		change(file, sql);
		expect(inspect).toThrow(/^INVALID_JOURNAL$/);
	});
});
