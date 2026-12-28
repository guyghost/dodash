import {
	autonomousHash,
	autonomousLease,
	autonomousPolicy,
	autonomousTime,
} from "./paper-stop-autonomous-admission.js";
import type { AutonomousEgressAllocation } from "./paper-stop-autonomous-egress.js";
import { STOP_DAY } from "./paper-stop-day.js";

export type AutonomousNetworkTarget = Readonly<{
	run: string;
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
export type AutonomousNetworkInspection =
	| Readonly<{ code: "BLOCKED"; allocation: null }>
	| Readonly<{ code: "VERIFIED"; allocation: AutonomousEgressAllocation }>;

const blocked = Object.freeze({ code: "BLOCKED", allocation: null } as const);
const targetKeys = [
	"run",
	"hash",
	"workerVersion",
	"configHash",
	"leaseUntil",
	"costLimit",
] as const;
const hashes = [
	"routeHash",
	"collectorHash",
	"ipv4Hash",
	"transportHash",
] as const;
const fields = [
	...targetKeys,
	...hashes,
	...Object.keys(fixed),
	"validFrom",
	"validUntil",
	"totalCost",
	"skewMs",
];

// Snapshot own JSON data once, without invoking accessors or coercion methods.
function snapshot(value: unknown, keys: readonly string[]) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const proto = Object.getPrototypeOf(value);
	if (
		(proto !== null && proto !== Object.prototype) ||
		Reflect.ownKeys(value).length !== keys.length
	)
		return null;
	const result: Record<string, unknown> = {};
	for (const key of keys) {
		const d = Object.getOwnPropertyDescriptor(value, key);
		if (!d?.enumerable || !Object.hasOwn(d, "value") || Object.is(d.value, -0))
			return null;
		result[key] = d.value;
	}
	return result;
}
const time = (n: unknown): n is number =>
	typeof n === "number" && autonomousTime(n);
const digest = (v: unknown) => typeof v === "string" && autonomousHash(v);
const cost = (v: unknown): v is number =>
	typeof v === "number" && v >= 0 && v <= Number.MAX_SAFE_INTEGER;

// The adapter authenticates canonical bytes and sources observations separately.
// This diagnostic neither issues a receipt nor grants permission to start.
export function inspectAutonomousNetwork(
	proof: unknown,
	target: unknown,
	observed: unknown,
	now: unknown,
): AutonomousNetworkInspection {
	try {
		if (proof === observed || !time(now)) return blocked;
		const p = snapshot(proof, fields),
			t = snapshot(target, targetKeys),
			o = snapshot(observed, fields);
		if (
			!p ||
			!t ||
			!o ||
			fields.some((k) => p[k] !== o[k]) ||
			targetKeys.some((k) => p[k] !== t[k]) ||
			Object.entries(fixed).some(([k, v]) => p[k] !== v)
		)
			return blocked;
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
			skewMs,
			routeHash,
		} = p;
		if (
			run !== "PAPER-C-20270131-v1" ||
			!digest(hash) ||
			!digest(configHash) ||
			typeof workerVersion !== "string" ||
			!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
				workerVersion,
			) ||
			typeof routeHash !== "string" ||
			!hashes.every((k) => digest(p[k])) ||
			!time(leaseUntil) ||
			!autonomousLease("DAY", now, STOP_DAY.endAt, leaseUntil) ||
			leaseUntil <= STOP_DAY.endAt + autonomousPolicy.publishMs ||
			!time(validFrom) ||
			validFrom > now ||
			!time(validUntil) ||
			validUntil < leaseUntil ||
			!cost(costLimit) ||
			costLimit === 0 ||
			!cost(totalCost) ||
			totalCost > costLimit ||
			!time(skewMs) ||
			skewMs > autonomousPolicy.sendMs
		)
			return blocked;
		const allocation: AutonomousEgressAllocation = Object.freeze({
			egress: routeHash,
			actualEgress: routeHash,
			verified: true,
			costsKnown: true,
			validFrom,
			validUntil,
			leaseUntil,
			unitsPerMinute: fixed.unitsPerMinute,
			otherUnitsPerMinute: fixed.otherUnitsPerMinute,
		});
		return Object.freeze({ code: "VERIFIED", allocation });
	} catch {
		// An exotic object may throw during reflection; never accept partial evidence.
		return blocked;
	}
}
