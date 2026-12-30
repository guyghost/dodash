import { expect, it } from "vitest";
import {
	type EarlyHandoffEvent as Event,
	initialEarlyHandoff as initial,
	resolveEarlyHandoff as step,
} from "./paper-stop-autonomous-handoff.js";

const S = Date.UTC(2026, 11, 30),
	qualifiedAt = S - 7200000,
	issued = S - 1800000,
	observed = S - 360000,
	until = S - 60000;
const qualificationHash = "a".repeat(64),
	sessionHash = "b".repeat(64),
	other = "c".repeat(64);
const audit = {
	type: "AUDIT_CHECKED",
	now: qualifiedAt,
	qualifiedAt,
	qualificationHash,
	reservations: [],
} as const;
const bind = {
	type: "CHALLENGE_BOUND",
	now: issued,
	qualificationHash,
	sessionHash,
	watchUntil: until,
} as const;
const commands = [
	"COMMAND",
	"REMOTE",
	"CALENDAR",
	"PILOT",
	"ARTIFACT",
	"NUMERIC_PARITY",
	"WATCH",
	"STOP",
	"BUDGET",
	"APPROVAL",
] as const;
const observer = {
	type: "ROLE_CHECKED",
	sessionHash,
	role: "OBSERVER",
	observedAt: observed,
	now: observed,
} as const;
const start = (now: number) =>
	({ type: "DELIVERY_STARTED", now, sessionHash }) as const;
const finish = (now: number) =>
	({ type: "DELIVERY_CHECKED", now, sessionHash }) as const;
const responses = (now: number) => [
	...commands.map(
		(role) => ({ type: "ROLE_CHECKED", role, sessionHash, now }) as const,
	),
	{ ...observer, now, observedAt: now },
];
const audited = step(initial(), audit),
	collecting = step(audited, bind);
const assembled = responses(observed).reduce(step, collecting);

it("K1: only a valid first calendar and audit digest remove AUDITOR; no reservation or proof is retained", () => {
	expect(initial().missing).toEqual(["AUDITOR", ...commands, "OBSERVER"]);
	expect(audited).toMatchObject({
		phase: "audited",
		reason: null,
		missing: [...commands, "OBSERVER"],
		marginMs: null,
		startAt: S,
	});
	expect(audited).not.toHaveProperty("reservations");
	const conflict = { archiveStart: S, lastDueAt: S + 1 };
	for (const bad of [
		{ ...audit, qualifiedAt: qualifiedAt + 1 },
		{ ...audit, reservations: [conflict] },
		{ ...audit, qualificationHash: "0".repeat(64) },
		{ ...audit, qualificationHash: qualificationHash.toUpperCase() },
		{ ...audit, now: S },
	]) {
		const state = step(initial(), bad);
		expect(state.phase).toBe("failed");
		expect(state.missing).toContain("AUDITOR");
	}
});

it("K1: challenge at S−30 min inclusive, bound once, strictly before S and watch, with no premature 300s cap", () => {
	expect(collecting).toMatchObject({
		phase: "collecting",
		marginMs: until - issued,
	});
	for (const [now, phase] of [
		[issued - 1, "failed"],
		[issued, "collecting"],
		[issued + 1, "collecting"],
		[S - 1, "collecting"],
		[S, "failed"],
		[S + 1, "failed"],
	] as const)
		expect(step(audited, { ...bind, now, watchUntil: S + 1 }).phase).toBe(
			phase,
		);
	expect(step(audited, { ...bind, watchUntil: issued }).reason).toBe("EXPIRED");
	expect(step(audited, { ...bind, qualificationHash: other }).reason).toBe(
		"CONFLICT",
	);
	expect(step(collecting, bind).reason).toBe("CONFLICT");
});

it("K1: every missing role blocks delivery and counting any role twice is a conflict", () => {
	const all = responses(observed);
	for (const item of all) {
		const partial = all.filter((e) => e !== item).reduce(step, collecting);
		expect(partial.missing).toEqual([item.role]);
		expect(step(partial, start(S - 100000)).reason).toBe("INCOMPLETE");
		expect(step(step(collecting, item), item).reason).toBe("CONFLICT");
		expect(step(partial, item)).toEqual(assembled);
	}
	expect([...all].reverse().reduce(step, collecting)).toEqual(assembled);
	expect(assembled).toMatchObject({
		phase: "assembled",
		marginMs: 300000,
		reason: null,
		missing: [],
	});
	expect(Object.isFrozen(assembled) && Object.isFrozen(assembled.missing)).toBe(
		true,
	);
});

it("K1: only OBSERVER must carry an observation, from issue to verification, covering at most 300s", () => {
	const short = step(audited, { ...bind, watchUntil: issued + 300000 });
	expect(
		step(short, { ...observer, observedAt: issued, now: issued }).phase,
	).toBe("collecting");
	expect(
		step(short, { ...observer, observedAt: issued - 1, now: issued }).reason,
	).toBe("INVALID_TIME");
	expect(
		step(collecting, { ...observer, observedAt: observed - 1 }).reason,
	).toBe("INVALID_TIME");
	expect(
		step(collecting, { ...observer, observedAt: observed + 1 }).reason,
	).toBe("INVALID_TIME");
	expect(
		step(collecting, {
			...observer,
			observedAt: observed + 1,
			now: observed + 2,
		}).phase,
	).toBe("collecting");
	expect(step(collecting, { ...observer, now: until }).reason).toBe("EXPIRED");
	const invalid: unknown[] = [
		{ type: "ROLE_CHECKED", sessionHash, role: "OBSERVER", now: observed },
		{ ...observer, role: "COMMAND" },
		{ ...observer, signature: "raw" },
		{ ...observer, role: "unknown" },
		{ ...observer, sessionHash: "invalid" },
	];
	for (const e of invalid)
		expect(step(collecting, e as Event).reason).toBe("INVALID_PROOF");
});

it("K1: session, phase and monotonic clock cannot change during collection or delivery", () => {
	expect(step(assembled, finish(until - 1)).reason).toBe("CONFLICT");
	const checking = step(assembled, start(until - 2));
	expect(step(checking, start(until - 1)).reason).toBe("CONFLICT");
	for (const [state, event] of [
		[collecting, observer],
		[assembled, start(until - 2)],
		[checking, finish(until - 1)],
	] as const) {
		expect(step(state, { ...event, sessionHash: other }).reason).toBe(
			"CONFLICT",
		);
		for (const now of [state.at - 1, state.at + 0.5, NaN])
			expect(step(state, { ...event, now }).reason).toBe("INVALID_TIME");
	}
	expect(step(checking, { type: "RESET" }).reason).toBe("CONFLICT");
});

it("K1: delivery starts strictly after S−300s; acceptance is a separate checked event", () => {
	for (const delta of [-1, 0, 1])
		expect(step(assembled, start(S - 300000 + delta)).phase).toBe(
			delta === 1 ? "checking" : "failed",
		);
});

it.each([observed, S - 120000])(
	"K1: both delivery samples expire at min(S, watchUntil), observation %i",
	(now) => {
		const watchUntil = now + 300000,
			end = Math.min(S, watchUntil);
		const ready = responses(now).reduce(
			step,
			step(audited, { ...bind, watchUntil }),
		);
		const checking = step(ready, start(end - 1));
		expect(checking).toMatchObject({ phase: "checking", marginMs: 1 });
		expect(step(checking, finish(end - 1))).toMatchObject({
			phase: "complete",
			reason: null,
			marginMs: 1,
		});
		for (const at of [end, end + 1]) {
			for (const state of [step(ready, start(at)), step(checking, finish(at))])
				expect(state).toMatchObject({
					phase: "failed",
					reason: "EXPIRED",
					marginMs: end - at,
				});
		}
	},
);
