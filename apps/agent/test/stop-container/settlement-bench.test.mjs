import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sellProtectedLong } from "./reconcile-settlement.mjs";
import {
	buildSettlementRecord,
	validateSettlementRecord,
} from "./settlement-engine.mjs";
import { createSettlementFixture } from "./settlement-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "settle-cli-"));
let source;
beforeAll(() => {
	source = createSettlementFixture(root);
}, 300000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
it("reopens the five batches and refuses overwriting an earlier run", () => {
	const run = () =>
		execFileSync(
			process.execPath,
			[
				join(import.meta.dirname, "settlement-bench.mjs"),
				join(root, "source"),
				join(root, "out"),
			],
			{ stdio: "pipe" },
		);
	const { scenarios: s, variants: v } = JSON.parse(run());
	expect(s.control.hash).toEqual(
		buildSettlementRecord(source, "control").state.hash16,
	);
	expect(s.both.totals.equity).toBeCloseTo(39981.704622289944, 9);
	expect(s.both.fills).toEqual([...s.eth.fills, ...s.xrp.fills]);
	expect(s.shallow.hash).toEqual(s.xrp.hash);
	expect(s.shallow.status).toBe("halted");
	expect(s.shallow.risk.under).toBe(false);
	expect(s.xrp.risk.under).toBe(true);
	expect(v.RETAINED.risk.exposure).toBe(800);
	expect(v.RETAINED.risk.dailyPnl).toBe(s.both.risk.dailyPnl);
	expect(v.PRIOR_STOP.released).toBe(23.875);
	const db = () => readFileSync(join(root, "out", "settlement.sqlite"));
	const bytes = db();
	expect(() => run()).toThrow();
	expect(bytes.equals(db())).toBe(true);
}, 60000);
it("V3: replays depth-priced sales after restart, retaining native sales only for unsold positions", () => {
	const out = join(root, "depth");
	const result = JSON.parse(
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, "depth-bench.mjs"), join(root, "source"), out],
			{ stdio: "pipe" },
		),
	);
	const { both, reverse, deep, eth, control, thin, miss } = result.scenarios;
	expect(
		readFileSync(join(out, "direct.sqlite")).equals(
			readFileSync(join(out, "restart.sqlite")),
		),
	).toBe(true);
	expect(both.finalHash).toBe(reverse.finalHash);
	expect(both.steps.map((s) => s.revision)).toEqual([16, 17]);
	expect(both.steps.flatMap((s) => s.operations)).toEqual([]);
	expect(both.fills.map((f) => f.productId)).toEqual(["ETH-USD", "XRP-USD"]);
	expect(deep.fills[0].price).toBeGreaterThan(both.fills[0].price);
	expect(deep.fills[0].fee).toBeGreaterThan(both.fills[0].fee);
	expect(eth.steps.map((s) => s.operations)).toEqual([
		[["XRP-USD", "ADMISSION"]],
		[["XRP-USD", "SETTLEMENT"]],
	]);
	expect(control.steps.map((s) => s.operations.length)).toEqual([2, 2]);
	expect(thin.code).toBe("INSUFFICIENT_DEPTH");
	expect(miss.code).toBe("INCOMPLETE");
	expect(thin.finalHash).toBe(miss.finalHash);
	for (const id of [both, reverse, deep, eth, control])
		expect(id.steps[1].exposure).toBe(0);
}, 300000);
it("rejects swapped projections, foreign broker keys and wrong quantities", () => {
	expect(() =>
		buildSettlementRecord(
			{ ...source, scenarios: { xrp: source.scenarios.shallow } },
			"xrp",
		),
	).toThrow();
	const [exit] = source.scenarios.both.exits;
	const p = JSON.parse(source.raw15).book.pockets[exit.productId];
	expect(() => sellProtectedLong(p, exit, "P21N")).toThrow();
	expect(() =>
		sellProtectedLong(p, { ...exit, quantity: exit.quantity / 2 }, "P21Q"),
	).toThrow();
});
it("recomputes passive proofs, fees, risk and snapshots rather than trusting stored totals", () => {
	for (const change of [
		(r) => {
			r.passive.RETAINED.risk.exposure = 0;
		},
		(r) => {
			r.passive.FILLED.decision = "CANCEL";
		},
		(r) => {
			r.state.fills[0].fee *= 2;
		},
		(r) => {
			r.snapshot = r.raw16;
		},
		(r) => {
			r.events.pop();
		},
	]) {
		const record = structuredClone(buildSettlementRecord(source, "both"));
		change(record);
		expect(() => validateSettlementRecord(record)).toThrow();
	}
});
