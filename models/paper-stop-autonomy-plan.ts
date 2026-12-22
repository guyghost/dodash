import { isAutonomyAttempt } from "./paper-stop-autonomy.js";
import type { AutonomyAttempt } from "./paper-stop-autonomy.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

// Deliberately omit the prices, response times and outcomes of the handoff run.
type WitnessSlot = Pick<
	AutonomyAttempt,
	"productId" | "slotAt" | "revision" | "shared"
>;
const rank = new Map<string, number>(grid.products.map((id, i) => [id, i]));
function compare(a: AutonomyAttempt, b: AutonomyAttempt) {
	return (
		a.sendAt - b.sendAt ||
		(a.kind === b.kind
			? rank.get(a.productId)! - rank.get(b.productId)!
			: a.kind === "CANDLE"
				? -1
				: 1)
	);
}

/** Validate the physical identities and absolute limits. Rolling admission
 * belongs to RESERVE, where the actual clock and skipped slots are known. */
export function validateAutonomyPlan(
	plan: unknown,
): plan is readonly AutonomyAttempt[] {
	if (
		!Array.isArray(plan) ||
		plan.length < grid.maxCandlePosts ||
		plan.length > grid.maxCandlePosts + grid.maxL2Reads
	)
		return false;
	let previous: AutonomyAttempt | undefined;
	let candles = 0;
	// A nominal boundary slot can fall on either side of publication. Bound
	// the counts on the assigned revision, not on the candle's UTC minute.
	const reads = new Uint16Array(grid.count + 1);
	const shared = new Uint16Array(grid.count + 1);
	const seen = new Set<string>();
	for (const a of plan) {
		if (!isAutonomyAttempt(a) || (previous && compare(previous, a) >= 0))
			return false;
		const key = `${a.kind}:${a.productId}:${a.slotAt}`;
		if (seen.has(key)) return false;
		seen.add(key);
		if (a.kind === "CANDLE") candles++;
		else if (
			++reads[a.revision]! > grid.maxFastPerBatch ||
			(a.shared && ++shared[a.revision]! > grid.maxSlowPerBatch)
		)
			return false;
		previous = a;
	}
	// Distinct valid candles exhaust the four-product grid iff all are present.
	return candles === grid.maxCandlePosts;
}

// A repeating phase for each L2 product/slot keeps a full 48-request minute
// within budget even across the UTC minute boundary. No wall clock or RNG.
function delay(phase: number, productId: string) {
	const index = phase * grid.products.length + rank.get(productId)!;
	return 5 + Math.floor((445 * index) / (grid.maxL2PerMinute - 1));
}
/** Reuse the same dispatch clock for counterfactual, never issued slots. */
export function autonomyL2Delay(slotAt: number, productId: string) {
	if (
		!Number.isSafeInteger(slotAt) ||
		slotAt < 0 ||
		slotAt % grid.observers.FAST_5 !== 0 ||
		!rank.has(productId)
	)
		throw Error("INVALID_PLAN");
	return delay((slotAt % 60000) / grid.observers.FAST_5, productId);
}
export function buildAutonomyPlan(
	attempts: readonly WitnessSlot[],
): readonly AutonomyAttempt[] {
	if (!Array.isArray(attempts) || attempts.length > grid.maxL2Reads)
		throw Error("INVALID_PLAN");
	const plan: AutonomyAttempt[] = [];
	for (let i = 0; i < grid.count; i++) {
		const slotAt = grid.firstDueAt + i * grid.intervalMs;
		const phase = i % (60000 / grid.observers.FAST_5);
		for (const productId of grid.products) {
			plan.push(
				Object.freeze({
					kind: "CANDLE",
					productId,
					slotAt,
					sendAt: slotAt + delay(phase, productId),
					shared: false,
					revision: i + 1,
				}),
			);
		}
	}
	for (const attempt of attempts as readonly WitnessSlot[]) {
		if (!attempt || !Number.isSafeInteger(attempt.slotAt))
			throw Error("INVALID_PLAN");
		const { productId, slotAt, shared, revision } = attempt;

		plan.push(
			Object.freeze({
				kind: "L2",
				productId,
				slotAt,
				sendAt: slotAt + autonomyL2Delay(slotAt, productId),
				shared,
				revision,
			}),
		);
	}
	plan.sort(compare);
	if (!validateAutonomyPlan(plan)) throw Error("INVALID_PLAN");
	return Object.freeze(plan);
}
