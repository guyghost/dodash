import { STOP_ROLLOVER_HASH } from "./paper-stop-rollover.js";
import type {
	StopRolloverEvent,
	StopRolloverState,
} from "./paper-stop-rollover.types.js";
import { settlementEvents } from "./paper-stop-settlement.fixture.js";
import {
	initialStopSettlement,
	resolveStopSettlement,
} from "./paper-stop-settlement.js";
import type { StopSettlementId } from "./paper-stop-settlement.types.js";
export function rolloverSource(id: StopSettlementId) {
	const source = settlementEvents(id).reduce(
		resolveStopSettlement,
		initialStopSettlement(),
	);
	return {
		type: "SOURCE_VERIFIED",
		id,
		source,
		hash: STOP_ROLLOVER_HASH[id],
	} as const satisfies StopRolloverEvent;
}
export function rolloverStep(s: StopRolloverState, delta = 0) {
	const revision = s.revision + 1,
		closeAt = s.closeAt! + 300_000,
		parent = s.hash!,
		hash = revision.toString(16).padStart(64, "0");
	const utcDayStart = Math.floor(closeAt / 86_400_000) * 86_400_000;
	const pockets = s.pockets.map((p, i) => {
		const openingEquity =
				p.utcDayStart === utcDayStart ? p.openingEquity : p.equity,
			equity = p.equity + (i === 1 ? delta : 0);
		return {
			...p,
			revision,
			closeAt,
			utcDayStart,
			openingEquity,
			equity,
			dailyPnl: equity - openingEquity,
		};
	});
	return [
		{ type: "STEP_REQUESTED", parent, revision, closeAt },
		{ type: "STEP_VERIFIED", parent, revision, closeAt, hash, pockets },
		{ type: "SAVED", revision, hash },
	] as const satisfies readonly StopRolloverEvent[];
}
