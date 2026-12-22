import { expect, it } from "vitest";
import {
	initialPaperStopCloud,
	resolvePaperStopCloud,
} from "./paper-stop-cloud.js";
import { createPaperStopCloud } from "./paper-stop-cloud.machine.js";
import type { PaperStopCloudEvent } from "./paper-stop-cloud.types.js";

const productId = "SOL-USD",
	sessionId = "LOCAL-STOP-SOL-USD";
const identity = { sessionId, productId };
const start = Date.UTC(2026, 0, 1);
const position = {
	side: "LONG" as const,
	quantity: 1,
	enteredAt: start,
	stop: 99,
};
function parity(events: PaperStopCloudEvent[]) {
	const actor = createPaperStopCloud(sessionId, productId).start();
	let cloud = initialPaperStopCloud(sessionId, productId);
	try {
		for (const event of events) {
			cloud = resolvePaperStopCloud(cloud, event);
			actor.send(event);
			expect(actor.getSnapshot().value).toBe(cloud.status);
			expect(actor.getSnapshot().context.cloud).toEqual(cloud);
		}
		return cloud;
	} finally {
		actor.stop();
	}
}
const first = {
	...identity,
	type: "PUBLISH" as const,
	position,
	revision: 12,
	closeAt: start,
	publishedAt: start + 90000,
};
const reserve = {
	...identity,
	type: "RESERVE" as const,
	revision: 12,
	slotAt: first.publishedAt,
};
it("V1: four publications and 222 individual reservations agree with the pure model", () => {
	const events: PaperStopCloudEvent[] = [];
	for (let i = 0; i < 4; i++) {
		const closeAt = start + i * 300000;
		const revision = 12 + i;
		events.push({ ...first, revision, closeAt, publishedAt: closeAt + 90000 });
		for (
			let slotAt = closeAt + 90000;
			slotAt < Math.min(closeAt + 390000, start + 1200000);
			slotAt += 5000
		) {
			events.push(
				{ ...reserve, slotAt, revision },
				{ ...reserve, type: "UNAVAILABLE", slotAt, revision },
			);
		}
	}
	events.push({ ...identity, type: "END", now: start + 1200000 });
	expect(parity(events)).toMatchObject({
		status: "ended",
		attempts: 222,
		sharedAttempts: 74,
	});
});
it("V1: flat, veto, cold reservation loss, rejection and reset follow the same actor path", () => {
	expect(parity([{ ...first, position: null }]).status).toBe("flat");
	for (const type of ["STOP", "RATE_LIMIT", "RECOVER"] as const) {
		const events: PaperStopCloudEvent[] = [
			first,
			reserve,
			{ ...identity, type, now: reserve.slotAt + 1 },
			first,
		];
		expect(parity(events).status).toBe("halted");
		expect(parity([...events, { type: "RESET" }, first]).status).toBe("failed");
	}
	expect(parity([first, { ...reserve, revision: 13 }]).status).toBe("failed");
});
