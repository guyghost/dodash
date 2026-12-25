import { expect, it } from "vitest";
import {
	book,
	eth,
	fill,
	frame,
	publish,
	xrp,
} from "./paper-stop-depth-settlement.fixture.js";
import {
	initialStopDepthSettlement,
	resolveStopDepthSettlement,
} from "./paper-stop-depth-settlement.js";
import { createStopDepthSettlementActor } from "./paper-stop-depth-settlement.machine.js";
import type { StopDepthSettlementEvent } from "./paper-stop-depth-settlement.types.js";

it("replays detached JSON through the same XState and reducer states, including two consecutive steps", () => {
	const actor = createStopDepthSettlementActor().start();
	let s = initialStopDepthSettlement();
	function send(event: StopDepthSettlementEvent) {
		actor.send(JSON.parse(JSON.stringify(event)));
		s = resolveStopDepthSettlement(s, event);
		expect(actor.getSnapshot().context.control).toEqual(s);
		expect(actor.getSnapshot().value).toBe(s.status);
	}
	send(publish);
	send(frame(eth));
	send(frame(xrp, 99));
	send({ type: "SEAL" });
	send({ type: "SETTLED", fills: [fill(eth)] });
	send({ type: "ADVANCE" });
	send({ type: "STEP_VERIFIED", book: book(16, s.pockets) });
	send({ type: "NEXT_VERIFIED", book: book(17, s.pockets) });
	send(publish);
	expect(s.status).toBe("ended");
	send({ type: "RESET" });
	send({ type: "HALT" });
	send({ type: "RESET" });
	send({ type: "SEAL" });
	actor.stop();
});
