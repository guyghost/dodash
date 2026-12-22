import { describe, expect, it } from "vitest";
import {
	initialPaperStopContinuity,
	resolvePaperStopContinuity,
} from "./paper-stop-continuity.js";
import { createPaperStopContinuity } from "./paper-stop-continuity.machine.js";
import type { PaperStopContinuityEvent as Event } from "./paper-stop-continuity.types.js";

const productId = "SOL-USD",
	closeAt = Date.UTC(2027, 1, 2, 10);
const start = {
	type: "PUBLISH",
	productId,
	revision: 12,
	closeAt,
	publishedAt: closeAt + 295000,
	position: { side: "LONG", quantity: 1, stop: 99, enteredAt: closeAt },
} as const;
const update = {
	...start,
	revision: 13,
	closeAt: closeAt + 300000,
	publishedAt: closeAt + 305000,
	position: { ...start.position, stop: 100 },
};
const miss = (slotAt: number, revision = 12) =>
	({ type: "MISS", productId, slotAt, revision }) as const;
function parity(events: Event[]) {
	const a = createPaperStopContinuity(productId).start();
	let s = initialPaperStopContinuity(productId);
	try {
		for (const event of events) {
			s = resolvePaperStopContinuity(s, event);
			a.send(event);
			expect(a.getSnapshot().value).toBe(s.status);
			expect(a.getSnapshot().context.relay).toEqual(s);
		}
		return s;
	} finally {
		a.stop();
	}
}
describe("V2: état XState identique au cœur", () => {
	it("poursuit après clôture, bascule puis réinitialise après HALT", () => {
		const path = [
			start,
			miss(closeAt + 295000),
			miss(closeAt + 300000),
			update,
			miss(closeAt + 305000, 13),
		] as const;
		expect(parity([...path]).fast.misses).toBe(3);
		expect(parity([...path, { type: "HALT" }, start]).status).toBe("halted");
		expect(
			parity([...path, { type: "HALT" }, { type: "RESET" }, start]).status,
		).toBe("watching");
	});
	it("reste en échec jusqu’à RESET et accepte la révocation", () => {
		const bad = { ...update, revision: 14 };
		expect(parity([start, bad, start]).status).toBe("failed");
		expect(
			parity([
				start,
				bad,
				{ type: "RESET" },
				start,
				{ ...update, position: null },
			]).status,
		).toBe("flat");
	});
});
