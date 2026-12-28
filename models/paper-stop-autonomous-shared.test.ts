import { describe, expect, it } from "vitest";
import {
	type AutonomousSharedProbeEvent as Event,
	initialAutonomousSharedProbe as initial,
	autonomousSharedProbeOwner as owner,
	resolveAutonomousSharedProbe as step,
	validSharedProbeAt as valid,
} from "./paper-stop-autonomous-shared.js";

const d = Date.UTC(2026, 11, 28, 0, 10),
	slot = d + 60000;
const tick = {
	type: "TICK",
	probeAt: d,
	scheduledTime: d + 23456,
	version: "11111111-2222-4333-8444-555555555555",
	owner,
	at: d + 45000,
} as const;
const dispatch = { type: "DISPATCH", at: slot + 500 } as const;
const l2 = {
	type: "RESULT",
	family: "L2",
	productId: "BTC-USD",
	sentAt: slot + 500,
	receivedAt: slot + 2000,
	bookAt: slot,
	at: slot + 2000,
} as const;
const candle = {
	...l2,
	family: "CANDLE",
	bookAt: null,
	receivedAt: slot + 30500,
	at: slot + 30500,
} as const;
const reserved = step(initial(), tick),
	reading = step(reserved, dispatch);

describe("P2.1z7 shared probe", () => {
	it("admits only 5-minute closes after the first revision on each allowed UTC day", () => {
		for (const day of [28, 29, 30]) {
			const midnight = Date.UTC(2026, 11, day);
			for (let i = 0; i < 288; i++)
				expect(valid(midnight + i * 300000)).toBe(i >= 2);
		}
		for (const value of [
			Date.UTC(2026, 11, 27, 23, 55),
			Date.UTC(2026, 11, 31, 0, 10),
			d + 1,
			d + 60000,
			String(d),
			NaN,
			null,
		])
			expect(valid(value)).toBe(false);
	});
	it("accepts Cron seconds and exactly D through D+45s, enforcing scheduledTime <= at", () => {
		for (const [scheduledTime, at] of [
			[d, d],
			[d + 23456, d + 45000],
			[d + 45000, d + 45000],
		] as const)
			expect(step(initial(), { ...tick, scheduledTime, at })).toMatchObject({
				phase: "reserved",
				code: "RESERVED",
				probeAt: d,
				owner,
				at,
			});
		for (const patch of [
			{ scheduledTime: d - 1 },
			{ scheduledTime: d + 45001 },
			{ scheduledTime: d + 0.5 },
			{ at: d + 45001 },
			{ at: d - 1 },
			{ probeAt: d - 1 },
			{ version: "invalid" },
			{ owner: "SIM-P2.1z4-v1" },
		])
			expect(step(initial(), { ...tick, ...patch }).phase).toBe("failed");
	});
	it("allows one reservation and one dispatch, inclusive send window, no premature seal", () => {
		expect(step(reserved, { ...dispatch, at: slot }).phase).toBe("reading");
		expect(reading.dispatchedAt).toBe(slot + 500);
		for (const [s, e] of [
			[initial(), dispatch],
			[reserved, tick],
			[reserved, l2],
			[reserved, { ...dispatch, at: slot - 1 }],
			[reserved, { ...dispatch, at: slot + 501 }],
			[reading, dispatch],
			[reading, { type: "SEAL", at: slot + 501 }],
		] as const)
			expect(step(s, e).phase).toBe("failed");
	});
	it("accepts both receipt deadlines and the maximum book age; rejects the next millisecond", () => {
		for (const e of [l2, candle]) {
			expect(step(reading, e).results).toEqual([e]);
			expect(
				step(reading, { ...e, receivedAt: e.receivedAt + 1, at: e.at + 1 })
					.code,
			).toBe("EXPIRED");
		}
		for (const e of [
			{ ...l2, bookAt: slot - 1 },
			{ ...l2, bookAt: l2.receivedAt + 1 },
			{ ...l2, bookAt: null },
			{ ...candle, bookAt: slot },
			{ ...l2, sentAt: slot + 499 },
			{ ...l2, sentAt: slot + 501 },
			{ ...l2, receivedAt: slot + 499 },
			{ ...l2, receivedAt: l2.at + 1 },
			{ ...l2, at: slot + 499 },
			{ ...l2, receivedAt: NaN },
		])
			expect(step(reading, e).phase).toBe("failed");
	});
	it("rejects crossed, duplicate, malformed and extra data without retaining caller objects", () => {
		const event = { ...l2, productId: "ETH-USD" },
			recorded = step(reading, event);
		event.productId = "SOL-USD";
		expect(recorded.results[0]?.productId).toBe("ETH-USD");
		expect(step(recorded, { ...l2, productId: "ETH-USD" }).code).toBe(
			"MISMATCH",
		);
		const accessor = Object.defineProperty({ ...l2 }, "bookAt", {
			get() {
				throw Error("not data");
			},
		});
		for (const e of [
			{ ...l2, productId: "DOGE-USD" },
			{ ...l2, family: "BOOK" },
			{ ...l2, price: 0 },
			{ ...tick, type: "RESET" },
			accessor,
			{ type: "FAIL", at: l2.at, code: "free text" },
			null,
		])
			expect(step(reading, e as Event).code).toBe("INVALID_SOURCE");
	});
	it("preserves partial evidence through 429 and every veto; interruption cannot redispatch", () => {
		const partial = step(reading, l2);
		for (const type of [
			"STOP",
			"RATE_LIMIT",
			"INCOMPLETE",
			"BUDGET",
			"UNCERTAIN",
		] as const) {
			const s = step(partial, { type, at: l2.at });
			expect(s).toMatchObject({ phase: "halted", code: type, results: [l2] });
			expect(step(s, candle)).toBe(s);
		}
		const lost = step(reserved, { type: "UNCERTAIN", at: reserved.at });
		expect(step(lost, dispatch)).toBe(lost);
	});
	it("keeps failures stable even on another tick or RESET", () => {
		for (const code of [
			"INVALID_CONFIG",
			"INVALID_TIME",
			"INVALID_SOURCE",
			"EXPIRED",
			"MISMATCH",
			"INVALID_JOURNAL",
		] as const) {
			const s = step(reading, { type: "FAIL", at: reading.at, code });
			expect(s).toMatchObject({ phase: "failed", code });
			expect(step(s, tick)).toBe(s);
			expect(step(s, { type: "RESET", at: l2.at } as unknown as Event)).toBe(s);
		}
	});
});
