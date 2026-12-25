import {
	cpSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { openStopPortfolio } from "./portfolio-store.mjs";
import { createSettlementFixture } from "./settlement-fixture.mjs";
import {
	expectedPortfolioState,
	readSettlementSource,
} from "./settlement-source.mjs";

let root, source, fixture;
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "settlement-source-"));
	source = join(root, "source");
	fixture = createSettlementFixture(root);
}, 300000);
afterAll(() => {
	if (root) rmSync(root, { recursive: true, force: true });
});
function copy() {
	const dir = mkdtempSync(join(root, "copy-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	cpSync(source, dir, { recursive: true });
	return dir;
}
function change(dir, fn) {
	const db = new DatabaseSync(join(dir, "portfolio.sqlite"));
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
function bytes(dir) {
	return Object.fromEntries(
		readdirSync(dir).map((name) => [name, readFileSync(join(dir, name))]),
	);
}
function rejected(dir) {
	const before = bytes(dir);
	expect(() => readSettlementSource(dir)).toThrow("INVALID_SETTLEMENT_SOURCE");
	expect(same(bytes(dir), before)).toBe(true);
}
it("V3: replays five terminal decisions without changing the source or adding sidecars", () => {
	const before = bytes(source);
	const { raw15, raw16, scenarios } = readSettlementSource(source);
	expect(same(bytes(source), before)).toBe(true);
	expect({ raw15, raw16, scenarios }).toEqual(fixture);
	expect(Object.keys(scenarios)).toEqual([
		"control",
		"eth",
		"xrp",
		"both",
		"shallow",
	]);
	expect(Object.values(scenarios).map((s) => s.status)).toEqual([
		"accepted",
		"reconcileRequired",
		"reconcileRequired",
		"reconcileRequired",
		"halted",
	]);
	expect(
		Object.values(scenarios).map((s) => s.exits.map((e) => e.productId)),
	).toEqual([
		[],
		["ETH-USD"],
		["XRP-USD"],
		["ETH-USD", "XRP-USD"],
		["XRP-USD"],
	]);
	for (const [id, state] of Object.entries(scenarios))
		expect(expectedPortfolioState(id, raw15, raw16)).toEqual(state);
	expect(() => expectedPortfolioState("other", raw15, raw16)).toThrow();
	expect(() => expectedPortfolioState("both", raw16, raw15)).toThrow();
});
it.each([
	"UPDATE portfolio_head SET digest='other' WHERE id='both'",
	"UPDATE portfolio_head SET state=state||char(0)||'x' WHERE id='shallow'",
	"UPDATE portfolio_head SET seq=4 WHERE id='eth'",
	"INSERT INTO portfolio_head VALUES ('other',0,'{}','')",
	"UPDATE portfolio_journal SET state='{}' WHERE id='xrp' AND seq=2",
	"UPDATE portfolio_journal SET eventKey='bad' WHERE id='control' AND seq=1",
	"UPDATE portfolio_journal SET event=event||' ' WHERE id='both' AND seq=5",
	"DELETE FROM portfolio_journal WHERE id='control' AND seq=3",
	"UPDATE portfolio_exit SET enteredAt=enteredAt+1 WHERE id='shallow'",
	"UPDATE portfolio_exit SET seq=1 WHERE id='xrp'",
	"UPDATE portfolio_exit SET exit='{}' WHERE id='eth'",
	"DELETE FROM portfolio_exit WHERE id='both'",
	"CREATE TABLE substitute(id TEXT)",
])("V3: rejects damaged evidence: %s", (sql) => {
	const dir = copy();
	change(dir, (db) => db.exec(sql));
	rejected(dir);
});
it("V3: even a valid re-chained alternative delivery is not the expected scenario", () => {
	const dir = copy();
	const events = change(dir, (db) => {
		const rows = db
			.prepare(
				"SELECT event FROM portfolio_journal WHERE id='control' ORDER BY seq",
			)
			.all();
		db.exec(
			"DELETE FROM portfolio_journal WHERE id='control';DELETE FROM portfolio_head WHERE id='control'",
		);
		return rows.map((row) => JSON.parse(row.event));
	});
	events.at(-1).publishedAt++;
	const store = openStopPortfolio(join(dir, "portfolio.sqlite"), "control");
	try {
		for (const [i, event] of events.entries())
			expect(store.append(i, event)).toBe("APPLIED");
		expect(store.read().state.status).toBe("accepted");
	} finally {
		store.close();
	}
	rejected(dir);
});
it.each([15, 16])(
	"V3: rejects a changed pocket in raw revision %i",
	(revision) => {
		const dir = copy(),
			path = join(dir, `${revision}.json`),
			data = JSON.parse(readFileSync(path, "utf8"));
		data.book.pockets["SOL-USD"].portfolio.cash++;
		writeFileSync(path, JSON.stringify(data));
		rejected(dir);
	},
);
it("V3: refuses an incomplete source without creating a database", () => {
	const dir = copy();
	rmSync(join(dir, "portfolio.sqlite"));
	rejected(dir);
});
