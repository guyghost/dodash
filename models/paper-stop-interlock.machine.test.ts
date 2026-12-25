import { expect, it } from "vitest";
import {
	initialStopInterlock,
	resolveStopInterlock,
} from "./paper-stop-interlock.js";
import { createStopInterlockActor } from "./paper-stop-interlock.machine.js";
import type { StopInterlockEvent } from "./paper-stop-interlock.types.js";

it("P2.1l V1 — rejoue une clôture en vol sans ressusciter la position au résultat actif", () => {
	const t = Date.UTC(2026, 11, 23, 12),
		productId = "SOL-USD",
		position = { side: "LONG", quantity: 1, stop: 100, enteredAt: t } as const;
	const level = (px: string) => ({ px, n: 1, sz: "1" });
	const events: StopInterlockEvent[] = [
		{
			type: "PUBLISH",
			revision: 12,
			productId,
			closeAt: t,
			publishedAt: t,
			position,
		},
		{ type: "BEGIN", now: t },
		{
			type: "BOOK",
			productId,
			revision: 12,
			generation: 1,
			slotAt: t,
			sentAt: t,
			receivedAt: t + 1,
			raw: { coin: "SOL", time: t, levels: [[level("99")], [level("101")]] },
		},
		{
			type: "RESULT",
			token: { revision: 12, generation: 1 },
			productId,
			revision: 13,
			closeAt: t + 300000,
			publishedAt: t + 305000,
			position,
		},
	];
	const actor = createStopInterlockActor().start();
	let control = initialStopInterlock();
	let exits = 0;
	for (const event of events) {
		actor.send(event);
		const next = resolveStopInterlock(control, event);
		if (!control.exit && next.exit) exits++;
		control = next;
		expect(actor.getSnapshot().value).toBe(control.status);
		expect(actor.getSnapshot().context.control).toEqual(control);
	}
	expect(exits).toBe(1);
	expect(control).toMatchObject({
		status: "closed",
		position: null,
		exit: { vwap: 99 },
	});
	actor.stop();
});
