import type { AutonomousAttempt } from "./paper-stop-autonomous.types.js";
import {
	autonomousId,
	autonomousPolicy,
	autonomousTime,
} from "./paper-stop-autonomous-admission.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

// Verified projection from the owner, never a proof of IP exclusivity by itself.
export type AutonomousEgressAllocation = Readonly<{
	egress: string;
	actualEgress: string;
	verified: boolean;
	validFrom: number;
	validUntil: number;
	leaseUntil: number;
	unitsPerMinute: number;
	otherUnitsPerMinute: number;
	costsKnown: boolean;
}>;
export type AutonomousEgressDebit = AutonomousAttempt &
	Readonly<{ sentAt?: number }>;
export function autonomousEgressWeight(
	a: Pick<AutonomousAttempt, "family" | "revision">,
) {
	if (
		!Number.isSafeInteger(a?.revision) ||
		a.revision < 1 ||
		a.revision > grid.count
	)
		return null;
	if (a.family === "L2") return 2;
	if (a.family !== "CANDLE") return null;
	return 20 + Math.ceil((a.revision === 1 ? grid.warmup + 1 : 2) / 60);
}
const peak =
	2 * grid.maxL2PerMinute +
	grid.products.length * (20 + Math.ceil((grid.warmup + 1) / 60));
function covered(
	a: AutonomousEgressAllocation | null | undefined,
	now: number,
) {
	return (
		a &&
		a.verified === true &&
		a.costsKnown === true &&
		autonomousId(a.egress) &&
		a.actualEgress === a.egress &&
		autonomousTime(a.validFrom) &&
		a.validFrom <= now &&
		autonomousTime(a.leaseUntil) &&
		now < a.leaseUntil &&
		autonomousTime(a.validUntil) &&
		a.validUntil >= a.leaseUntil &&
		Number.isSafeInteger(a.unitsPerMinute) &&
		a.unitsPerMinute >= peak &&
		Number.isSafeInteger(a.otherUnitsPerMinute) &&
		a.otherUnitsPerMinute >= 0 &&
		a.unitsPerMinute + a.otherUnitsPerMinute <= 1200
	);
}
function valid(a: AutonomousEgressDebit, now: number) {
	return (
		a &&
		autonomousEgressWeight(a) !== null &&
		grid.products.some((p) => p === a.productId) &&
		autonomousTime(a.slotAt) &&
		a.slotAt >= grid.firstDueAt &&
		a.slotAt % grid.observers.FAST_5 === 0 &&
		(a.family === "CANDLE"
			? a.slotAt ===
				grid.startAt + a.revision * grid.intervalMs + grid.wakeDelayMs
			: a.slotAt < grid.endAt) &&
		autonomousTime(a.reservedAt) &&
		a.reservedAt <= now &&
		a.reservedAt >= a.slotAt &&
		a.reservedAt <= a.slotAt + autonomousPolicy.sendMs &&
		Number.isSafeInteger(a.generation) &&
		a.generation > 0 &&
		typeof a.parentHash === "string" &&
		/^[a-f0-9]{64}$/.test(a.parentHash) &&
		(!("sentAt" in a) ||
			(autonomousTime(a.sentAt as number) &&
				a.sentAt !== undefined &&
				a.sentAt >= a.reservedAt &&
				a.sentAt <= now &&
				a.sentAt <= a.slotAt + autonomousPolicy.sendMs))
	);
}
// Caller supplies the durable tail, including all unresolved reservations. A
// DAY slot is unique per family/product, so the fixed grid also bounds daily
// counts and rows. The journal separately enforces lifetime totals.
export function resolveAutonomousEgressBudget(
	history: readonly AutonomousEgressDebit[],
	group: readonly AutonomousAttempt[],
	allocation: AutonomousEgressAllocation | null | undefined,
	now: number,
): "RESERVED" | "INVALID_JOURNAL" | "BUDGET" {
	if (
		!autonomousTime(now) ||
		!Array.isArray(history) ||
		!Array.isArray(group) ||
		!group.length ||
		group.length > 8 ||
		history.length > grid.maxCandlePosts + grid.maxL2Reads
	)
		return "INVALID_JOURNAL";
	if (!allocation || !covered(allocation, now)) return "BUDGET";
	const first = group[0];
	if (!first || now > first.slotAt + autonomousPolicy.sendMs)
		return "INVALID_JOURNAL";
	const candles = group.filter((a) => a?.family === "CANDLE");
	if (
		candles.length &&
		(candles.length !== grid.products.length ||
			candles.some(
				(a, i) =>
					a.productId !== grid.products[i] ||
					a.revision !== candles[0].revision,
			))
	)
		return "INVALID_JOURNAL";
	const unique = new Set<string>();
	let books = 0,
		posts = 0,
		units = 0;
	for (const a of history) {
		if (!valid(a, now) || a.slotAt > first.slotAt) return "INVALID_JOURNAL";
		const key = `${a.slotAt}:${a.family}:${a.productId}`;
		if (unique.has(key)) return "INVALID_JOURNAL";
		unique.add(key);
		// No known handoff: keep the debit through its latest possible departure.
		if ((a.sentAt ?? a.slotAt + autonomousPolicy.sendMs) > now - 60000) {
			if (a.family === "L2") books++;
			else posts++;
			units += autonomousEgressWeight(a) as number;
		}
	}
	for (const a of group) {
		if (
			!valid(a, now) ||
			"sentAt" in a ||
			a.slotAt !== first.slotAt ||
			a.reservedAt !== first.reservedAt ||
			a.generation !== first.generation ||
			a.parentHash !== first.parentHash
		)
			return "INVALID_JOURNAL";
		const key = `${a.slotAt}:${a.family}:${a.productId}`;
		if (unique.has(key)) return "BUDGET";
		unique.add(key);
		if (a.family === "L2") books++;
		else posts++;
		units += autonomousEgressWeight(a) as number;
	}
	return books <= grid.maxL2PerMinute &&
		posts <= grid.products.length &&
		units <= allocation.unitsPerMinute
		? "RESERVED"
		: "BUDGET";
}
