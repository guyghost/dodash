import { expect, it } from "vitest";
import {
	type AutonomousNetworkEvent as Event,
	initialAutonomousNetwork as init,
	resolveAutonomousNetwork as step,
} from "./paper-stop-autonomous-network.js";
import { createAutonomousNetworkActor } from "./paper-stop-autonomous-network.machine.js";
import { STOP_DAY } from "./paper-stop-day.js";

const now = STOP_DAY.firstDueAt,
	keyHash = "a".repeat(64),
	routeHash = "b".repeat(64);
const open = {
	type: "OPEN",
	now,
	keyHash,
	routeHash,
	run: "PAPER-C-20270131-v1",
	attempt: {
		family: "CANDLE",
		productId: "BTC-USD",
		reservedAt: now,
		slotAt: now,
		generation: 7,
		revision: 1,
		parentHash: "0".repeat(64),
	},
} as const;
const dispatch = { type: "DISPATCH", keyHash, now: now + 50 } as const;
const result = {
	type: "RESULT",
	now: now + 30000,
	keyHash,
	routeHash,
	sentAt: now + 100,
	skewMs: 50,
} as const;
it("matches the pure reducer through success, veto, invalid ordering and a delayed response", () => {
	const paths: Event[][] = [
		[open, dispatch, result],
		[{ type: "RESET", generation: 7, now }, open, dispatch, result, open],
		[open, result, dispatch],
		[open, dispatch, dispatch, result],
		[open, dispatch, { ...result, now: now + 30051 }],
		[open, dispatch, { type: "UNCERTAIN", now: now + 51 }, result],
		[open, { type: "FAIL", code: "INVALID_SOURCE", now }, dispatch, result],
		[open, dispatch, { type: "STOP", now: now + 51 }, result],
	];
	for (const path of paths) {
		const actor = createAutonomousNetworkActor().start();
		let s = init();
		for (const e of path) {
			s = step(s, e);
			actor.send(JSON.parse(JSON.stringify(e)));
			expect(actor.getSnapshot().value).toBe(s.phase);
			expect(actor.getSnapshot().context.control).toEqual(s);
		}
		actor.stop();
	}
});
