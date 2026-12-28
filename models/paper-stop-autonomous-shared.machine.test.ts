import { expect, it } from "vitest";
import {
	type AutonomousSharedProbeEvent as Event,
	initialAutonomousSharedProbe,
	autonomousSharedProbeOwner as owner,
	resolveAutonomousSharedProbe,
} from "./paper-stop-autonomous-shared.js";
import { createAutonomousSharedProbeActor } from "./paper-stop-autonomous-shared.machine.js";
import { STOP_DAY } from "./paper-stop-day.js";

const probeAt = Date.UTC(2026, 11, 30, 23, 55),
	sentAt = probeAt + 60000,
	at = sentAt + 500;
const tick = {
	type: "TICK",
	probeAt,
	scheduledTime: probeAt - 11000,
	at: probeAt - 9745,
	owner,
	version: "22222222-2222-4222-8222-222222222222",
} as const;
const results = STOP_DAY.products.flatMap((productId) =>
	(["CANDLE", "L2"] as const).map(
		(family) =>
			({
				type: "RESULT",
				family,
				productId,
				at,
				sentAt,
				receivedAt: family === "L2" ? sentAt + 100 : at,
				bookAt: family === "L2" ? sentAt : null,
			}) as const,
	),
);
function parity(events: Event[]) {
	const actor = createAutonomousSharedProbeActor().start();
	let s = initialAutonomousSharedProbe();
	for (const e of events) {
		s = resolveAutonomousSharedProbe(s, e);
		actor.send(e);
		expect(actor.getSnapshot().context.control).toEqual(s);
		expect(actor.getSnapshot().value).toBe(s.phase);
	}
	actor.stop();
	return s;
}
it("V1: accepts second 49 of the early Cron but not the old close or a late owner", () => {
	expect(parity([tick]).phase).toBe("reserved");
	expect(parity([{ ...tick, scheduledTime: probeAt, at: probeAt }]).code).toBe(
		"INVALID_TIME",
	);
	expect(parity([{ ...tick, at: probeAt + 45001 }]).code).toBe("EXPIRED");
	expect(parity([tick, { type: "DISPATCH", at: sentAt - 1 }]).code).toBe(
		"INVALID_TIME",
	);
});
it("matches the reducer for unordered replies and records only after SEAL", () => {
	const events: Event[] = [tick, { type: "DISPATCH", at: sentAt }, ...results];
	expect(parity(events)).toMatchObject({
		phase: "reading",
		code: "READING",
		results,
	});
	expect(parity([...events, { type: "SEAL", at }, tick])).toMatchObject({
		phase: "ended",
		code: "RECORDED",
		results,
	});
});
it("matches the reducer after duplicate reservation or a veto in flight", () => {
	expect(parity([tick, tick])).toMatchObject({
		phase: "failed",
		code: "MISMATCH",
	});
	expect(
		parity([
			tick,
			{ type: "DISPATCH", at: sentAt },
			{ type: "RATE_LIMIT", at },
			...results,
		]),
	).toMatchObject({ phase: "halted", code: "RATE_LIMIT", results: [] });
});
