import { describe, expect, it } from "vitest";
import {
	initialAutonomousLink as initial,
	type LinkEvent,
	resolveAutonomousLink as step,
} from "./paper-stop-autonomous-link.js";

const now = 1000,
	hash = (c: string) => c.repeat(64),
	groupHash = hash("a"),
	keyHash = hash("b");
const open = {
	type: "OPEN",
	profile: "LINK_LOCAL_V1",
	session: hash("1"),
	generation: 5,
	routeHash: hash("2"),
	targetHash: hash("3"),
	peerHash: hash("4"),
	now,
	leaseUntil: now + 400000,
	watchUntil: now + 300000,
} as const;
const reserve = {
	type: "RESERVE",
	now,
	groupHash,
	keys: [keyHash, hash("c")],
} as const;
const ack = { type: "RESERVED", now, groupHash } as const;
const read = { type: "READ", now, keyHash } as const;
const received = { type: "RECEIVED", now, keyHash } as const;
const ready = step(initial(), open),
	pending = step(ready, reserve),
	reserved = step(pending, ack),
	reading = step(reserved, read),
	sent = step(reading, { ...read, keyHash: hash("c") });
const second = { ...reserve, groupHash: hash("d"), keys: [hash("e")] };
const reset = {
	type: "RESET",
	session: hash("f"),
	generation: 6,
	now,
} as const;
const stopped = { type: "STOPPED", now } as const;

describe("P2.1z6 private link control", () => {
	it("pins the test-only identity and rejects malformed or extra properties", () => {
		expect(ready).toMatchObject({
			phase: "ready",
			generation: 5,
			code: "READY",
		});
		for (const change of [
			{ profile: "SIMULATE" },
			{ session: hash("0") },
			{ generation: 0 },
			{ generation: 1.5 },
			{ routeHash: "x" },
			{ targetHash: hash("A") },
			{ peerHash: null },
			{ url: "test" },
			{ now: NaN },
			{ leaseUntil: now },
			{ watchUntil: now },
			{ watchUntil: open.watchUntil + 1 },
		]) {
			expect(step(initial(), { ...open, ...change } as LinkEvent).phase).toBe(
				"failed",
			);
		}
		expect(step(ready, open).phase).toBe("stopping");
	});
	it("expires at the earlier inclusive boundary and rejects regressive time", () => {
		for (const field of ["watchUntil", "leaseUntil"] as const) {
			const s = step(initial(), { ...open, [field]: now + 2 });
			expect(step(s, { ...reserve, now: now + 1 }).code).toBe("RESERVING");
			expect(step(s, { ...reserve, now: now + 2 }).reason).toBe("EXPIRED");
		}
		expect(step(pending, { ...ack, now: now - 1 }).reason).toBe("INVALID_TIME");
	});
	it("copies a dense, unique, strictly closed vector of one to eight keys", () => {
		const keys = Array.from("12345678", hash),
			s = step(ready, { ...reserve, keys });
		keys.pop();
		expect(s.pending?.keys).toHaveLength(8);
		for (const item of [
			s,
			s.pending,
			s.pending?.keys,
			s.available,
			s.inFlight,
			s.keys,
			s.groups,
			s.sessions,
		])
			expect(Object.isFrozen(item)).toBe(true);
		for (const keys of [
			[],
			[keyHash, keyHash],
			[hash("0")],
			Array.from("123456789", hash),
			new Array(1),
			Object.assign([keyHash], { extra: true }),
		])
			expect(step(ready, { ...reserve, keys }).reason).toBe("INVALID_SOURCE");
		const bad = Object.defineProperty({ ...reserve }, "keys", {
			get() {
				throw Error("not data");
			},
		});
		expect(step(ready, bad).reason).toBe("INVALID_SOURCE");
	});
	it("requires exact ACK once before read, and rejects crossed and repeated deliveries", () => {
		for (const [state, event] of [
			[ready, ack],
			[pending, read],
			[pending, second],
			[pending, { ...ack, groupHash: second.groupHash }],
			[reserved, ack],
			[reserved, received],
			[reading, read],
			[reading, { ...received, keyHash: hash("c") }],
			[step(reading, received), received],
			[reading, second],
			[sent, { ...second, groupHash }],
			[sent, { ...second, keys: [keyHash] }],
		] as const)
			expect(step(state, event)).toMatchObject({
				phase: "stopping",
				reason: "MISMATCH",
			});
	});
	it("keeps earlier reads and replies independent of the next ACK", () => {
		const overlap = step(sent, second);
		expect(overlap).toMatchObject({
			phase: "reserving",
			inFlight: [keyHash, hash("c")],
		});
		const done = step(overlap, received);
		expect(done).toMatchObject({
			phase: "reserving",
			inFlight: [hash("c")],
			pending: { groupHash: second.groupHash },
		});
		expect(step(done, { ...ack, groupHash: second.groupHash })).toMatchObject({
			phase: "ready",
			available: second.keys,
			inFlight: [hash("c")],
		});
	});
	it("applies each veto immediately and preserves the first reason across late responses", () => {
		for (const type of [
			"STOP",
			"RATE_LIMIT",
			"WATCH_LOST",
			"BUDGET",
			"INCOMPLETE",
			"UNCERTAIN",
		] as const) {
			const s = step(step(sent, second), { type, now });
			expect(s).toMatchObject({
				phase: "stopping",
				reason: type,
				available: [],
				pending: null,
				inFlight: [],
				confirmed: false,
			});
			for (const event of [
				read,
				received,
				ack,
				reset,
				{ type: "STOP", now },
				{ ...stopped, now: now - 1 },
			] as const)
				expect(step(s, event)).toBe(s);
			const end = step(s, stopped);
			expect(end).toMatchObject({
				phase: "halted",
				code: type,
				confirmed: true,
			});
			expect(step(end, received)).toBe(end);
			expect(step(s, { type: "TIMEOUT", now })).toMatchObject({
				phase: "halted",
				code: "UNCERTAIN",
				reason: type,
				confirmed: false,
			});
		}
	});
	it("never converts failure into success or loses it on timeout", () => {
		for (const code of [
			"INVALID_SOURCE",
			"INVALID_CONFIG",
			"INVALID_TIME",
			"INVALID_JOURNAL",
			"MISMATCH",
			"EXPIRED",
		] as const) {
			const fail = { type: "FAIL", now, code } as const;
			expect(step(initial(), fail).phase).toBe("failed");
			const s = step(ready, fail);
			for (const type of ["STOPPED", "TIMEOUT"] as const) {
				const end = step(s, { type, now });
				expect(end).toMatchObject({
					phase: "failed",
					code,
					reason: code,
					confirmed: type === "STOPPED",
				});
				expect(step(end, open)).toBe(end);
			}
		}
	});
	it("binds RESET to a new session and higher generation without restoring uncertain keys", () => {
		const end = step(step(pending, { type: "STOP", now }), {
			type: "TIMEOUT",
			now,
		});
		for (const event of [
			stopped,
			open,
			{ ...reset, session: open.session },
			{ ...reset, generation: 5 },
			{ ...reset, now: now - 1 },
		])
			expect(step(end, event)).toBe(end);
		const idle = step(end, reset);
		expect(idle.phase).toBe("idle");
		expect(step(idle, open).reason).toBe("MISMATCH");
		const fresh = step(idle, {
			...open,
			session: reset.session,
			generation: reset.generation,
		});
		expect(fresh.phase).toBe("ready");
		expect(step(fresh, { ...second, keys: [keyHash] }).reason).toBe("MISMATCH");
		expect(step(fresh, second).phase).toBe("reserving");
	});
});
