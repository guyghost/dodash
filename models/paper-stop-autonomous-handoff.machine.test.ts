import { expect, it } from "vitest";
import {
	type EarlyHandoffEvent as Event,
	initialEarlyHandoff,
	resolveEarlyHandoff,
} from "./paper-stop-autonomous-handoff.js";
import { createEarlyHandoffActor } from "./paper-stop-autonomous-handoff.machine.js";

const S = Date.UTC(2027, 0, 1),
	qualifiedAt = S - 7200000,
	now = S - 120000;
const qualificationHash = "1".repeat(64),
	sessionHash = "2".repeat(64);
const trace: Event[] = [
	{
		type: "AUDIT_CHECKED",
		now: qualifiedAt,
		qualifiedAt,
		qualificationHash,
		reservations: [],
	},
	{
		type: "CHALLENGE_BOUND",
		now: S - 1800000,
		qualificationHash,
		sessionHash,
		watchUntil: now + 300000,
	},
];
for (const role of initialEarlyHandoff().missing) {
	if (role === "AUDITOR") continue;
	const base = { type: "ROLE_CHECKED", now, sessionHash } as const;
	trace.push(
		role === "OBSERVER"
			? { ...base, role, observedAt: now }
			: { ...base, role },
	);
}
trace.push(
	{ type: "DELIVERY_STARTED", now, sessionHash },
	{ type: "DELIVERY_CHECKED", now, sessionHash },
);
const veto = { type: "VETO", now } as const,
	reset = { type: "RESET" } as const;
function parity(events: Event[]) {
	const actor = createEarlyHandoffActor().start();
	let control = initialEarlyHandoff();
	try {
		for (const event of events) {
			control = resolveEarlyHandoff(control, event);
			actor.send(event);
			const snapshot = actor.getSnapshot();
			expect(snapshot.value).toBe(control.phase);
			expect(snapshot.context.control).toEqual(control);
		}
		return control;
	} finally {
		actor.stop();
	}
}
it("K1: actor and reducer agree at every phase, with STOP stable even against late confirmation", () => {
	for (let i = 0; i < trace.length; i++) {
		const before = trace.slice(0, i);
		const halted = parity([...before, veto, ...trace.slice(i)]);
		expect(halted).toMatchObject({ phase: "halted", reason: "STOP" });
		expect(resolveEarlyHandoff(halted, reset)).toEqual(initialEarlyHandoff());
	}
	expect(parity([...trace, veto])).toMatchObject({
		phase: "complete",
		reason: null,
	});
	expect(parity([...trace, reset])).toEqual(initialEarlyHandoff());
});
it("K1: rejection is closed and terminal, only a bare RESET creates a fresh bench", () => {
	const rejected = { type: "REJECTED", reason: "UNCERTAIN", now } as const;
	expect(parity([rejected, ...trace, veto])).toMatchObject({
		phase: "failed",
		reason: "UNCERTAIN",
	});
	expect(
		parity([{ ...rejected, reason: "raw exception" } as unknown as Event])
			.reason,
	).toBe("INVALID_PROOF");
	expect(parity([rejected, { ...reset, now } as Event]).phase).toBe("failed");
	expect(parity([veto, reset, rejected, reset])).toEqual(initialEarlyHandoff());
});
