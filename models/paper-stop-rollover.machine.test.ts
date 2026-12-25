import { expect, it } from "vitest";
import { rolloverSource, rolloverStep } from "./paper-stop-rollover.fixture.js";
import {
	initialStopRollover,
	resolveStopRollover,
} from "./paper-stop-rollover.js";
import { createStopRolloverActor } from "./paper-stop-rollover.machine.js";
import type { StopRolloverEvent as Event } from "./paper-stop-rollover.types.js";

it("V1 — l’acteur valide 429 sauvegardes et les deux changements UTC sur la grille continue", () => {
	const actor = createStopRolloverActor().start();
	let s = initialStopRollover();
	function send(event: Event) {
		actor.send(event);
		s = resolveStopRollover(s, event);
		expect(actor.getSnapshot().value).toBe(s.status);
	}
	send(rolloverSource("both"));
	const opened: number[] = [];
	for (let r = 17; r <= 445; r++) {
		const prior = s;
		const [request, verified, save] = rolloverStep(
			s,
			r === 156 ? -2 : r === 444 ? 3 : 0,
		);
		send(request);
		expect(s.status).toBe("advancing");
		send(verified);
		expect(s.status).toBe("saving");
		expect(s.revision).toBe(r - 1);
		send(save);
		expect(s.revision).toBe(r);
		if (s.pockets[0]!.utcDayStart !== prior.pockets[0]!.utcDayStart) {
			opened.push(r);
			expect(s.pockets.map((p) => p.openingEquity)).toEqual(
				prior.pockets.map((p) => p.equity),
			);
			expect(s.pockets[1]?.dailyPnl).toBe(r === 156 ? -2 : 3);
		}
		if ([155, 156, 443, 444].includes(r))
			send({ type: "RESTORE", id: "both", revision: r, hash: s.hash! });
		expect(actor.getSnapshot().context.control).toEqual(s);
	}
	expect(opened).toEqual([156, 444]);
	expect(s).toMatchObject({
		status: "ended",
		revision: 445,
		closeAt: Date.UTC(2026, 11, 25, 0, 5),
	});
	actor.stop();
});
it("V1 — le témoin bloqué ne produit aucune réservation", () => {
	const actor = createStopRolloverActor().start();
	actor.send(rolloverSource("shallow"));
	actor.send(rolloverStep(actor.getSnapshot().context.control)[0]);
	expect(actor.getSnapshot().value).toBe("halted");
	actor.stop();
});
