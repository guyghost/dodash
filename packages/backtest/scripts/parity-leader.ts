import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import {
	type CycleOutcome,
	type ParityRow,
	selectPaperLeaderIndicators,
} from "@dodash/models";

// A completed slot is the replay's waiting checkpoint. Match the publication
// against the slot that actually held the gate, not a precalculated snapshot.
export function publishedLeader(
	row: Pick<ParityRow, "productId" | "closeAt" | "admission" | "dueAt">,
	indicators: IndicatorSnapshot | null,
	slotClose: number,
	intervalMs: number,
) {
	const outcome: CycleOutcome =
		row.dueAt !== null
			? "ORDER_PENDING"
			: row.admission === "REJECTED"
				? "RISK_REJECTED"
				: row.admission === "APPROVED"
					? "ORDER_CONFIRMED"
					: "NO_ACTION";
	return selectPaperLeaderIndicators(
		{
			previousIndicators: indicators,
			lastCycle: {
				cycleId: `${row.productId}:${row.closeAt}`,
				triggeredAt: row.closeAt + 1,
				outcome,
			},
			machine: {
				value: "waiting",
				context: {
					cycleId: `BTC-USD:${slotClose}`,
					triggeredAt: slotClose + 1,
					outcome,
					indicatorsId: indicators?.snapshotId ?? null,
					lastDecisionCandleClosedAt: slotClose,
				},
			},
		},
		intervalMs,
	);
}
