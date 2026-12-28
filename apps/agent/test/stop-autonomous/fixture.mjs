import {
	dayMs,
	digest,
	simulationPlan,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createAutonomousJournal } from "./journal.mjs";
import { createAutonomousRuntime } from "./runtime.mjs";

// Explicit synthetic ports for an offline rehearsal. Never imported by the
// image or either deployment; no external allocator, keys, or network fallback.
export async function rehearsal(
	storage,
	engine,
	market,
	alert,
	createAudit,
	directAllocation,
) {
	const plan = simulationPlan("DAY"),
		owner = "sim-owner";
	let at = plan.startAt - 1;
	const now = () => at;
	const leaseUntil = plan.startAt + dayMs + 350000;
	const state = () => journal.head().state;
	if (
		directAllocation !== undefined &&
		(!directAllocation || typeof market !== "function")
	)
		throw Error("INVALID_CONFIG");
	const collector =
		typeof market === "function"
			? undefined
			: market.createCollector(now, state);
	const allocation = directAllocation ??
		collector?.allocation ?? {
			egress: "sim-egress",
			actualEgress: "sim-egress",
			verified: true,
			validFrom: at,
			validUntil: leaseUntil,
			leaseUntil,
			unitsPerMinute: 192,
			otherUnitsPerMinute: 0,
			costsKnown: true,
		};
	const journal = createAutonomousJournal(storage, { owner, allocation, now });
	await journal.append(
		{
			type: "SIMULATE",
			mode: plan.mode,
			run: plan.run,
			owner,
			hash: digest(plan),
			startAt: plan.startAt,
			watchUntil: at + 300000,
			leaseUntil,
			now: at,
		},
		plan,
	);
	const ports = {
		storage,
		now,
		allocation,
		alert: alert ?? (async ({ id }) => ({ id, ackAt: now() })),
		request: collector ? undefined : market(now, state),
		collector,
	};
	const runtime = createAutonomousRuntime({
		...ports,
		journal,
		engine,
		audit: createAudit?.(journal),
	});
	async function advance(target) {
		if (target < at) throw Error("INVALID_TIME");
		while (journal.head().state.watchUntil - 60000 <= target) {
			at = journal.head().state.watchUntil - 60000;
			if (!["HEALTHY", "WAITING"].includes(await runtime.supervisor.pulse()))
				throw Error("WATCH_LOST");
		}
		at = target;
	}
	return { ports, journal, runtime, advance };
}
