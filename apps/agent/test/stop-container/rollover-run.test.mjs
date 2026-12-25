import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { verifyRollover } from "./rollover-step.mjs";
import { openStopRollover } from "./rollover-store.mjs";
import { createSettlementFixture } from "./settlement-fixture.mjs";
import { openStopSettlement } from "./settlement-store.mjs";

const root = mkdtempSync(join(tmpdir(), "stop-rollover-")),
	source = join(root, "q", "settlement.sqlite"),
	file = join(root, "r.sqlite");
function call(name, ...args) {
	return JSON.parse(
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, `${name}.mjs`), ...args],
			{ stdio: "pipe", timeout: 240000 },
		),
	);
}
function segment(end, head) {
	return call(
		"rollover-child",
		source,
		file,
		String(end),
		JSON.stringify(head),
	);
}
let initial, bytes;
beforeAll(() => {
	createSettlementFixture(root);
	call("settlement-bench", join(root, "source"), join(root, "q"));
	bytes = snapshotDigest(readFileSync(source));
	initial = segment(17, null);
}, 360000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
it("V2: admits four real checkpoints but never resumes shallow from its identical XRP snapshot", () => {
	expect(initial.shallow).toMatchObject({ status: "halted", revision: 16 });
	for (const id of ["control", "eth", "xrp", "both"])
		expect(initial[id].revision).toBe(17);
	const db = openStopRollover(file);
	try {
		expect(db.readAll("shallow")).toEqual([]);
		for (const [id, count] of Object.entries({
			control: 2,
			eth: 1,
			xrp: 1,
			both: 0,
		})) {
			const { book } = JSON.parse(db.readAll(id)[0].snapshot);
			expect(
				Object.values(book.pockets).filter((p) => p.protection),
			).toHaveLength(count);
		}
	} finally {
		db.close();
	}
});
it("V3: a fresh process refuses a foreign head, then resumes normally and rejects the stale checkpoint", () => {
	expect(() => segment(18, initial.xrp)).toThrow();
	const resumed = segment(18, initial.both);
	expect(resumed.both.revision).toBe(18);
	expect(resumed.both.pockets.map((p) => p.equity)).toEqual(
		initial.both.pockets.map((p) => p.equity),
	);
	expect(() => segment(19, initial.both)).toThrow();
	expect(snapshotDigest(readFileSync(source))).toBe(bytes);
}, 120000);
it("V3: refuses an incomplete source before creating a journal", () => {
	const empty = join(root, "empty.sqlite"),
		out = join(root, "missing.sqlite");
	openStopSettlement(empty).close();
	expect(() => call("rollover-child", empty, out, "17", "null")).toThrow();
	expect(existsSync(out)).toBe(false);
});
it("V3: rejects an invented operation or duplicated fee even under a recomputed snapshot hash", () => {
	const db = openStopRollover(file),
		prior = openStopSettlement(source, { readOnly: true });
	try {
		const parent = JSON.parse(prior.read("both").snapshot);
		const [row] = db.readAll("both");
		expect(() =>
			verifyRollover(parent, { ...row, operations: [{}] }),
		).toThrow();
		const next = JSON.parse(row.snapshot);
		next.book.pockets["ETH-USD"].fees *= 2;
		const snapshot = JSON.stringify(next);
		expect(() =>
			verifyRollover(parent, {
				...row,
				snapshot,
				hash: snapshotDigest(snapshot),
			}),
		).toThrow();
	} finally {
		db.close();
		prior.close();
	}
});
