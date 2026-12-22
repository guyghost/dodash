import { expect, it } from "vitest";
import {
	STOP_CAMPAIGN as grid,
	initialPaperStopCampaign,
	resolvePaperStopCampaign,
} from "./paper-stop-campaign.js";
import { createPaperStopCampaign } from "./paper-stop-campaign.machine.js";
import type { PaperStopCampaignEvent as Event } from "./paper-stop-campaign.types.js";

const runId = grid.localId;
const start = {
	type: "SIMULATE",
	runId,
	now: grid.startAt - 1,
	revision: 0,
} as const;
const tick = {
	type: "TICK",
	runId,
	now: grid.firstDueAt,
	revision: 1,
} as const;
function harness() {
	const actor = createPaperStopCampaign().start();
	let s = initialPaperStopCampaign();
	return {
		send(event: Event) {
			s = resolvePaperStopCampaign(s, event);
			actor.send(event);
			const snapshot = actor.getSnapshot();
			expect(snapshot.context.campaign).toEqual(s);
			expect(snapshot.value).toBe(s.status);
			return s;
		},
		stop: () => actor.stop(),
	};
}
it("V1: actor matches all 2016 reservations and commits, never arms and ends exactly once", () => {
	const { send, stop } = harness();
	try {
		expect(send({ type: "ARM" }).code).toBe("NOT_AUTHORIZED");
		send(start);
		send({ ...tick, now: tick.now - 1 });
		const empty = { eligible: 0, attempts: 0, valid: 0 };
		for (let cursor = 0; cursor < grid.count; cursor++) {
			const stamp = {
				runId,
				revision: cursor + 1,
				now: tick.now + cursor * grid.intervalMs,
			};
			expect(send({ type: "TICK", ...stamp }).status).toBe("pending");
			expect(
				send({
					type: "COMMIT",
					...stamp,
					coverage: { fast: empty, slow: empty },
				}).cursor,
			).toBe(cursor + 1);
		}
		expect(send(tick).status).toBe("ended");
	} finally {
		stop();
	}
}, 15000);
it("V1: a durable veto or failure is stable and reset cannot recycle a journal", () => {
	for (const type of ["STOP", "RATE_LIMIT", "LOST", "COMMIT"] as const) {
		const { send, stop } = harness();
		try {
			send(start);
			send(tick);
			const result =
				type === "COMMIT"
					? send({ ...tick, revision: 3 })
					: send({ ...tick, type });
			expect(result.status).toBe(type === "COMMIT" ? "failed" : "halted");
			expect(send(start)).toEqual(result);
			send({ type: "RESET" });
			expect(send(start).status).not.toBe("waiting");
		} finally {
			stop();
		}
	}
});
