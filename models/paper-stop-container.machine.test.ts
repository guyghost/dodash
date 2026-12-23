import { expect, it } from "vitest";
import {
	initialContainerProbe,
	resolveContainerProbe,
} from "./paper-stop-container.js";
import { createContainerProbe } from "./paper-stop-container.machine.js";

it.each(["STOP", "RECOVER", "FAIL", "RESULT"] as const)(
	"P2.1j — parité acteur/cœur et refus de réémission après %s",
	(type) => {
		const actor = createContainerProbe();
		let control = initialContainerProbe();
		expect(actor.getSnapshot().context.control).toEqual(control);
		actor.start();
		for (const [now, eventType] of (
			["PROBE", "PROBE", type, "PROBE"] as const
		).entries()) {
			const event = { type: eventType, now };
			actor.send(event);
			control = resolveContainerProbe(control, event);
			expect(actor.getSnapshot().value).toBe(control.status);
			expect(actor.getSnapshot().context.control).toEqual(control);
		}
		expect(control.startedAt).toBe(0);
		expect(control.status).not.toBe("running");
		actor.stop();
	},
);
