import { describe, expect, it } from "vitest";
import type { AutonomousAttempt } from "./paper-stop-autonomous.types.js";
import {
	type AutonomousNetworkEvent as Event,
	initialAutonomousNetwork as init,
	resolveAutonomousNetwork as step,
	verifyAutonomousNetworkDeparture as verify,
} from "./paper-stop-autonomous-network.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const slot = grid.firstDueAt + grid.intervalMs,
	keyHash = "b".repeat(64),
	routeHash = "c".repeat(64),
	zero = "0".repeat(64);
const attempt: AutonomousAttempt = {
	family: "L2",
	productId: "SOL-USD",
	slotAt: slot,
	reservedAt: slot + 10,
	generation: 13,
	revision: 1,
	parentHash: "a".repeat(64),
};
const candle: AutonomousAttempt = { ...attempt, family: "CANDLE", revision: 2 };
const open = {
	type: "OPEN",
	run: "PAPER-C-20270131-v1",
	keyHash,
	routeHash,
	now: slot + 20,
	attempt,
} as const;
const dispatch = { type: "DISPATCH", keyHash, now: slot + 100 } as const;
const result = {
	type: "RESULT",
	keyHash,
	routeHash,
	now: slot + 2000,
	sentAt: slot + 300,
	skewMs: 200,
} as const;
const reserved = step(init(), open),
	pending = step(reserved, dispatch),
	recorded = step(pending, result);

describe("P2.1z5 owner reservation identity", () => {
	it("preserves a confirmed, immutable DAY attempt at an arbitrary positive generation", () => {
		const copy = { ...attempt };
		const s = step(init(), { ...open, attempt: copy });
		copy.generation++;
		expect(s).toMatchObject({
			phase: "reserved",
			code: "RESERVED",
			attempt,
			generation: 13,
			keyHash,
			routeHash,
			at: open.now,
			debitUntil: slot + 60500,
		});
		expect(Object.isFrozen(s.attempt)).toBe(true);
		expect(Object.isFrozen(s)).toBe(true);
		for (const generation of [1, 37, 1000])
			expect(
				step(init(), { ...open, attempt: { ...attempt, generation } })
					.generation,
			).toBe(generation);
	});
	it("rejects simulated runs, unbound identities, injected fields, accessors and unknown transitions", () => {
		for (const patch of [
			{ run: "SIM-PAPER-C-20270131-v1" },
			{ run: "PAPER-C-CONTINUOUS-v1" },
			{ keyHash: zero },
			{ routeHash: "bad" },
			{ routeHash: routeHash.toUpperCase() },
		])
			expect(step(init(), { ...open, ...patch }).code).toBe("INVALID_CONFIG");
		for (const e of [
			{ ...open, url: "other" },
			{ ...open, attempt: { ...attempt, sentAt: slot } },
			{ ...open, attempt: null },
			{ ...open, type: "ARM" },
			{ type: "FAIL", now: slot, code: "free text" },
			{
				...open,
				get type() {
					throw Error("must not read");
				},
			},
		])
			expect(step(init(), e as Event).code).toBe("INVALID_JOURNAL");
	});
	it("rejects invalid products, grids, revisions, reservations, generation and stale parents", () => {
		for (const patch of [
			{ productId: "SOL" },
			{ family: "PRIVATE" },
			{ slotAt: slot + 1 },
			{ generation: 0 },
			{ generation: 1.5 },
			{ revision: 0 },
			{ revision: 3 },
			{ revision: grid.count + 1 },
			{ parentHash: zero },
			{ parentHash: "bad" },
			{ reservedAt: slot - 1 },
			{ reservedAt: slot + 501 },
			{ family: "CANDLE" },
		])
			expect(
				step(init(), { ...open, attempt: { ...attempt, ...patch } } as Event)
					.code,
			).toBe("INVALID_JOURNAL");
		expect(step(init(), { ...open, now: slot }).code).toBe("INVALID_TIME");
	});
	it("accepts genesis and the last midnight candle, but not a book at or after DAY end", () => {
		for (const [revision, at] of [
			[1, grid.firstDueAt],
			[grid.count, grid.lastDueAt],
		] as const) {
			const event = {
				...open,
				now: at,
				attempt: {
					...candle,
					revision,
					reservedAt: at,
					slotAt: at,
					parentHash: revision === 1 ? zero : attempt.parentHash,
				},
			};
			expect(step(init(), event).phase).toBe("reserved");
			if (revision > 1)
				expect(
					step(init(), {
						...event,
						attempt: { ...event.attempt, parentHash: zero },
					}).phase,
				).toBe("failed");
		}
		for (const at of [grid.firstDueAt, grid.endAt, slot + 50000])
			expect(
				step(init(), {
					...open,
					now: at,
					attempt: {
						...attempt,
						slotAt: at,
						reservedAt: at,
						revision: at === grid.endAt ? 287 : 1,
					},
				}).phase,
			).toBe("failed");
	});
	it("locks a reset generation before the session and prevents recycling a consumed key", () => {
		const reset = { type: "RESET", now: slot, generation: 13 } as const,
			s = step(init(), reset);
		expect(step(s, reset).phase).toBe("failed");
		expect(step(s, open)).toEqual(reserved);
		expect(
			step(s, { ...open, attempt: { ...attempt, generation: 14 } }).phase,
		).toBe("failed");
		for (const active of [reserved, pending])
			expect(
				step(active, { ...reset, now: active.at, generation: 14 }).phase,
			).toBe("failed");
		expect(step(recorded, { ...reset, now: recorded.at, generation: 14 })).toBe(
			recorded,
		);
	});
	it("never dispatches twice, admits an unsolicited response or accepts a foreign key or route", () => {
		for (const [s, e] of [
			[init(), dispatch],
			[init(), result],
			[reserved, open],
			[reserved, result],
			[pending, dispatch],
		] as const)
			expect(step(s, e).code).toBe("INVALID_JOURNAL");
		expect(step(reserved, { ...dispatch, keyHash: routeHash }).code).toBe(
			"MISMATCH",
		);
		for (const patch of [{ keyHash: routeHash }, { routeHash: keyHash }])
			expect(step(pending, { ...result, ...patch }).code).toBe("MISMATCH");
	});
	it("keeps every veto and failed attempt terminal, charged and immune to late responses", () => {
		for (const type of [
			"STOP",
			"RATE_LIMIT",
			"BUDGET",
			"WATCH_LOST",
			"UNCERTAIN",
			"INCOMPLETE",
		] as const) {
			const v = step(pending, { type, now: pending.at });
			expect(v).toMatchObject({
				phase: "halted",
				code: type,
				debitUntil: slot + 60500,
				latestAt: null,
			});
			for (const late of [
				dispatch,
				result,
				open,
				{ type: "RESET", now: slot + 60000, generation: 14 } as const,
			])
				expect(step(v, late)).toBe(v);
		}
		for (const code of [
			"INVALID_CONFIG",
			"INVALID_TIME",
			"INVALID_SOURCE",
			"INVALID_JOURNAL",
			"MISMATCH",
			"EXPIRED",
		] as const) {
			const v = step(pending, { type: "FAIL", code, now: pending.at });
			expect(v).toMatchObject({
				phase: "failed",
				code,
				debitUntil: slot + 60500,
			});
			expect(step(v, result)).toBe(v);
		}
	});
});
describe("P2.1z5 V3 conservative departure and complete receipt", () => {
	it("accepts equality at both extremes, but refuses +501 even when the owner handed off early", () => {
		expect(recorded).toMatchObject({
			phase: "ended",
			code: "RECORDED",
			dispatchedAt: slot + 100,
			earliestAt: slot + 100,
			latestAt: slot + 500,
			sentAt: slot + 300,
			receivedAt: slot + 2000,
			skewMs: 200,
			debitUntil: slot + 60500,
		});
		for (const [sentAt, skewMs, expected] of [
			[slot + 100, 0, "VALID"],
			[slot + 300, 200, "VALID"],
			[slot + 500, 0, "VALID"],
			[slot + 301, 200, "EXPIRED"],
			[slot + 501, 0, "EXPIRED"],
			[slot + 299, 200, "INVALID_TIME"],
		] as const) {
			expect(verify(attempt, pending.at, sentAt, skewMs)).toBe(expected);
			expect(step(pending, { ...result, sentAt, skewMs }).code).toBe(
				expected === "VALID" ? "RECORDED" : expected,
			);
		}
		expect(step(pending, { ...result, sentAt: slot + 301 }).debitUntil).toBe(
			slot + 60501,
		);
	});
	it("keeps the debit until the last possible departure plus 60 seconds, not the midpoint or handoff", () => {
		const success = step(pending, {
			...result,
			sentAt: slot + 200,
			skewMs: 10,
		});
		expect(success.debitUntil).toBe(slot + 60210);
		expect(step(pending, { ...result, now: slot + 2001 }).code).toBe("EXPIRED");
		expect(step(pending, { ...result, now: slot + 499 }).code).toBe(
			"INVALID_TIME",
		);
		expect(step(pending, { ...result, now: slot + 500 }).code).toBe("RECORDED");
	});
	it("rejects time regression, skew outside [0,500], fractions, missing bounds and future handoffs", () => {
		for (const skewMs of [NaN, Infinity, -1, 0.5, 501])
			expect(step(pending, { ...result, skewMs }).code).toBe("INVALID_TIME");
		for (const now of [NaN, slot + 99, slot + 100.1])
			expect(step(pending, { ...result, now }).code).toBe("INVALID_TIME");
		expect(verify(attempt, slot, slot + 10, 0)).toBe("INVALID_TIME");
		expect(verify(attempt, pending.at, slot + 600, 500)).toBe("EXPIRED");
		expect(step(reserved, { ...dispatch, now: slot + 19 }).code).toBe(
			"INVALID_TIME",
		);
		for (const now of [slot + 500, slot + 501]) {
			const r = step(init(), { ...open, now }),
				d = step(reserved, { ...dispatch, now });
			expect(r.phase).toBe(now === slot + 500 ? "reserved" : "failed");
			expect(d.phase).toBe(now === slot + 500 ? "pending" : "failed");
			expect(r.debitUntil).toBe(slot + 60500);
		}
	});
	it("measures a delayed candle from earliest departure; L2 can finish while the candle remains pending", () => {
		const c = step(step(init(), { ...open, attempt: candle }), dispatch);
		expect(c.phase).toBe("pending");
		expect(recorded.phase).toBe("ended");
		expect(step(c, { ...result, now: slot + 30100 }).code).toBe("RECORDED");
		expect(step(c, { ...result, now: slot + 30101 }).code).toBe("EXPIRED");
	});
});
