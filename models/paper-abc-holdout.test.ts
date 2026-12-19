import { expect, it } from "vitest";
import {
	type AbcHoldoutArm,
	resolvePaperAbcHoldout as decide,
	ABC_PROTOCOL as protocol,
	ABC_HOLDOUT as window,
} from "./paper-abc-holdout.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";

const hash = "a".repeat(64);
function fixture() {
	const versions = { agent: hash, replay: hash, analysis: hash };
	const arm = (id: keyof typeof protocol.arms, pnl: number): AbcHoldoutArm => ({
		...protocol.arms[id],
		datasetHash: hash,
		parity: "MATCH",
		compared: 18432,
		traceHashes: { agent: hash, replay: hash },
		repeated: { agent: hash, replay: hash },
		portfolio: {
			capital: 40000,
			pnl,
			realized: pnl,
			unrealized: 0,
			closed: 30,
			open: 0,
			reservation: 0,
			limits: { pending: 0 },
			fees: 12,
			meanGrossExposure: 0.01,
			maxDrawdown: 0.01,
			profitFactor: 1.2,
			sharpe: {
				ok: true,
				observations: 4608,
				sharpe: 1,
				convention: { kind: "CALENDAR_365", intervalMs: 300000 },
			},
		},
	});
	return {
		asOf: window.endAt,
		manifest: { protocol: protocol.protocol, versions, after: { ...versions } },
		grid: {
			firstClose: window.startAt + window.intervalMs,
			products: window.products,
			count: window.count,
			intervalMs: window.intervalMs,
			datasetHash: hash,
		},
		arms: { A: arm("A", 1), B: arm("B", 2), C: arm("C", 3) },
	};
}
it("V1 — UTC boundaries include an independent warmup", () => {
	expect(window.archiveStart).toBeGreaterThan(BREAKOUT_HOLDOUT.endAt);
	expect(window.archiveStart + 200 * window.intervalMs).toBe(
		Date.UTC(2027, 0, 6),
	);
	expect(window.startAt + 4608 * window.intervalMs).toBe(Date.UTC(2027, 0, 22));
	expect(decide({ asOf: window.endAt - 1 }).status).toBe("WAITING");
	expect(decide({ asOf: window.endAt }).status).toBe("INVALID");
	expect(decide({ asOf: NaN }).status).toBe("INVALID");
});
it("V2 — identical traces allowed, swapped configuration and incomplete evidence rejected", () => {
	const x = fixture();
	Object.assign(x.arms.C.portfolio, x.arms.B.portfolio);
	expect(decide(x).status).toBe("FILTER_ONLY");
	for (const change of [
		{ configHash: x.arms.A.configHash },
		{ atrAdaptiveTrailing: false },
		{ shortEntry: "OFF" },
		{ compared: 18431 },
		{ parity: "DIVERGENT" },
		{ datasetHash: "b".repeat(64) },
		{ repeated: { agent: hash, replay: "" } },
	]) {
		const f = fixture();
		Object.assign(f.arms.C, change);
		expect(decide(f).status).toBe("INVALID");
	}
	x.manifest.after.agent = "b".repeat(64);
	expect(decide(x).status).toBe("INVALID");
});
it("V3 — reconcile residuals, reject impossible balances and nonfinite metrics", () => {
	const x = fixture();
	Object.assign(x.arms.A.portfolio, {
		realized: 0,
		unrealized: 1,
		open: 1,
		limits: { pending: 1 },
		reservation: 123,
	});
	expect(decide(x).status).toBe("FILTER_AND_ATR");
	for (const change of [
		{ realized: 2 },
		{ fees: NaN },
		{ maxDrawdown: Infinity },
		{ profitFactor: Infinity },
		{ open: 0 },
		{ reservation: -1 },
	]) {
		const f = structuredClone(x);
		Object.assign(f.arms.A.portfolio, change);
		expect(decide(f).status).toBe("INVALID");
	}
});
it("V4 — all arms need 30 closes, candidates require PF and Sharpe", () => {
	for (const id of ["A", "B", "C"] as const) {
		const x = fixture();
		x.arms[id].portfolio.closed = 29;
		expect(decide(x).status).toBe("INCONCLUSIVE");
	}
	for (const change of [{ profitFactor: null }, { sharpe: { ok: false } }]) {
		const x = fixture();
		Object.assign(x.arms.C.portfolio, change);
		expect(decide(x).status).toBe("INCONCLUSIVE");
	}
});
it("V4 — no ATR fallback when filter fails strict net, risk, PF or Sharpe gate", () => {
	for (const change of [
		{ pnl: 1, realized: 1 },
		{ maxDrawdown: 0.011 },
		{ profitFactor: 1.15 },
		{ sharpe: { ...fixture().arms.B.portfolio.sharpe, sharpe: 0 } },
	]) {
		const x = fixture();
		Object.assign(x.arms.B.portfolio, change);
		expect(decide(x)).toEqual({
			status: "NOT_CONFIRMED",
			filter: "NOT_CONFIRMED",
			trailing: "NOT_TESTED",
		});
	}
});
it("V4 — incremental net must beat B; drawdown comparison uses A including equality", () => {
	const x = fixture();
	x.arms.B.portfolio.maxDrawdown = 0.005;
	expect(decide(x).status).toBe("FILTER_AND_ATR");
	for (const pnl of [1.9, 2]) {
		Object.assign(x.arms.C.portfolio, { pnl, realized: pnl });
		expect(decide(x).status).toBe("FILTER_ONLY");
	}
	x.arms.A.portfolio.maxDrawdown = 0.3;
	x.arms.B.portfolio.maxDrawdown = 0.251;
	expect(decide(x).status).toBe("NOT_CONFIRMED");
});
