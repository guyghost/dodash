import { describe, expect, it } from "vitest";
import {
	cycle,
	finish,
	flat,
	hash,
	l2,
	open,
	quote,
	send,
} from "./paper-stop-autonomous.fixture.js";
import type {
	PaperStopAutonomousEvent as Economic,
	PaperStopAutonomousState as State,
} from "./paper-stop-autonomous.js";
import {
	type PaperStopReplayEvent as Event,
	initialPaperStopReplayCheckpoint,
	resolvePaperStopReplayCheckpoint,
} from "./paper-stop-autonomous-replay.js";
import { createPaperStopReplayCheckpoint } from "./paper-stop-autonomous-replay.machine.js";
import { armed, confirmed } from "./paper-stop-autonomous-signed.fixture.js";
import {
	resolveSignedReplayCut as cut,
	type AutonomousSignedDayHead as Head,
} from "./paper-stop-autonomous-signed.js";
import { STOP_DAY } from "./paper-stop-day.js";

// Real signed economic transitions. The test only supplies sequence labels and
// stand-in roots; proving their hash chain and receipts belongs to the shell.
function head(state: State, seq: number): Head {
	return { state, seq, owner: state.owner!, root: hash(seq) };
}
const events: Economic[] = [];
const publications: Head[] = [];
let day = armed;
for (let i = 1; i <= STOP_DAY.count; i++) {
	day = cycle(day, i === 1 ? open() : flat, events);
	publications.push(head(day, events.length + 1));
	if (i === 1) {
		day = send(day, l2(day), events);
		day = send(day, quote(day.inFlight[0]!, true), events);
	}
}
const first = publications[0]!,
	second = publications[1]!,
	penultimate = publications.at(-2)!,
	last = publications.at(-1)!;
const end = head(send(day, finish(day)), last.seq + 1);
function recover(previous: Head) {
	const state = send(previous.state, {
		type: "RECOVER",
		now: previous.state.lastAt + 1,
		owner: "replacement",
		verified: true,
	});
	return head(state, previous.seq + 1);
}
function change(h: Head, patch: Partial<State>): Head {
	return { ...h, state: { ...h.state, ...patch } };
}

describe("P2.1z9 V5 signed DAY replay cuts", () => {
	it("holds C1, cuts C1 at C2 despite a sale, and only freezes after C288", () => {
		expect(cut(null, first)).toBe("HOLD");
		expect(second.state.generation - first.state.generation).toBe(2);
		expect(cut(first, second)).toBe("PREFIX");
		expect(cut(penultimate, last)).toBe("PREFIX");
		expect(cut(last, end)).toBe("FREEZE");
		for (const [before, after] of [
			[null, second],
			[null, end],
			[null, confirmed.head],
			[first, end],
			[penultimate, end],
			[end, end],
			[first, publications[2]!],
		] as const)
			expect(cut(before, after)).toBe("INVALID_JOURNAL");
	});
	it("starts fresh at a recovery from revision 0 through 287, never from closing C288", () => {
		const zero = recover(confirmed.head),
			late = recover(penultimate);
		for (const h of [zero, recover(first), late])
			expect(cut(null, h)).toBe("HOLD");
		expect(cut(null, recover(last))).toBe("INVALID_JOURNAL");
		expect(cut(penultimate, late)).toBe("INVALID_JOURNAL");
		expect(cut(late, last)).toBe("INVALID_JOURNAL");
		// Drive the next publication with the replacement owner and its own token.
		let s = late.state;
		for (const event of events.slice(penultimate.seq - 1)) {
			const e = "owner" in event ? { ...event, owner: late.owner } : event;
			s = send(s, "token" in e ? { ...e, token: s.token! } : e);
		}
		const resumed = head(s, last.seq + 1);
		expect(cut(late, resumed)).toBe("PREFIX");
		expect(
			cut(
				resumed,
				head(send(s, { ...finish(s), owner: late.owner }), resumed.seq + 1),
			),
		).toBe("FREEZE");
	});
	it("rejects duplicate or regressive sequences, foreign heads, simulation and changed launch identity", () => {
		for (const h of [
			first,
			{ ...second, seq: first.seq },
			{ ...second, seq: first.seq - 1 },
			{ ...second, root: first.root },
			{ ...second, owner: "other" },
			change(second, { hash: hash(100) }),
			change(second, { run: "other" }),
			change(second, { simulated: true }),
			change(second, { mode: "CONTINUOUS" }),
			change(second, { leaseUntil: second.state.leaseUntil + 1 }),
			change(second, { generation: first.state.generation + 1 }),
			change(second, { code: "WATCH" }),
			{ ...change(second, { owner: "other" }), owner: "other" },
		])
			expect(cut(first, h)).toBe("INVALID_JOURNAL");
		expect(cut(change(first, { simulated: true }), second)).toBe(
			"INVALID_JOURNAL",
		);
		expect(cut(null, { ...first, root: hash(0) })).toBe("INVALID_JOURNAL");
	});
	it("requires the FINISH identity, state and exact economics, not simply revision 288", () => {
		for (const patch of [
			{ bookHash: hash(500) },
			{ generation: day.generation + 1 },
			{ publishedAt: day.publishedAt! - 1 },
			{ summary: { ...day.summary, sales: 0 } },
			{ status: "ended", code: "COMPLETE" },
			{ status: "watching", code: "PUBLISHED" },
		] as const)
			expect(cut(last, change(end, patch))).toBe("INVALID_JOURNAL");
	});
	it("keeps XState and the unchanged verifier in parity through C287 and the final suffix", () => {
		const actor = createPaperStopReplayCheckpoint().start();
		let s = initialPaperStopReplayCheckpoint();
		function emit(e: Event) {
			s = resolvePaperStopReplayCheckpoint(s, e);
			actor.send(e);
			const snapshot = actor.getSnapshot();
			expect(snapshot.context.control).toEqual(s);
			expect(snapshot.value).toBe(s.status);
		}
		const binding = {
			manifest: armed.hash,
			generation: armed.generation,
			root: hash(99999),
		};
		const tip = (h: Head) => ({
			seq: h.seq,
			head: h.root,
			bookHash: h.state.bookHash,
			ackAt: h.state.lastAt,
		});
		try {
			emit({
				type: "OPEN",
				binding,
				now: armed.lastAt,
				deadline: armed.leaseUntil,
			});
			let previous: Head | null = null;
			for (const current of publications) {
				const decision = cut(previous, current);
				if (previous === null) expect(decision).toBe("HOLD");
				else {
					expect(decision).toBe("PREFIX");
					emit({
						type: "CHECKPOINT",
						binding,
						now: current.state.lastAt,
						tip: tip(previous),
						from: s.checkpoint?.seq ?? 0,
						parent: s.checkpoint?.head ?? binding.root,
						complete: false,
					});
				}
				previous = current;
			}
			expect(s.checkpoint).toEqual(tip(penultimate));
			expect(s.status).toBe("following");
			expect(cut(previous, end)).toBe("FREEZE");
			const now = end.state.lastAt;
			emit({ type: "FREEZE", binding, now, tip: tip(end) });
			expect(s.status).toBe("draining");
			emit({
				type: "CAUGHT_UP",
				binding,
				now,
				tip: tip(end),
				parent: penultimate.root,
				from: penultimate.seq,
				complete: true,
			});
			expect(s.status).toBe("checked");
		} finally {
			actor.stop();
		}
	});
});
