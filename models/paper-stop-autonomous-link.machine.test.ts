import { expect, it } from "vitest";
import {
	initialAutonomousLink,
	type LinkEvent,
	resolveAutonomousLink,
} from "./paper-stop-autonomous-link.js";
import { createAutonomousLinkActor } from "./paper-stop-autonomous-link.machine.js";

it("tracks every reducer transition through overlap, timeout, reset and confirmed failure", () => {
	const now = 1,
		hash = (digit: string) => digit.repeat(64),
		groupHash = hash("1"),
		keyHash = hash("2");
	const open = {
		type: "OPEN",
		now,
		session: hash("3"),
		profile: "LINK_LOCAL_V1",
		generation: 1,
		routeHash: hash("4"),
		targetHash: hash("5"),
		peerHash: hash("6"),
		watchUntil: 10,
		leaseUntil: 20,
	} as const;
	const binding = { session: hash("7"), generation: 2 };
	const events: LinkEvent[] = [
		open,
		{ type: "RESERVE", now, groupHash, keys: [keyHash] },
		{ type: "RESERVED", now, groupHash },
		{ type: "READ", now, keyHash },
		{ type: "RESERVE", now, groupHash: hash("8"), keys: [hash("9")] },
		{ type: "RECEIVED", now, keyHash },
		{ type: "RATE_LIMIT", now },
		{ type: "TIMEOUT", now },
		{ type: "RESET", now, ...binding },
		{ ...open, ...binding },
		{ type: "READ", now, keyHash },
		{ type: "STOPPED", now },
		{ type: "RECEIVED", now, keyHash },
	];
	const actor = createAutonomousLinkActor().start();
	let s = initialAutonomousLink();
	for (const event of events) {
		s = resolveAutonomousLink(s, event);
		actor.send(event);
		expect(actor.getSnapshot().context.control).toEqual(s);
		expect(actor.getSnapshot().value).toBe(s.phase);
	}
	expect(s).toMatchObject({
		phase: "failed",
		reason: "MISMATCH",
		confirmed: true,
	});
	actor.stop();
});
