import { expect, it } from "vitest";
import {
	begin,
	eth,
	frame,
	publish,
	result,
	slotAt,
	xrp,
} from "./paper-stop-portfolio.fixture.js";
import {
	initialStopPortfolio,
	resolveStopPortfolio,
} from "./paper-stop-portfolio.js";
import { createStopPortfolioActor } from "./paper-stop-portfolio.machine.js";

it("V1 — l’acteur rejoue la réservation et fige les quatre issues", () => {
	for (const [status, event] of [
		["accepted", frame(eth, false)],
		["reconcileRequired", frame(eth)],
		["halted", frame(eth, true, 1)],
		["failed", frame("BTC-USD")],
	] as const) {
		const actor = createStopPortfolioActor().start();
		let s = initialStopPortfolio();
		for (const e of [
			publish,
			begin,
			event,
			frame(xrp, false),
			result,
			{ type: "HALT", now: slotAt + 31_000 },
			publish,
		] as const) {
			actor.send(e);
			s = resolveStopPortfolio(s, e);
			expect(actor.getSnapshot().context.control).toEqual(s);
			expect(actor.getSnapshot().value).toBe(s.status);
		}
		expect(s.status).toBe(status);
		actor.stop();
	}
});
