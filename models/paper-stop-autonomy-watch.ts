import {
	autonomyDeadline,
	isAutonomyAttempt,
	isAutonomyControlConsistent,
} from "./paper-stop-autonomy.js";
import type {
	AutonomyAttempt,
	PaperStopAutonomyState,
} from "./paper-stop-autonomy.types.js";

// A projection only: journal replay validates the hash chain and the supplied plan.
export function inspectPaperStopAutonomy(
	state: PaperStopAutonomyState | null,
	plan: readonly AutonomyAttempt[],
	now: number,
) {
	if (!state || !Number.isSafeInteger(now) || now < 0 || !plan.length)
		return "UNAVAILABLE";
	if (!isAutonomyControlConsistent(state, plan)) return "UNAVAILABLE";
	const { status, cursor, lastAt, inFlight } = state;
	if (status === "idle" || lastAt === null || lastAt > now)
		return "UNAVAILABLE";
	if (status === "failed") return "FAILED";
	if (status === "halted") return "STOPPED";
	if (status === "ended") return "COMPLETE";
	if (status !== "running") return "UNAVAILABLE";
	const next = plan[cursor];
	if (cursor < plan.length && !isAutonomyAttempt(next)) return "UNAVAILABLE";
	if (
		inFlight.some((i) => now > autonomyDeadline(plan[i]!)) ||
		(next && now > next.slotAt + 500)
	)
		return "STALE";
	return !inFlight.length && next && now < next.slotAt ? "WAITING" : "HEALTHY";
}
