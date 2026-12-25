import { createHash } from "node:crypto";
import {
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
	initialStopMarketReplay,
	resolveStopMarketReplay,
} from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { openMarketReplay } from "./paper-stop-market-replay-store.mjs";

const slotAt = Date.UTC(2026, 11, 25, 12);
const now = slotAt + 65000;
const start = { type: "START", now };
const reserve = {
	type: "RESERVE",
	now,
	kind: "CANDLE",
	productId: ABC_PROTOCOL.products[0],
	slotAt,
};
const receipt = { ...reserve, type: "RESULT", ok: true };
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "market-replay-")),
		file = join(dir, "market.sqlite");
	const handles = [];
	onTestFinished(() => {
		for (const h of handles) h.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function open(readOnly = false) {
		const h = openMarketReplay(file, { readOnly });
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

it("creates exclusively, never inspects by creating a file and rejects aliases and sidecars", () => {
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
	symlinkSync(file, `${file}.alias`);
	expect(() => openMarketReplay(`${file}.alias`, { readOnly: true })).toThrow(
		"INVALID_JOURNAL",
	);
	linkSync(file, `${file}.hardlink`);
	expect(inspect).toThrow("INVALID_JOURNAL");
});

it("binds ordered events and model state to the persisted chain, detaching returned state and event objects", () => {
	const { file, create, inspect } = fixture();
	const writer = create();
	let state = initialStopMarketReplay();
	let digest = hash(["P2.1s-v1", state]);
	const events = [start, reserve, receipt, { type: "STOP", now }];
	const expected = events.map((event, index) => {
		const copy = structuredClone(event);
		const next = writer.append(copy);
		copy.now = 0;
		state = resolveStopMarketReplay(state, event);
		expect(next).toEqual(state);
		next.status = "modified";
		digest = hash([digest, index + 1, event, state]);
		return { seq: index + 1, event: JSON.stringify(event), digest };
	});
	expect(writer.read()).toEqual(state);
	writer.events()[0].now = 0;
	expect(writer.events()).toEqual(events);
	writer.close();
	const sql = new DatabaseSync(file, { readOnly: true });
	try {
		expect(
			sql.prepare("SELECT * FROM market_replay_log ORDER BY seq").all(),
		).toEqual(expected);
		expect(sql.prepare("SELECT * FROM market_replay_head").get()).toEqual({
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
	expect(reader.append).toBeUndefined();
});

it.each([
	[start],
	[start, reserve],
	[{ ...start, public: true }, reserve, receipt],
])("never resumes an incomplete session %#", (...events) => {
	const { file, dir, create, inspect } = fixture();
	const writer = create();
	for (const event of events) writer.append(event);
	const state = writer.read();
	writer.close();
	const bytes = readFileSync(file);
	const reader = inspect();
	const recovered = reader.read();
	expect(recovered).toEqual(
		resolveStopMarketReplay(state, { type: "RECOVER", now: state.lastAt }),
	);
	expect(recovered.status).toBe("halted");
	expect(reader.events()).toEqual(events);
	expect(reader.append).toBeUndefined();
	reader.close();
	expect(create).toThrow();
	expect(readFileSync(file).equals(bytes)).toBe(true);
	expect(readdirSync(dir)).toEqual(["market.sqlite"]);
});

it("rejects duplicate reservations, orphan responses, replayed receipts and out-of-order steps without mutation", () => {
	const { create } = fixture();
	const writer = create();
	writer.append(start);
	for (const e of [start, receipt, { type: "OBSERVATION_ENDED", now }])
		expect(() => writer.append(e)).toThrow("INVALID_JOURNAL");
	writer.append(reserve);
	expect(() => writer.append(reserve)).toThrow("INVALID_JOURNAL");
	writer.append(receipt);
	expect(() => writer.append(receipt)).toThrow("INVALID_JOURNAL");
	expect(writer.events()).toEqual([start, reserve, receipt]);
});

it("refuses early and duplicate grids, including a failure with a regressed clock", () => {
	const { create } = fixture();
	const writer = create();
	writer.append(start);
	const grid = { type: "GRID_VERIFIED", hash: hash("source"), now };
	expect(() => writer.append(grid)).toThrow("INVALID_JOURNAL");
	for (const productId of ABC_PROTOCOL.products) {
		writer.append({ ...reserve, productId });
		writer.append({ ...receipt, productId });
	}
	expect(writer.append(grid).status).toBe("computing");
	expect(() => writer.append(grid)).toThrow("INVALID_JOURNAL");
	expect(() =>
		writer.append({ type: "FAIL", code: "INVALID_JOURNAL", now: now - 1 }),
	).toThrow("INVALID_JOURNAL");
	expect(
		writer.events().filter((e) => e.type === "GRID_VERIFIED"),
	).toHaveLength(1);
});

it("rejects private extras, unsupported values and free-form failures without disclosing their contents", () => {
	const { create } = fixture();
	const writer = create();
	writer.append(start);
	for (const e of [
		null,
		{},
		{ ...reserve, raw: "sensitive" },
		{ ...reserve, slotAt: Infinity },
		{ type: "FAIL", code: "sensitive", now },
	])
		expect(() => writer.append(e)).toThrow(/^INVALID_JOURNAL$/);
	expect(writer.events()).toEqual([start]);
});

it.each([
	{ type: "STOP", now },
	{ type: "RATE_LIMIT", now },
	...[
		"INVALID_SOURCE",
		"INVALID_STEP",
		"INVALID_JOURNAL",
		"EXPIRED",
		"MISMATCH",
	].map((code) => ({ type: "FAIL", code, now })),
])(
	"persists terminal $type $code without reclassifying on inspection",
	(event) => {
		const { create, inspect } = fixture();
		const writer = create();
		writer.append(start);
		writer.append(reserve);
		const terminal = writer.append(event);
		expect(terminal.code).toBe(event.code ?? event.type);
		expect(() => writer.append(receipt)).toThrow("INVALID_JOURNAL");
		writer.close();
		expect(inspect().read()).toEqual(terminal);
	},
);

it("rolls back a blocked COMMIT and invalidates the writer before any reservation can escape", () => {
	const { file, create, inspect } = fixture();
	const writer = create();
	writer.append(start);
	const blocker = new DatabaseSync(file, { readOnly: true });
	try {
		blocker.exec("BEGIN; SELECT * FROM market_replay_head");
		expect(() => writer.append(reserve)).toThrow(/^INVALID_JOURNAL$/);
	} finally {
		blocker.close();
	}
	expect(() => writer.append(reserve)).toThrow("INVALID_JOURNAL");
	expect(inspect().events()).toEqual([start]);
});

it.each([
	["gap", "DELETE FROM market_replay_log WHERE seq=1"],
	["tail", "DELETE FROM market_replay_log WHERE seq=2"],
	[
		"event",
		`UPDATE market_replay_log SET event='{"type":"STOP","now":${now}}' WHERE seq=2`,
	],
	["undecodable", "UPDATE market_replay_log SET event='sensitive'"],
	["NUL", "UPDATE market_replay_log SET event=event||char(0)||'sensitive'"],
	["digest", "UPDATE market_replay_log SET digest='other' WHERE seq=1"],
	["state", "UPDATE market_replay_head SET state='{}'"],
	["tip", "UPDATE market_replay_head SET digest='other'"],
	["schema", "CREATE TABLE unexpected(id INTEGER)"],
])("rejects external %s corruption both live and on cold replay", (_, sql) => {
	const { file, create, inspect } = fixture();
	const writer = create();
	writer.append(start);
	writer.append(reserve);
	change(file, sql);
	expect(() => writer.append(receipt)).toThrow(/^INVALID_JOURNAL$/);
	expect(inspect).toThrow(/^INVALID_JOURNAL$/);
});
