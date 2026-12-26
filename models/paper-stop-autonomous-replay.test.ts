import { describe, expect, it } from "vitest";
import {
	resolvePaperStopReplayCheckpoint as apply,
	initialPaperStopReplayCheckpoint as initial,
} from "./paper-stop-autonomous-replay.js";

const root = "a".repeat(64),
	binding = { manifest: "b".repeat(64), generation: 1, root };
const first = {
	seq: 10,
	head: "c".repeat(64),
	bookHash: "d".repeat(64),
	ackAt: 1,
};
const tip = { ...first, seq: 14, head: "e".repeat(64), ackAt: 9 };
const open = { type: "OPEN", binding, now: 0, deadline: 10 } as const;
const checkpoint = {
	type: "CHECKPOINT",
	binding,
	from: 0,
	parent: root,
	tip: first,
	now: 2,
	complete: false,
} as const;
const freeze = { type: "FREEZE", binding, tip, now: 9 } as const;
const caught = {
	type: "CAUGHT_UP",
	binding,
	tip,
	from: first.seq,
	parent: first.head,
	now: 9,
	complete: true,
} as const;
const active = apply(initial(), open),
	prefix = apply(active, checkpoint),
	draining = apply(prefix, freeze);
describe("V4 immutable checkpoints", () => {
	it("checks a frozen suffix or the entire cold replay, never issuing financial authority", () => {
		const cold = apply(apply(active, freeze), {
			...caught,
			from: 0,
			parent: root,
		});
		expect(apply(draining, caught)).toEqual(cold);
		expect(cold).toMatchObject({
			status: "checked",
			code: "CHECKED",
			checkpoint: tip,
		});
		expect(apply(cold, open)).toBe(cold);
	});
	it("allows the last confirmed checkpoint to be frozen but never counted twice", () => {
		const final = apply(active, { ...checkpoint, tip, now: 9, complete: true });
		expect(final.status).toBe("following");
		expect(
			apply(apply(final, freeze), {
				...caught,
				from: tip.seq,
				parent: tip.head,
			}).status,
		).toBe("checked");
		expect(apply(prefix, checkpoint).status).toBe("halted");
	});
	it.each([
		[{ binding: { ...binding, generation: 2 } }, "INVALID_JOURNAL"],
		[{ binding: { ...binding, manifest: root } }, "INVALID_JOURNAL"],
		[{ binding: { ...binding, root: first.head } }, "INVALID_JOURNAL"],
		[{ from: first.seq + 1 }, "INCOMPLETE"],
		[{ parent: root }, "MISMATCH"],
		[{ tip: { ...tip, head: root } }, "MISMATCH"],
		[{ tip: { ...tip, bookHash: root } }, "MISMATCH"],
		[{ tip: { ...tip, seq: 15 } }, "MISMATCH"],
		[{ tip: { ...tip, ackAt: 10 } }, "UNCERTAIN"],
		[{ complete: false }, "INCOMPLETE"],
		[{ now: 10 }, "EXPIRED"],
		[{ now: 8 }, "INVALID_JOURNAL"],
	] as const)("rejects invalid proof %j with %s", (change, code) => {
		const result = apply(draining, { ...caught, ...change });
		expect(result.code).toBe(code);
		expect(apply(result, caught)).toBe(result);
	});
	it("rejects early catch-up, a rewritten prefix, and expiry even at OPEN", () => {
		expect(apply(prefix, caught).code).toBe("INVALID_JOURNAL");
		expect(
			apply(prefix, { ...freeze, tip: { ...first, head: root } }).code,
		).toBe("MISMATCH");
		expect(apply(initial(), { ...open, now: 10 }).code).toBe("EXPIRED");
	});
	it("halts on process loss or STOP even while draining; no late evidence overrides a veto", () => {
		for (const event of [
			{ type: "VETO", code: "UNCERTAIN", now: 9 },
			{ type: "STOP", now: 9 },
		] as const) {
			const veto = apply(draining, event);
			expect(veto.status).toBe("halted");
			expect(apply(veto, caught)).toBe(veto);
			expect(apply(veto, { type: "RESET", now: 10 })).toEqual(initial());
		}
	});
});
