import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runRolloverVariants } from "./rollover-variants.mjs";

const dir = mkdtempSync(join(tmpdir(), "rollover-variants-"));
const checkpoint = join(dir, "variants.json");
const midnight = Date.UTC(2026, 11, 24);
let result;
beforeAll(() => {
	result = runRolloverVariants(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
it("restores a protected ETH position and opens on the previous dated mark, not cost or new mark", () => {
	const saved = JSON.parse(readFileSync(checkpoint, "utf8"));
	const eth = saved.pockets.find((p) => p.productId === "ETH-USD");
	expect(eth.mark.candleClosedAt).toBe(midnight - 300000);
	expect(result.position).toEqual({
		...eth.portfolio,
		...eth.protection,
		previousMark: 2300,
		mark: 2310,
		openingEquity: 10100,
		dailyPnl: 10,
	});
	expect(result.position.openingEquity).toBe(
		eth.portfolio.cash + eth.portfolio.positionQuantity * eth.mark.price,
	);
});
it("restores the BTC identity and reservation once, then charges exactly one maker fee at midnight", () => {
	const saved = JSON.parse(readFileSync(checkpoint, "utf8"));
	expect(saved.parent.value).toBe("pending");
	expect(saved.parent.context.admission.order).toMatchObject({
		productId: "BTC-USD",
		clientOrderId: result.parent.id,
		decisionClose: midnight - 300000,
		side: "BUY",
	});
	expect(result.parent).toMatchObject({
		due: midnight,
		reserved: 800,
		quantity: 0.01,
		limit: 79000,
		risk: {
			exposure: 3100,
			approved: false,
			reasonCode: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
		},
	});
	expect(result.fill).toMatchObject({
		state: "filled",
		reserved: 0,
		quantity: 0.01,
		fee: 0.079,
		cash: 9209.921,
		executedAt: midnight,
		risk: { exposure: 3110, approved: true },
	});
	expect(result.fill.dailyPnl).toBeCloseTo(9.921, 9);
	expect(result.fill.risk.dailyPnl).toBeCloseTo(19.921, 9);
});
it("expires an untouched order without a fee, quantity or residual reservation", () => {
	expect(result.expiry).toMatchObject({
		state: "expired",
		quantity: 0,
		cash: 10000,
		reserved: 0,
		fee: 0,
		executedAt: null,
		dailyPnl: 0,
		risk: { exposure: 2310, dailyPnl: 10, approved: true },
	});
});
it("stops on an ambiguous observation without releasing exposure or evaluating a new proposal", () => {
	expect(result.ambiguous).toEqual({
		state: "BLOCKED",
		reason: "INVALID_EXECUTION_CANDLE",
		reserved: 800,
		fills: 0,
	});
});
it("refuses an increase at the consolidated daily limit then accepts it after the UTC reset", () => {
	expect(result.threshold.before).toMatchObject({
		dailyPnl: -1000,
		approved: false,
		reasonCode: "CONSOLIDATED_DAILY_LOSS_LIMIT",
	});
	expect(result.threshold.after).toMatchObject({
		dailyPnl: 10,
		approved: true,
		reasonCode: null,
	});
});
it("repeats in an isolated process without overwriting the first checkpoint", () => {
	const second = mkdtempSync(join(dir, "second-"));
	expect(runRolloverVariants(second)).toEqual(result);
	expect(() => runRolloverVariants(dir)).toThrow(/EEXIST/);
	expect(readFileSync(join(second, "variants.json"))).toEqual(
		readFileSync(checkpoint),
	);
});
it("rejects a changed reservation before settlement after process restart", () => {
	const file = join(dir, "corrupt.json");
	const saved = JSON.parse(readFileSync(checkpoint, "utf8"));
	saved.reserved = 0;
	writeFileSync(file, JSON.stringify(saved));
	const child = spawnSync(
		process.execPath,
		[
			fileURLToPath(new URL("./rollover-variants.mjs", import.meta.url)),
			"--restore",
			file,
		],
		{ encoding: "utf8" },
	);
	expect(child.status).not.toBe(0);
	expect(child.stderr).toContain("INVALID_VARIANT_CHECKPOINT");
	expect(child.stdout).toBe("");
});
