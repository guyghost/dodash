import { expect, it } from "vitest";
import { settlementEvents } from "./paper-stop-settlement.fixture.js";
import {
	initialStopSettlement,
	resolveStopSettlement,
} from "./paper-stop-settlement.js";
import { createStopSettlementActor } from "./paper-stop-settlement.machine.js";

for (const id of ["control", "eth", "xrp", "both", "shallow"] as const)
	it(`V1 — l’acteur rejoue ${id} et fige les comptes`, () => {
		const actor = createStopSettlementActor().start();
		let s = initialStopSettlement();
		const events = settlementEvents(id);
		for (const event of [...events, ...events, { type: "FAIL" }] as const) {
			actor.send(event);
			s = resolveStopSettlement(s, event);
			expect(actor.getSnapshot().context.control).toEqual(s);
			expect(actor.getSnapshot().value).toBe(s.status);
		}
		expect(s.status).toBe(id === "shallow" ? "halted" : "ended");
		expect(s.balances).toEqual(events[1].balances);
		expect(s.fills).toEqual(events[1].fills);
		actor.stop();
	});
