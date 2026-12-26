import { describe, expect, it } from "vitest";
import {
	arm,
	armed,
	before,
	begin,
	commit,
	computing,
	delivery,
	first,
	last,
	launch,
	observe,
	origin,
	ready,
	request,
	response,
	trace,
	wake,
	when,
} from "./paper-stop-market-clock.fixture.js";
import {
	initialStopMarketClock as init,
	resolveStopMarketClock as step,
} from "./paper-stop-market-clock.js";
import {
	beginAt,
	native,
	publish,
	reserve,
	result,
} from "./paper-stop-market-relay.fixture.js";
import { hash, source } from "./paper-stop-market-window.fixture.js";

const expiry = beginAt + 50000;
describe("P2.1w absolute clock", () => {
	it("arms once with the protected parent before the first slot", () => {
		expect(step(init(), { ...arm, ...when(first - 1) }).action).toBe("WAIT");
		for (const at of [origin - 1, first])
			expect(step(init(), { ...arm, ...when(at) }).code).toBe("INVALID_TIME");
		expect(
			step(init(), { ...arm, event: { ...arm.event, sessionId: "other" } })
				.code,
		).toBe("INVALID_TRACE");
		expect(
			step(init(), {
				...arm,
				event: { ...arm.event, step: native(12, source()) },
			}).code,
		).toBe("INVALID_STEP");
		expect(step(armed(), arm).code).toBe("INVALID_SEQUENCE");
	});
	it("keeps the absolute grid after an early wake and delayed reception", () => {
		const early = step(armed(), wake(first - 1));
		expect(early).toMatchObject({ action: "WAIT", dueAt: first });
		const due = step(early, wake(first + 500));
		expect(due.action).toBe("RESERVE");
		const reading = step(due, request(due, first + 500));
		const ok = step(reading, response(reading, 2000));
		expect(step(ok, wake(ok.lastAt))).toMatchObject({
			action: "WAIT",
			dueAt: first + 5000,
		});
		expect(step(reading, response(reading, 2001)).code).toBe("INCOMPLETE");
		expect(step(early, wake(first + 501)).code).toBe("INCOMPLETE");
	});
	it("consumes a late durable reservation by MISS and forbids intervening actions", () => {
		const s = step(armed(), wake(first)),
			r = step(s, request(s, first, first + 501));
		expect(r).toMatchObject({ status: "running", action: "NONE" });
		expect(step(r, wake(r.lastAt)).code).toBe("INVALID_SEQUENCE");
		expect(
			step(r, commit({ ...reserve(r.relay), type: "MISS", now: r.lastAt })),
		).toMatchObject({
			status: "halted",
			code: "INCOMPLETE",
			relay: { inFlight: null },
		});
	});
	it("forbids precommit departure, shifted local frame and wrong parent", () => {
		const s = step(armed(), wake(first)),
			r = step(s, request(s, first, first + 10));
		const q = response(r).event;
		if (q.type !== "BOOK") throw Error();
		expect(step(r, commit({ ...q, sentAt: first })).code).toBe("INVALID_TIME");
		expect(
			step(r, commit({ ...q, raw: { ...(q.raw as object), time: first } }))
				.code,
		).toBe("INVALID_TRACE");
		expect(step(r, commit({ ...q, generation: 2 })).status).toBe("failed");
	});
	it("rejects civil jumps, regression and fractions", () => {
		const s = armed();
		expect(step(s, { ...wake(first), civil: first + 1000 }).action).toBe(
			"RESERVE",
		);
		for (const e of [
			{ ...wake(first), civil: first + 1001 },
			{ ...wake(first), civil: first - 1001 },
			wake(origin),
			wake(first + 0.1),
		])
			expect(step(s, e).code).toBe("INVALID_TIME");
	});
	it("requires BEGIN before the simultaneous reservation and times wake, commit and launch independently", () => {
		const s = before(),
			due = step(s, wake(beginAt + 500));
		expect(due.action).toBe("BEGIN");
		expect(step(s, wake(beginAt + 501)).code).toBe("EXPIRED");
		expect(step(due, begin(beginAt, beginAt + 501)).code).toBe("EXPIRED");
		const begun = step(due, begin(beginAt, beginAt + 500));
		expect(step(begun, wake(begun.lastAt)).code).toBe("INVALID_SEQUENCE");
		expect(step(begun, launch(beginAt + 501)).code).toBe("EXPIRED");
		expect(
			step(step(begun, launch(beginAt + 500)), wake(beginAt + 500)).action,
		).toBe("RESERVE");
	});
	it("delivers during a read but only applies after BOOK, with ordered IPC measurements", () => {
		const s = step(computing(), wake(beginAt)),
			r = step(s, request(s));
		const ipc = delivery(beginAt, beginAt + 50, beginAt + 100);
		expect(step(r, ipc).code).toBe("INVALID_SEQUENCE");
		const done = step(r, response(r)),
			d = step(done, ipc);
		expect(step(d, wake(d.lastAt)).action).toBe("RESULT");
		expect(step(d, ipc).code).toBe("INVALID_SEQUENCE");
		expect(step(done, { ...ipc, finishedAt: ipc.deliveredAt + 1 }).code).toBe(
			"INVALID_TRACE",
		);
		expect(step(done, commit(result(done.relay))).code).toBe(
			"INVALID_SEQUENCE",
		);
	});
	it("publishes at equality and then reserves under the new generation", () => {
		const at = beginAt + 5000,
			s = ready(at);
		expect(s.action).toBe("PUBLISH");
		const p = step(s, commit(publish(s.relay, at), at + 1));
		expect(p.relay.generation).toBe(2);
		expect(step(p, wake(at + 1)).action).toBe("RESERVE");
	});
	it("rechecks after preparation, assigns an overdue slot to the old book and refuses a straddling commit", () => {
		const s = ready(),
			at = beginAt + 5000;
		expect(step(s, commit(publish(s.relay, s.lastAt), at)).code).toBe(
			"INVALID_TRACE",
		);
		const due = step(s, wake(at + 1));
		expect(due.action).toBe("RESERVE");
		const r = step(due, request(due, at + 1));
		expect(r.relay.inFlight?.generation).toBe(1);
		const done = step(r, response(r));
		expect(step(done, wake(done.lastAt)).action).toBe("PUBLISH");
	});
	it("expires with no callback or a late publication confirmation", () => {
		const c = observe(computing(), expiry);
		expect(step(c, wake(expiry - 1)).dueAt).toBe(expiry);
		expect(step(c, wake(expiry)).code).toBe("EXPIRED");
		const s = ready(expiry - 1);
		expect(step(s, commit(publish(s.relay, s.lastAt), expiry)).code).toBe(
			"EXPIRED",
		);
	});
	it("rejects a stale token even after delivery", () => {
		const c = observe(computing(), beginAt + 500),
			ipc = delivery(beginAt, beginAt + 500),
			s = step(step(c, ipc), wake(ipc.now)),
			e = result(s.relay, undefined, s.lastAt);
		expect(
			step(s, commit({ ...e, token: { ...e.token, generation: 2 } })).code,
		).toBe("INVALID_SEQUENCE");
	});
	it("requires injected delay, final sale and exact independent verification", () => {
		const { events } = trace();
		const i = events.findIndex((e) => e.type === "DELIVER" && e.now > last),
			d = events[i]!;
		if (d.type !== "DELIVER") throw Error();
		const sold = events.slice(0, i).reduce(step, init());
		expect(step(sold, wake(sold.lastAt)).dueAt).toBe(last + 40000);
		expect(step(sold, { ...d, startedAt: d.startedAt - 1 }).code).toBe(
			"INVALID_TRACE",
		);
		const v = events.slice(0, -1).reduce(step, init());
		expect(v.action).toBe("VERIFY");
		expect(
			step(v, commit({ type: "VERIFIED", now: v.lastAt, hash })).code,
		).toBe("MISMATCH");
		expect(step({ ...v, observations: 119 }, events.at(-1)!).code).toBe(
			"INVALID_TRACE",
		);
	});
	it("keeps failures and stops terminal until a new trial", () => {
		const s = armed();
		for (const t of [
			step(s, { type: "STOP", ...when(first) }),
			step(s, { type: "FAIL", code: "UNCERTAIN", ...when(first) }),
			step(s, { type: "FAIL", code: "INVALID_JOURNAL", ...when(first) }),
		]) {
			expect(t.action).toBe("NONE");
			expect(step(t, wake(first))).toBe(t);
			expect(step(t, { type: "RESET", ...when(first) })).toEqual(init());
		}
	});
});
