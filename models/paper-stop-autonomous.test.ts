import { describe, expect, it } from "vitest";
import {
	candidate,
	candles,
	compute,
	cycle,
	day,
	finish,
	first,
	grid,
	hash,
	ids,
	l2,
	open,
	owner,
	publish,
	quote,
	reconcile,
	renew,
	result,
	simulate,
	start,
	until,
} from "./paper-stop-autonomous.fixture.js";
import {
	initialPaperStopAutonomous as init,
	inspectPaperStopAutonomous as inspect,
	resolvePaperStopAutonomous as step,
} from "./paper-stop-autonomous.js";
import { dayMs } from "./paper-stop-autonomous-admission.js";

describe("P2.1z lifecycle", () => {
	it("isolates simulated identities and caps lease and watch grants", () => {
		const e = simulate();
		for (const changed of [
			{ run: "PAPER-C-20270131-v1" },
			{ owner: "" },
			{ leaseUntil: e.now },
			{ leaseUntil: start().endAt + dayMs + 1 },
			{ watchUntil: e.watchUntil + 1 },
			{ hash: "invalid" },
		])
			expect(step(init(), { ...e, ...changed }).code).toBe("INVALID_CONFIG");
		expect(step(start(), simulate("CONTINUOUS")).code).toBe("INVALID_JOURNAL");
	});
	it("charges all ordered attempts before dispatch; accepts 500ms send and 30s RTT inclusive", () => {
		const s = start(),
			r = step(s, candles(s, first + 500));
		expect(r.inFlight.map((a) => a.productId)).toEqual(ids);
		expect(r.summary).toMatchObject({ candles: 4, rows: 804 });
		expect(step(s, candles(s, first + 501)).code).toBe("EXPIRED");
		expect(step(s, candles(s, first - 1)).code).toBe("INVALID_TIME");
		const q = result(r.inFlight[0]!, first + 500, first + 30500),
			ok = step(r, q);
		expect(ok.code).toBe("RESULT");
		expect(step(ok, q).code).toBe("INVALID_JOURNAL");
		expect(step(r, grid(r)).code).toBe("INVALID_SOURCE");
		expect(step(r, { ...q, sentAt: first + 501 }).code).toBe("INCOMPLETE");
		expect(step(r, { ...q, receivedAt: q.now + 1, now: q.now + 1 }).code).toBe(
			"INCOMPLETE",
		);
		expect(step(r, { ...q, ok: false }).status).toBe("halted");
	});
	it("merges no stale calculation, no duplicate candidate and no backdated or late confirmation", () => {
		const c = compute(),
			event = candidate(c),
			s = step(c, event);
		expect(
			step(c, { ...event, token: { ...event.token, owner: "foreign" } }).code,
		).toBe("INVALID_STEP");
		expect(step(c, { ...event, deliveredAt: event.now + 1 }).code).toBe(
			"INVALID_TIME",
		);
		expect(step(s, event).status).toBe("failed");
		const e = publish(s);
		expect(step(s, { ...e, decidedAt: s.lastAt - 1 }).code).toBe(
			"INVALID_TIME",
		);
		expect(step(s, { ...e, now: s.closeAt + 109999 }).status).toBe("watching");
		expect(step(s, { ...e, now: s.closeAt + 110000 }).code).toBe("EXPIRED");
	});
	it("fences recovery on complete, acknowledged, gap-free snapshots before the next deadline", () => {
		const s = start(),
			recover = {
				type: "RECOVER",
				owner: "new",
				verified: true,
				now: first - 1,
			} as const,
			r = step(s, recover);
		expect(r).toMatchObject({ owner: "new", generation: 2 });
		expect(step(r, candles(r)).code).toBe("INVALID_JOURNAL");
		for (const patch of [{ verified: false }, { now: first }, { owner }])
			expect(step(s, { ...recover, ...patch }).code).toBe("UNCERTAIN");
		for (const p of [step(s, candles(s)), compute()])
			expect(step(p, { ...recover, now: p.lastAt }).code).toBe("UNCERTAIN");
	});
	it("does not turn a missing, regressed, corrupt or overdue snapshot green", () => {
		const s = start();
		expect(inspect(null, first)).toBe("UNAVAILABLE");
		expect(inspect(init(), first)).toBe("UNAVAILABLE");
		expect(inspect(s, s.lastAt - 1)).toBe("UNAVAILABLE");
		expect(inspect({ ...s, dueAt: first + 1 }, first)).toBe("UNAVAILABLE");
		expect(inspect(s, first - 1)).toBe("WAITING");
		expect(inspect(s, first + 500)).toBe("HEALTHY");
		expect(inspect(s, first + 501)).toBe("STALE");
		const r = step(s, candles(s));
		expect(inspect(r, first + 30501)).toBe("STALE");
		expect(inspect(r, first)).toBe("HEALTHY");
		const a = r.inFlight[0]!;
		for (const patch of [
			{ bookHash: "" },
			{ generation: 0 },
			{ inFlight: [a, a] },
			{ inFlight: [{ ...a, productId: "unknown" }] },
			{ inFlight: [{ ...a, revision: a.revision + 1 }] },
		])
			expect(inspect({ ...r, ...patch }, first)).toBe("UNAVAILABLE");
		expect(
			step(r, { type: "WATCH", now: r.lastAt - 1, watchUntil: r.lastAt + 10 })
				.code,
		).toBe("INVALID_TIME");
	});
	it("requires an independent pulse and expires on the exact watch or lease boundary", () => {
		const s = start(),
			v = step(s, {
				type: "WATCH",
				now: s.watchUntil,
				watchUntil: s.watchUntil + 300000,
			});
		expect(v.code).toBe("WATCH_LOST");
		expect(inspect(v, v.lastAt)).toBe("STOPPED");
		const short = step(init(), { ...simulate(), leaseUntil: first });
		const expired = step(short, candles(short));
		expect(expired.code).toBe("EXPIRED");
		expect(inspect(expired, first)).toBe("FAILED");
	});
	it("never discards exposure or re-arms a stopped journal", () => {
		const p = cycle(start(), open()),
			r = step(p, l2(p));
		for (const type of ["STOP", "RATE_LIMIT"] as const) {
			const s = step(r, { type, now: r.lastAt });
			expect(s).toMatchObject({ status: "halted", owner: null, inFlight: [] });
			expect(s.positions).toBe(r.positions);
			expect(step(s, quote(r.inFlight[0]!))).toBe(s);
			expect(step(s, { type: "RESET", now: s.lastAt })).toBe(s);
		}
	});
	it("cuts off DAY at midnight without liquidation or automatic continuous promotion", () => {
		let s = day("DAY", [], 286);
		const p = open(s.closeAt);
		s = cycle(s, p);
		s = until(s, s.endAt);
		expect(s.nextAt).toBeNull();
		s = cycle(s, p);
		expect(s.nextAt).toBeNull();
		expect(s.positions[ids[0]]).not.toBeNull();
		expect(step(s, renew(s)).status).toBe("failed");
		expect(step(s, reconcile(s)).code).toBe("MISMATCH");
		const verifying = step(s, finish(s));
		expect(step(verifying, { ...reconcile(s), verified: false }).code).toBe(
			"MISMATCH",
		);
		const done = step(verifying, reconcile(s));
		expect(inspect(done, done.lastAt)).toBe("COMPLETE");
		expect(done.positions).toBe(s.positions);
	});
	it("renews continuous only on a reconciled and funded segment, retaining open protection across midnight", () => {
		let s = day("CONTINUOUS", [], 286);
		const p = open(s.closeAt);
		s = cycle(s, p);
		s = until(s, s.endAt);
		expect(s.nextAt).toBe(s.endAt);
		s = cycle(s, p);
		expect(s.nextAt).toBeGreaterThan(s.endAt);
		const e = renew(s),
			r = step(s, e);
		expect(r).toMatchObject({
			segment: 2,
			endAt: s.endAt + dayMs,
			revision: 288,
			bookHash: s.bookHash,
			positions: s.positions,
		});
		expect(step(s, { ...e, budget: false }).code).toBe("BUDGET");
		expect(step(s, { ...e, reconciled: false }).code).toBe("MISMATCH");
		expect(step(s, { ...e, now: s.leaseUntil }).code).toBe("EXPIRED");
		expect(step(s, { ...e, leaseUntil: e.leaseUntil + 60001 }).code).toBe(
			"EXPIRED",
		);
		const next = cycle(r, p);
		expect(next.summary).toMatchObject({
			candles: 1156,
			rows: 3108,
			publications: 289,
		});
	});
	it("rejects a renewal receipt from another segment and new calendar collisions on the private path", () => {
		const start = day("CONTINUOUS"),
			s = { ...start, simulated: false, run: "PAPER-C-CONTINUOUS-v1" },
			e = renew(s),
			proof = {
				origin: "PRIVATE_VERIFIED",
				owner,
				run: s.run,
				manifestHash: s.hash,
				bookHash: s.bookHash,
				segment: 2,
				leaseUntil: e.leaseUntil,
				verifiedAt: s.lastAt,
				replayHash: hash(4),
				budgetHash: hash(5),
				rotationHash: hash(6),
				reservations: [],
			} as const;
		expect(step(s, e).code).toBe("INVALID_CONFIG");
		expect(step(s, { ...e, proof }).code).toBe("RENEWED");
		expect(step(s, { ...e, proof: { ...proof, segment: 1 } }).code).toBe(
			"INVALID_CONFIG",
		);
		expect(
			step(s, {
				...e,
				proof: {
					...proof,
					reservations: [{ archiveStart: s.endAt, lastDueAt: s.endAt }],
				},
			}).code,
		).toBe("INVALID_CONFIG");
	});
});
