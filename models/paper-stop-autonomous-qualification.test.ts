import { describe, expect, it } from "vitest";
import {
	type AutonomousQualificationEvent as Event,
	initialAutonomousQualification as init,
	inspectAutonomousQualificationTick as inspect,
	type AutonomousQualificationState as State,
	resolveAutonomousQualification as step,
} from "./paper-stop-autonomous-qualification.js";

const m = Date.UTC(2026, 11, 27),
	owner = "SIM-P2.1z4-v1",
	version = "7d626d84-2c77-48ac-b1b4-018804198300",
	id = { owner, probeAt: m, version },
	h = (i: number) => i.toString(16).padStart(64, "0");
const tick = {
	type: "TICK",
	at: m,
	...id,
	scheduledTime: m,
	image:
		"sha256:76f0ba6d86be08f5d80e837bb1e1fb140c78bf381470ef2b1e45588830a3bdaa",
} as const;
const start = {
	type: "START",
	at: m + 10,
	alarmAt: m + 360000,
	running: false,
} as const;
const ready = {
	type: "READY",
	at: m + 1000,
	attempts: 30,
	status: 403,
	bytes: 0,
} as const;
const reserved = step(init(), tick),
	starting = step(reserved, start),
	running = step(starting, ready);
function frame(s: State, at = s.at) {
	const seq = s.seq + 1,
		kind = seq === 5 || seq === 6 ? "BOOK" : seq % 2 ? "CANDIDATE" : "PUBLISH",
		requestHash = h(10 + seq);
	const reserve = {
		type: "RESERVE",
		at,
		seq,
		kind,
		generation: s.generation,
		revision: s.revision + Number(kind !== "BOOK"),
		parentHash: s.bookHash,
		requestHash,
	} as const;
	const pending = step(s, reserve);
	const ack = {
		type: "ACK",
		at: at + 1,
		seq,
		requestHash,
		responseHash: h(30 + seq),
		bookHash: seq === 5 ? s.bookHash : (s.candidateHash ?? h(seq)),
		sale: seq === 6,
	} as const;
	return { reserve, pending, ack, next: step(pending, ack) };
}
const c1 = frame(running),
	p1 = frame(c1.next),
	c2 = frame(p1.next),
	p2 = frame(c2.next),
	cp = p2.next;
const resume = {
	type: "RESUME",
	at: cp.at,
	...id,
	root: h(50),
	generation: 3,
	bookHash: cp.bookHash,
} as const;
const resumed = step(cp, resume),
	miss = frame(resumed),
	sold = frame(miss.next),
	c3 = frame(sold.next),
	p3 = frame(c3.next),
	sealed = p3.next;
const stop = { type: "STOP", at: sealed.at, ...id, root: h(51) } as const,
	stopping = step(sealed, stop),
	closed = {
		type: "CLOSED",
		at: stop.at + 1,
		alarmAt: null,
		running: false,
		inFlight: false,
	} as const,
	ended = step(stopping, closed);
describe("P2.1z4 admission and deadlines", () => {
	it("pins the exact numeric UTC minute and accepts arrivals only on [M,M+60s)", () => {
		const end = Date.UTC(2026, 11, 31);
		for (const n of [m, end - 60000]) {
			expect(inspect(n, n, n)).toBe("ADMIT");
			expect(inspect(n, n, n + 59999)).toBe("ADMIT");
			expect(inspect(n, n, n + 60000)).toBe("REFUSED");
		}
		for (const n of [m - 60000, m + 1, end])
			expect(inspect(n, n, n)).toBe("REFUSED");
		expect(inspect(m, m + 53000, m + 53833)).toBe("ADMIT");
		expect(inspect(m, m + 59999, m + 59999)).toBe("ADMIT");
		expect(inspect(m, m + 60000, m + 60000)).toBe("REFUSED");
		for (const n of [m - 1, m + 11, m + 0.5, NaN])
			expect(inspect(m, n, m + 10)).toBe("REFUSED");
		for (const n of [m - 1, m + 0.1, Infinity])
			expect(inspect(m, m, n)).toBe("REFUSED");
		for (const n of [String(m), null, undefined])
			expect(inspect(n, m, m)).toBe("REFUSED");
		expect(step(init(), { ...tick, at: m + 60000 })).toMatchObject({
			phase: "idle",
			code: "REFUSED",
		});
	});
	it("binds only the synthetic owner, pinned image and actual worker UUID; no repeat or rearm", () => {
		for (const patch of [
			{ owner: "SIM-P2.1z2" },
			{ image: tick.image.slice(7) },
			{ version: "latest" },
		])
			expect(step(init(), { ...tick, ...patch }).code).toBe("INVALID_CONFIG");
		expect(reserved).toMatchObject({
			...id,
			phase: "reserved",
			run: owner,
			generation: 1,
			bookHash: h(0),
		});
		for (const s of [
			reserved,
			starting,
			running,
			c1.pending,
			cp,
			sealed,
			stopping,
			ended,
		])
			expect(step(s, tick)).toBe(s);
		expect(step(init(), { type: "RESET", at: m }).generation).toBe(2);
		expect(step(reserved, { type: "RESET", at: m })).toBe(reserved);
		expect(step(starting, start).phase).toBe("failed");
	});
	it("requires the exact backup alarm and stopped container; start by M+90s and empty 403 before start+30s", () => {
		for (const patch of [{ running: true }, { alarmAt: m + 359999 }])
			expect(step(reserved, { ...start, ...patch }).code).toBe("INVALID_PROOF");
		expect(step(reserved, { ...start, at: m + 90000 }).code).toBe("EXPIRED");
		const last = step(reserved, { ...start, at: m + 89999 });
		expect(step(last, { ...ready, at: last.startedAt + 29999 }).phase).toBe(
			"running",
		);
		expect(step(last, { ...ready, at: last.startedAt + 30000 }).code).toBe(
			"EXPIRED",
		);
		for (const patch of [
			{ attempts: 0 },
			{ attempts: 31 },
			{ attempts: 1.5 },
			{ status: 200 },
			{ bytes: 1 },
		])
			expect(step(starting, { ...ready, ...patch }).code).toBe("INVALID_PROOF");
	});
	it("bounds each request and seals strictly before M+300s", () => {
		for (const { pending, ack } of [c1, p1, miss]) {
			const at =
				pending.at + (pending.pending?.kind === "CANDIDATE" ? 50000 : 2000);
			expect(step(pending, { ...ack, at: at - 1 }).phase).toBe("running");
			expect(step(pending, { ...ack, at }).code).toBe("EXPIRED");
		}
		expect(step(cp, { ...resume, at: m + 300000 }).code).toBe("EXPIRED");
		const last = frame(c3.next, m + 299998);
		expect(last.next.phase).toBe("sealed");
		expect(step(last.pending, { ...last.ack, at: m + 300000 }).code).toBe(
			"EXPIRED",
		);
	});
	it("rejects unknown events, malformed payloads, unrecognized codes and regressed time", () => {
		for (const event of [
			{ ...tick, run: owner },
			{ type: "ARM", at: m },
			{ type: "FAIL", at: m, code: "dynamic" },
			{ type: "STOP", at: m, root: h(1) },
			{ type: "TICK", at: m },
		])
			expect(step(init(), event as Event).code).toBe("INVALID_PROOF");
		for (const at of [m, NaN, ready.at + 0.5])
			expect(step(running, { ...c1.reserve, at }).code).toBe("INVALID_TIME");
	});
});
describe("P2.1z4 confirmed exchange sequence", () => {
	it("ties every request to its generation, parent and expected revision; no retries", () => {
		for (const patch of [
			{ seq: 2 },
			{ requestHash: h(0) },
			{ kind: "PUBLISH" as const },
			{ revision: 2 },
			{ generation: 2 },
			{ parentHash: h(1) },
		])
			expect(step(running, { ...c1.reserve, ...patch }).code).toBe("MISMATCH");
		expect(step(c1.pending, c1.reserve).code).toBe("INVALID_PROOF");
		expect(step(c1.next, c1.ack).code).toBe("INVALID_PROOF");
		for (const patch of [
			{ seq: 2 },
			{ requestHash: h(99) },
			{ responseHash: "invalid" },
			{ responseHash: c1.reserve.requestHash },
			{ sale: true },
			{ bookHash: h(0) },
		])
			expect(step(c1.pending, { ...c1.ack, ...patch }).code).toBe("MISMATCH");
		expect(step(p1.pending, { ...p1.ack, bookHash: h(90) }).code).toBe(
			"MISMATCH",
		);
	});
	it("pauses only on ACK 4; resumes once on the same head and supervisor", () => {
		expect(cp).toMatchObject({
			phase: "checkpoint",
			seq: 4,
			generation: 3,
			revision: 2,
			bookHash: h(3),
			pending: null,
		});
		expect(step(cp, miss.reserve).code).toBe("INVALID_PROOF");
		expect(step(resumed, resume).code).toBe("INVALID_PROOF");
		expect(step(c2.next, resume).code).toBe("INVALID_PROOF");
		for (const patch of [
			{ owner: "other" },
			{ version: "other" },
			{ probeAt: m + 60000 },
			{ generation: 2 },
			{ bookHash: h(99) },
			{ root: h(0) },
		])
			expect(step(cp, { ...resume, ...patch }).code).toBe("MISMATCH");
		expect(resumed).toMatchObject({
			generation: 3,
			checkpointRoot: resume.root,
			bookHash: cp.bookHash,
		});
	});
	it("requires unchanged BOOK 5 and exactly one sale at 6, preserves the sold parent for C3", () => {
		expect(miss.next).toMatchObject({
			seq: 5,
			sales: 0,
			bookHash: cp.bookHash,
			generation: 3,
		});
		expect(sold.next).toMatchObject({
			seq: 6,
			sales: 1,
			bookHash: h(6),
			generation: 4,
		});
		for (const { pending, ack } of [miss, sold, c3, p3])
			expect(step(pending, { ...ack, sale: !ack.sale }).code).toBe("MISMATCH");
		expect(step(miss.pending, { ...miss.ack, bookHash: h(8) }).code).toBe(
			"MISMATCH",
		);
		expect(
			step(sold.pending, { ...sold.ack, bookHash: cp.bookHash }).code,
		).toBe("MISMATCH");
		expect(
			step(sold.next, { ...c3.reserve, parentHash: cp.bookHash }).code,
		).toBe("MISMATCH");
		expect(step(sold.next, { ...c3.reserve, generation: 3 }).code).toBe(
			"MISMATCH",
		);
		expect(sealed).toMatchObject({
			phase: "sealed",
			seq: 8,
			generation: 5,
			revision: 3,
			sales: 1,
		});
	});
	it("requires independent STOP and verified shutdown strictly before M+345s", () => {
		expect(step(sealed, closed).code).toBe("INVALID_PROOF");
		expect(step(sealed, { type: "STOP", at: sealed.at }).phase).toBe("halted");
		for (const patch of [
			{ owner: "other" },
			{ version: "other" },
			{ probeAt: m + 60000 },
			{ root: resume.root },
			{ root: h(0) },
		])
			expect(step(sealed, { ...stop, ...patch }).code).toBe("MISMATCH");
		for (const patch of [{ running: true }, { inFlight: true }, { alarmAt: 0 }])
			expect(step(stopping, { ...closed, ...patch }).code).toBe(
				"SHUTDOWN_FAILED",
			);
		expect(step(sealed, { ...stop, at: m + 345000 }).code).toBe("EXPIRED");
		expect(step(stopping, { ...closed, at: m + 345000 }).code).toBe("EXPIRED");
		expect(step(stopping, { ...closed, at: m + 344999 }).code).toBe("RECORDED");
		expect(ended).toMatchObject({
			phase: "ended",
			code: "RECORDED",
			sales: 1,
			stopRoot: stop.root,
			checkpointRoot: resume.root,
		});
	});
	it("permits a veto before admission or in flight; no late evidence can reopen any terminal", () => {
		for (const s of [
			init(),
			reserved,
			c1.pending,
			cp,
			sold.next,
			p3.pending,
			stopping,
		])
			for (const type of [
				"WATCH_LOST",
				"UNCERTAIN",
				"ALARM",
				"STOP",
			] as const) {
				const v = step(
					s,
					type === "STOP" ? { type: "STOP", at: s.at } : { type, at: s.at },
				);
				expect(v).toMatchObject({
					phase: "halted",
					code: type === "ALARM" ? "EXPIRED" : type,
					sales: s.sales,
					bookHash: s.bookHash,
					pending: null,
				});
				expect(step(v, tick)).toBe(v);
				expect(step(v, closed)).toBe(v);
			}
		for (const v of [
			ended,
			step(sealed, { type: "FAIL", code: "MISMATCH", at: sealed.at }),
			step(stopping, { type: "ALARM", at: m + 360000 }),
		]) {
			expect(step(v, { type: "RESET", at: v.at })).toBe(v);
			expect(step(v, stop)).toBe(v);
			expect(v.sales).toBe(1);
		}
	});
});
