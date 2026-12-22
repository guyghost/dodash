import { expect, it } from "vitest";
import {
	initialPaperStopAutonomy,
	resolvePaperStopAutonomy,
} from "./paper-stop-autonomy.js";
import { inspectPaperStopAutonomy as inspect } from "./paper-stop-autonomy-watch.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const due = grid.firstDueAt;
const plan = [
	{
		kind: "CANDLE",
		productId: "BTC-USD",
		slotAt: due,
		sendAt: due + 10,
		shared: false,
		revision: 1,
	},
] as const;
const start = resolvePaperStopAutonomy(
	initialPaperStopAutonomy(),
	{ type: "SIMULATE", now: due - 1 },
	plan,
);
const reserved = resolvePaperStopAutonomy(
	start,
	{ type: "RESERVE", index: 0, now: due + 10 },
	plan,
);
it("V2: observes stalled reservations and in-flight deadlines without mutating state", () => {
	expect(inspect(start, plan, due - 1)).toBe("WAITING");
	expect(inspect(start, plan, due + 500)).toBe("HEALTHY");
	expect(inspect(start, plan, due + 501)).toBe("STALE");
	expect(inspect(reserved, plan, due + 30010)).toBe("HEALTHY");
	expect(inspect(reserved, plan, due + 30011)).toBe("STALE");
	expect(reserved.inFlight).toEqual([0]);
});
it("V2: absence and inconsistent proof never look healthy, terminal states remain distinct", () => {
	for (const state of [
		null,
		initialPaperStopAutonomy(),
		{ ...reserved, cursor: 0 },
		{ ...reserved, status: "ended" as const },
		{ ...reserved, inFlight: [1] },
	])
		expect(inspect(state, plan, due + 10)).toBe("UNAVAILABLE");
	expect(inspect(reserved, plan, due)).toBe("UNAVAILABLE");
	expect(inspect({ ...reserved, status: "halted" }, plan, due + 10)).toBe(
		"STOPPED",
	);
	expect(inspect({ ...reserved, status: "failed" }, plan, due + 10)).toBe(
		"FAILED",
	);
	const ok = resolvePaperStopAutonomy(
		reserved,
		{ type: "RESULT", outcome: "OK", index: 0, now: due + 12 },
		plan,
	);
	const ended = resolvePaperStopAutonomy(
		ok,
		{ type: "FINISH", now: due + 12 },
		plan,
	);
	expect(inspect(ended, plan, due + 13)).toBe("COMPLETE");
});
