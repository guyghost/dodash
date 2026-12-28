import {
	autonomousHash,
	autonomousLease,
	autonomousPolicy,
	autonomousTime,
} from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import {
	type AutonomousFixedAllocation,
	type AutonomousSharedAllocation,
	autonomousSharedProfile,
	autonomousBudgetSnapshot as snapshot,
} from "./paper-stop-autonomous-egress.js";
import { STOP_DAY } from "./paper-stop-day.js";

export type AutonomousNetworkTarget = Readonly<{
	run: string;
	qualifiedAt?: number;
	hash: string;
	workerVersion: string;
	configHash: string;
	leaseUntil: number;
	costLimit: number;
}>;
const fixed = {
	profile: "FIXED_COLLECTOR_V1",
	exclusive: true,
	fallback: false,
	otherUsers: 0,
	unitsPerMinute: 192,
	otherUnitsPerMinute: 0,
	capacityPerMinute: 1200,
} as const;
export type AutonomousNetworkObservation = AutonomousNetworkTarget &
	typeof fixed &
	Readonly<{
		routeHash: string;
		collectorHash: string;
		ipv4Hash: string;
		transportHash: string;
		validFrom: number;
		validUntil: number;
		totalCost: number;
		skewMs: number;
	}>;
export type AutonomousNetworkProof = AutonomousNetworkObservation;
export type AutonomousSharedNetworkObservation = AutonomousNetworkTarget &
	typeof autonomousSharedProfile &
	Readonly<{
		transportHash: string;
		validFrom: number;
		validUntil: number;
		totalCost: number;
	}>;
export type AutonomousSharedNetworkProof = AutonomousSharedNetworkObservation;
type Inspection<A> =
	| Readonly<{ code: "BLOCKED"; allocation: null }>
	| Readonly<{ code: "VERIFIED"; allocation: A }>;
export type AutonomousNetworkInspection = Inspection<AutonomousFixedAllocation>;
export type AutonomousSharedNetworkInspection =
	Inspection<AutonomousSharedAllocation>;
const blocked = Object.freeze({ code: "BLOCKED", allocation: null } as const);
const targetKeys = [
	"run",
	"hash",
	"workerVersion",
	"configHash",
	"leaseUntil",
	"costLimit",
] as const;
const common = [
	...targetKeys,
	"transportHash",
	"validFrom",
	"validUntil",
	"totalCost",
];
const fixedFields = [
	...common,
	...Object.keys(fixed),
	"routeHash",
	"collectorHash",
	"ipv4Hash",
	"skewMs",
];
const sharedFields = [...common, ...Object.keys(autonomousSharedProfile)];
const time = (n: unknown): n is number =>
	typeof n === "number" && autonomousTime(n);
const digest = (v: unknown): v is string =>
	typeof v === "string" && autonomousHash(v);
const cost = (v: unknown): v is number =>
	typeof v === "number" && v >= 0 && v <= Number.MAX_SAFE_INTEGER;

// The adapter authenticates canonical bytes and sources observations separately.
// This diagnostic neither issues a receipt nor grants permission to start.
function evidence(
	profile: typeof fixed | typeof autonomousSharedProfile,
	proof: unknown,
	target: unknown,
	observed: unknown,
	now: unknown,
) {
	try {
		const early =
			profile !== fixed &&
			target !== null &&
			typeof target === "object" &&
			Object.hasOwn(target, "qualifiedAt");
		const keys = early ? [...targetKeys, "qualifiedAt"] : targetKeys;
		const fields =
			profile === fixed
				? fixedFields
				: early
					? [...sharedFields, "qualifiedAt"]
					: sharedFields;
		if (proof === observed || !time(now)) return null;
		const p = snapshot(proof, fields),
			t = snapshot(target, keys),
			o = snapshot(observed, fields);
		if (
			!p ||
			!t ||
			!o ||
			fields.some((k) => p[k] !== o[k]) ||
			keys.some((k) => p[k] !== t[k]) ||
			Object.entries(profile).some(([k, v]) => p[k] !== v)
		)
			return null;
		const {
			run,
			hash,
			configHash,
			workerVersion,
			leaseUntil,
			costLimit,
			validFrom,
			validUntil,
			totalCost,
			transportHash,
		} = p;
		const plan =
			early && time(p.qualifiedAt)
				? planAutonomousEarly(p.qualifiedAt, [])
				: null;
		if (
			plan === "BLOCKED" ||
			(early &&
				(!plan || plan.qualifiedAt > now || leaseUntil !== plan.leaseUntil))
		)
			return null;
		if (
			run !== (plan?.run ?? "PAPER-C-20270131-v1") ||
			!digest(hash) ||
			!digest(configHash) ||
			typeof workerVersion !== "string" ||
			!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
				workerVersion,
			) ||
			!digest(transportHash) ||
			!time(leaseUntil) ||
			!autonomousLease(
				plan ? "EARLY" : "DAY",
				now,
				plan?.endAt ?? STOP_DAY.endAt,
				leaseUntil,
			) ||
			leaseUntil <=
				(plan?.endAt ?? STOP_DAY.endAt) + autonomousPolicy.publishMs ||
			!time(validFrom) ||
			validFrom > now ||
			!time(validUntil) ||
			validUntil < leaseUntil ||
			!cost(costLimit) ||
			costLimit === 0 ||
			!cost(totalCost) ||
			totalCost > costLimit
		)
			return null;
		return {
			p,
			plan,
			transportHash,
			coverage: {
				verified: true,
				costsKnown: true,
				validFrom,
				validUntil,
				leaseUntil,
			} as const,
		};
	} catch {
		// An exotic object may throw during reflection; never accept partial evidence.
		return null;
	}
}
export function inspectAutonomousNetwork(
	proof: unknown,
	target: unknown,
	observed: unknown,
	now: unknown,
): AutonomousNetworkInspection {
	const result = evidence(fixed, proof, target, observed, now);
	if (!result) return blocked;
	const { routeHash, collectorHash, ipv4Hash, skewMs } = result.p;
	if (
		!digest(routeHash) ||
		!digest(collectorHash) ||
		!digest(ipv4Hash) ||
		!time(skewMs) ||
		skewMs > autonomousPolicy.sendMs
	)
		return blocked;
	const allocation = Object.freeze({
		egress: routeHash,
		actualEgress: routeHash,
		...result.coverage,
		unitsPerMinute: fixed.unitsPerMinute,
		otherUnitsPerMinute: fixed.otherUnitsPerMinute,
	});
	return Object.freeze({ code: "VERIFIED", allocation });
}
export function inspectAutonomousSharedNetwork(
	proof: unknown,
	target: unknown,
	observed: unknown,
	now: unknown,
): AutonomousSharedNetworkInspection {
	const result = evidence(
		autonomousSharedProfile,
		proof,
		target,
		observed,
		now,
	);
	if (!result) return blocked;
	const allocation = Object.freeze({
		...autonomousSharedProfile,
		...(result.plan ? { qualifiedAt: result.plan.qualifiedAt } : {}),
		transportHash: result.transportHash,
		...result.coverage,
	});
	return Object.freeze({ code: "VERIFIED", allocation });
}
