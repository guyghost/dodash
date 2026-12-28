import type { AutonomousAttempt } from "./paper-stop-autonomous.types.js";
import {
	autonomousHash,
	autonomousId,
	autonomousLease,
	autonomousPolicy,
	autonomousTime,
} from "./paper-stop-autonomous-admission.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

// This policy is only consumed by the owner; keep it out of the native calculation.
export const autonomousSharedProfile = /* @__PURE__ */ Object.freeze({
	profile: "CLOUDFLARE_SHARED_V1",
	exclusive: false,
	fallback: false,
	otherUnitsPerMinute: "UNKNOWN",
	guaranteed: false,
	on429: "HALT",
	unitsPerMinute: 192,
	capacityPerMinute: 1200,
} as const);

type Coverage = Readonly<{
	validFrom: number;
	validUntil: number;
	leaseUntil: number;
}>;
export type AutonomousFixedAllocation = Coverage &
	Readonly<{
		egress: string;
		actualEgress: string;
		verified: boolean;
		costsKnown: boolean;
		unitsPerMinute: number;
		otherUnitsPerMinute: number;
	}>;
export type AutonomousSharedAllocation = Coverage &
	typeof autonomousSharedProfile &
	Readonly<{
		transportHash: string;
		verified: true;
		costsKnown: true;
	}>;
export type AutonomousEgressAllocation =
	AutonomousFixedAllocation | AutonomousSharedAllocation;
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
// Snapshot own JSON data once, without invoking accessors or coercion methods.
export function autonomousBudgetSnapshot(
	value: unknown,
	keys: readonly string[],
) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const proto = Object.getPrototypeOf(value);
	const own = Reflect.ownKeys(value);
	if (
		(proto !== null && proto !== Object.prototype) ||
		own.length !== keys.length
	)
		return null;
	const result: Record<string, unknown> = {};
	for (const key of own) {
		if (typeof key !== "string" || key === "__proto__" || !keys.includes(key))
			return null;
		const d = Object.getOwnPropertyDescriptor(value, key);
		if (!d?.enumerable || !Object.hasOwn(d, "value") || Object.is(d.value, -0))
			return null;
		result[key] = d.value;
	}
	return result;
}
// Check the shape before spreading anything into the transport or durable log.
// This pins data, not permission: allowance still checks policy and time per group.
export function snapshotAutonomousAllocation(value: unknown) {
	try {
		if (!value || typeof value !== "object") return null;
		const common = [
			"verified",
			"costsKnown",
			"validFrom",
			"validUntil",
			"leaseUntil",
		];
		const keys = Object.hasOwn(value, "profile")
			? [...common, ...Object.keys(autonomousSharedProfile), "transportHash"]
			: [
					...common,
					"egress",
					"actualEgress",
					"unitsPerMinute",
					"otherUnitsPerMinute",
				];
		const row = autonomousBudgetSnapshot(value, keys);
		return row && Object.freeze(row);
	} catch {
		return null;
	}
}
function allowance(value: AutonomousEgressAllocation, now: number) {
	const a = snapshotAutonomousAllocation(value);
	if (
		a?.verified !== true ||
		a.costsKnown !== true ||
		typeof a.validFrom !== "number" ||
		!autonomousTime(a.validFrom) ||
		a.validFrom > now ||
		typeof a.leaseUntil !== "number" ||
		!autonomousTime(a.leaseUntil) ||
		now >= a.leaseUntil ||
		typeof a.validUntil !== "number" ||
		!autonomousTime(a.validUntil) ||
		a.validUntil < a.leaseUntil
	)
		return null;
	if (Object.hasOwn(a, "profile")) {
		if (
			!Object.entries(autonomousSharedProfile).every(([k, v]) => a[k] === v) ||
			typeof a.transportHash !== "string" ||
			!autonomousHash(a.transportHash) ||
			!autonomousLease("DAY", now, grid.endAt, a.leaseUntil) ||
			a.leaseUntil <= grid.endAt + autonomousPolicy.publishMs
		)
			return null;
		return autonomousSharedProfile.unitsPerMinute;
	}
	const { egress, actualEgress, unitsPerMinute, otherUnitsPerMinute } = a;
	return typeof egress === "string" &&
		autonomousId(egress) &&
		actualEgress === egress &&
		typeof unitsPerMinute === "number" &&
		Number.isSafeInteger(unitsPerMinute) &&
		unitsPerMinute >= peak &&
		typeof otherUnitsPerMinute === "number" &&
		Number.isSafeInteger(otherUnitsPerMinute) &&
		otherUnitsPerMinute >= 0 &&
		unitsPerMinute + otherUnitsPerMinute <= 1200
		? unitsPerMinute
		: null;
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
	const limit = allocation && allowance(allocation, now);
	if (!limit) return "BUDGET";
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
		units <= limit
		? "RESERVED"
		: "BUDGET";
}
