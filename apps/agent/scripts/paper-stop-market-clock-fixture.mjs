import { relayQuote, T } from "./paper-stop-market-relay-fixture.mjs";

// Same two-level depth as P2.1v, but the delayed contact is one slot later.
export function marketClockQuote(slotAt, position, sentAt) {
	const frame =
		slotAt === T + 670000
			? relayQuote("second", T + 665000, position)
			: relayQuote("control", slotAt, position);
	return { ...frame, time: sentAt };
}
