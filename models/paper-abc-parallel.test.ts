import { describe, expect, it } from "vitest";
import { paperAbcFixture } from "./paper-abc-parallel.fixture.js";
import {
	paperAbcFingerprint,
	paperAbcStart,
	resolvePaperAbcBatch,
} from "./paper-abc-parallel.js";
import type {
	PaperAbcBatch,
	PaperAbcPreflight,
	PaperAbcReceipt,
} from "./paper-abc-parallel.types.js";

const resolve = (batch: PaperAbcBatch) => resolvePaperAbcBatch(batch).type;

describe("V1 — local synthetic controls only", () => {
	it("pins version, topology, mode, transport, broker and all four warmups", () => {
		const { preflight: p, batch } = paperAbcFixture();
		expect(paperAbcStart(p)).toEqual(batch.previous);
		const changes: Partial<PaperAbcPreflight>[] = [
			{ mode: "REAL" },
			{ transport: "HTTP" },
			{ broker: "REAL" },
			{ version: "other" },
			{ runId: "" },
			{ firstClose: p.firstClose + 1 },
			{ arms: p.arms.slice(1) },
			{ warmup: { ...p.warmup, "XRP-USD": 199 } },
		];
		for (const change of changes)
			expect(paperAbcStart({ ...p, ...change })).toBeNull();
		expect(resolve({ ...batch, mode: "REAL" })).toBe("FAIL");
	});
	it("rejects extra trading flags and malformed journal payloads", () => {
		const { preflight, batch } = paperAbcFixture();
		const arms = preflight.arms.map((a) => ({ ...a, atrAdaptiveMode: true }));
		expect(paperAbcStart({ ...preflight, arms })).toBeNull();
		const receipts = batch.receipts.map((r) => ({
			...r,
			orderId: "unsupported",
		}));
		expect(resolve({ ...batch, receipts })).toBe("HALT");
		expect(resolve({ ...batch, receipts: new Array<PaperAbcReceipt>(3) })).toBe(
			"HALT",
		);
	});
	it("rejects permuted parameters, reused identities, shared balances and changed limits", () => {
		const { preflight: p } = paperAbcFixture();
		const a = p.arms[0]!,
			b = p.arms[1]!,
			c = p.arms[2]!;
		for (const change of [
			{ config: b.config },
			{ identity: c.identity },
			{ flat: false },
			{ state: b.state },
			{ state: { ...a.state, limit: 0 } },
		]) {
			expect(
				paperAbcStart({ ...p, arms: [{ ...a, ...change }, b, c] }),
			).toBeNull();
		}
		a.state.balances["BTC-USD"]--;
		expect(b.state.balances["BTC-USD"]).toBe(10000);
		expect(paperAbcStart(p)).toBeNull();
	});
});

describe("V2 — one common closed market view", () => {
	it("admits a single ordered interval and waits for a future close", () => {
		const { batch, duplicate, next } = paperAbcFixture();
		const open = { ...batch, receipts: [] };
		expect(resolve(open)).toBe("APPLY");
		expect(
			resolve({
				...open,
				snapshot: { ...open.snapshot, asOf: open.snapshot.close - 1 },
			}),
		).toBe("WAIT");
		expect(resolve(duplicate)).toBe("DUPLICATE");
		expect(resolve({ ...open, snapshot: next.snapshot })).toBe("HALT");
		expect(resolve({ ...next, expectedClose: batch.expectedClose })).toBe(
			"HALT",
		);
	});
	it("halts on missing, mixed, future, extra or revised candles even if the fingerprint is reused", () => {
		const { batch, duplicate } = paperAbcFixture();
		const { snapshot: s } = batch;
		const first = s.candles[0]!;
		for (const candles of [
			s.candles.slice(1),
			[...s.candles, first],
			...[
				{ close: s.close + 300000 },
				{ price: 0 },
				{ price: NaN },
				{ future: 1 },
			].map((change) => [{ ...first, ...change }, ...s.candles.slice(1)]),
		]) {
			expect(
				resolve({
					...batch,
					snapshot: {
						...s,
						candles,
						fingerprint: paperAbcFingerprint(candles),
					},
				}),
			).toBe("HALT");
		}
		first.price++;
		expect(resolve({ ...duplicate, snapshot: s })).toBe("HALT");
		s.fingerprint = paperAbcFingerprint(s.candles);
		expect(resolve({ ...duplicate, snapshot: s })).toBe("HALT");
	});
	it("requires three independent complete receipts, accepts a local refusal in twelve decisions", () => {
		const { batch, next } = paperAbcFixture();
		const decisions = batch.receipts.flatMap((r) => r.decisions);
		expect(decisions).toHaveLength(12);
		expect(decisions.filter((d) => d.decision === "RISK_REFUSED")).toHaveLength(
			1,
		);
		for (const n of [1, 2])
			expect(resolve({ ...batch, receipts: batch.receipts.slice(0, n) })).toBe(
				"WAIT",
			);
		expect(
			resolvePaperAbcBatch({
				...batch,
				receipts: [...batch.receipts].reverse(),
			}),
		).toEqual({ type: "COMMIT", cursor: next.previous });
		expect(resolve(next)).toBe("COMMIT");
	});
	it("rejects key collisions, mixed runs, invalid books, revisions, incomplete or duplicate decisions", () => {
		const { batch } = paperAbcFixture();
		const a = batch.receipts[0]!,
			b = batch.receipts[1]!,
			c = batch.receipts[2]!;
		const changes: Partial<PaperAbcReceipt>[] = [
			b,
			{ identity: b.identity },
			{ config: b.config },
			{ previousRevision: 1 },
			{ revision: 2 },
			{ runId: "other" },
			{ close: 0 },
			{ fingerprint: "other" },
			{ decisions: a.decisions.slice(1) },
			{ decisions: a.decisions.map(() => a.decisions[0]!) },
			{ state: b.state },
			{ state: { ...a.state, limit: 100000 } },
			{ operations: [...a.operations, a.operations[0]!] },
		];
		for (const change of changes)
			expect(resolve({ ...batch, receipts: [{ ...a, ...change }, b, c] })).toBe(
				"HALT",
			);
	});
});
