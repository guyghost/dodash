import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { ABC_EXPERIMENT } from "./paper-abc-experiment.calendar.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import type { AutonomousMode } from "./paper-stop-autonomous.types.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import { STOP_CAMPAIGN } from "./paper-stop-campaign.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import { sameJson } from "./paper-stop-market-relay.book.js";
export const dayMs = 86400000,
	continuousStart = Date.UTC(2027, 2, 11);
export const autonomousTime = (v: number) =>
	Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
export const autonomousId = (v: string) =>
	typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
export const autonomousHash = (v: string) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
export const autonomousPolicy = Object.freeze({
	version: "P2.1z-v1",
	schema: 1,
	environment: "CLOUDFLARE_PAPER_ONLY",
	strategy: grid.strategy,
	products: grid.products,
	initialUsdPerProduct: grid.initialUsdPerProduct,
	broker: grid.broker,
	portfolioRisk: grid.portfolioRisk,
	indicators: grid.indicators,
	numericProfile: grid.numericProfile,
	oracleSha256: grid.oracleSha256,
	intervalMs: grid.intervalMs,
	warmup: grid.warmup,
	wakeDelayMs: grid.wakeDelayMs,
	observers: grid.observers,
	maxCandlePosts: grid.maxCandlePosts,
	maxCandleRows: grid.maxCandleRows,
	maxL2Reads: grid.maxL2Reads,
	maxL2PerMinute: grid.maxL2PerMinute,
	sendMs: 500,
	bookMs: 2000,
	candleMs: 30000,
	publishMs: 110000,
	watchMs: 300000,
} as const);
export const autonomousGates = Object.freeze([
	"ARTIFACT",
	"NUMERIC_PARITY",
	"WATCH",
	"STOP",
	"BUDGET",
	"APPROVAL",
] as const);
type Gate = (typeof autonomousGates)[number];
type Reservation = Readonly<{ archiveStart: number; lastDueAt: number }>;
export type AutonomousManifest = Readonly<{
	enabled: boolean;
	run: string;
	owner: string;
	mode: AutonomousMode;
	qualifiedAt?: number;
	hash: string;
	workerVersion: string;
	image: string;
	codeHash: string;
	policy: typeof autonomousPolicy;
	startAt: number;
	watchUntil: number;
	leaseUntil: number;
	costLimit: number;
}>;
export type AutonomousReceipt = Readonly<{
	gate: Gate;
	run: string;
	hash: string;
	issuer: string;
	digest: string;
	verifiedAt: number;
	expiresAt: number;
	origin: "PRIVATE_VERIFIED";
	claims: Readonly<Record<string, boolean | number | string>>;
}>;
export type AutonomousEvidence = Readonly<{
	candidate: string;
	remote: "MATCH" | "MISMATCH" | "UNVERIFIED";
	remoteHash: string;
	stopDay: "RELEASED" | "RESERVED";
	pilot: "MATCH" | "UNVERIFIED";
	reservations: readonly Reservation[];
	receipts: readonly AutonomousReceipt[];
}>;
const fixed = [
	BREAKOUT_HOLDOUT,
	ABC_HOLDOUT,
	ABC_EXPERIMENT,
	ABC_CONTINUOUS,
	STOP_CAMPAIGN,
].map((r) => ({
	archiveStart: r.archiveStart,
	lastDueAt: r.endAt + grid.wakeDelayMs,
}));
export function autonomousCalendar(
	mode: AutonomousMode,
	startAt: number,
	reservations: readonly Reservation[] = [],
	qualifiedAt?: number,
) {
	if (mode === "EARLY") {
		if (qualifiedAt === undefined) return false;
		const plan = planAutonomousEarly(qualifiedAt, reservations);
		return plan !== "BLOCKED" && plan.startAt === startAt;
	}
	if (qualifiedAt !== undefined) return false;
	if (
		!autonomousTime(startAt) ||
		startAt % dayMs !== 0 ||
		!autonomousTime(startAt + 2 * dayMs) ||
		!Array.isArray(reservations)
	)
		return false;
	if (
		mode === "DAY"
			? startAt !== grid.startAt
			: mode !== "CONTINUOUS" || startAt < continuousStart
	)
		return false;
	const begin = startAt - grid.warmup * grid.intervalMs,
		end = startAt + dayMs + grid.wakeDelayMs;
	return [...fixed, ...reservations].every(
		(r) =>
			r &&
			autonomousTime(r.archiveStart) &&
			autonomousTime(r.lastDueAt) &&
			r.archiveStart <= r.lastDueAt &&
			(r.lastDueAt < begin || r.archiveStart > end),
	);
}
export function autonomousLease(
	mode: AutonomousMode,
	now: number,
	endAt: number,
	leaseUntil: number,
) {
	return (
		autonomousTime(leaseUntil) &&
		leaseUntil > now &&
		(mode === "EARLY"
			? leaseUntil === endAt + 900000
			: leaseUntil <=
				endAt + (mode === "DAY" ? dayMs : grid.intervalMs + grid.wakeDelayMs))
	);
}
export function autonomousWatch(now: number, until: number) {
	return (
		autonomousTime(until) &&
		until > now &&
		until <= now + autonomousPolicy.watchMs
	);
}
// La coquille privée vérifie les signatures et recalcule hash sur le manifeste sans le champ hash.
// La liaison canonique empêche de réutiliser les attestations d'un autre artefact ou calendrier.
export function preparePaperStopAutonomous(
	m: AutonomousManifest | null | undefined,
	e: AutonomousEvidence | null | undefined,
	now: number,
): "DISABLED" | "BLOCKED" | "READY" {
	if (m?.enabled !== true) return "DISABLED";
	if (
		!e ||
		!autonomousTime(now) ||
		(m.mode !== "EARLY" &&
			(Object.hasOwn(m, "qualifiedAt") ||
				!autonomousCalendar(m.mode, m.startAt, e.reservations))) ||
		!Array.isArray(e.reservations) ||
		now >= m.startAt ||
		!autonomousId(m.owner) ||
		!autonomousHash(m.hash) ||
		!autonomousHash(m.codeHash) ||
		!autonomousId(m.workerVersion) ||
		typeof m.image !== "string" ||
		!m.image.startsWith("sha256:") ||
		!autonomousHash(m.image.slice(7)) ||
		!sameJson(m.policy, autonomousPolicy) ||
		!autonomousWatch(now, m.watchUntil) ||
		!autonomousLease(m.mode, now, m.startAt + dayMs, m.leaseUntil) ||
		m.leaseUntil <= m.startAt + dayMs + 110000 ||
		!Number.isFinite(m.costLimit) ||
		m.costLimit <= 0
	)
		return "BLOCKED";
	if (m.mode === "EARLY") {
		if (
			!Object.hasOwn(m, "qualifiedAt") ||
			m.qualifiedAt === undefined ||
			m.qualifiedAt > now ||
			e.stopDay !== "RESERVED" ||
			e.pilot !== "UNVERIFIED"
		)
			return "BLOCKED";
		const plan = planAutonomousEarly(m.qualifiedAt, e.reservations);
		if (
			plan === "BLOCKED" ||
			plan.startAt !== m.startAt ||
			plan.run !== m.run ||
			plan.leaseUntil !== m.leaseUntil
		)
			return "BLOCKED";
	} else if (
		m.mode === "DAY"
			? m.run !== "PAPER-C-20270131-v1" || e.stopDay !== "RELEASED"
			: !autonomousId(m.run) ||
				!m.run.startsWith("PAPER-C-CONTINUOUS-") ||
				e.pilot !== "MATCH"
	)
		return "BLOCKED";
	if (
		e.remote !== "MATCH" ||
		!autonomousHash(e.remoteHash) ||
		!Array.isArray(e.receipts) ||
		e.receipts.length !== autonomousGates.length
	)
		return "BLOCKED";
	try {
		if (e.candidate !== JSON.stringify(m)) return "BLOCKED";
	} catch {
		return "BLOCKED";
	}
	const claims = {
		ARTIFACT: {
			workerVersion: m.workerVersion,
			image: m.image,
			codeHash: m.codeHash,
			schema: m.policy.schema,
		},
		NUMERIC_PARITY: {
			target: true,
			exact: true,
			oracleSha256: grid.oracleSha256,
		},
		WATCH: { independent: true, alertTested: true },
		STOP: { independent: true, durable: true },
		BUDGET: {
			weighted: true,
			shared: true,
			costLimit: m.costLimit,
			parallel: true,
		},
		APPROVAL: { human: true, mode: m.mode, exclusive: true },
	};
	const gates = new Set<string>(),
		issuers = new Set<string>(),
		digests = new Set<string>();
	for (const r of e.receipts) {
		if (
			!r ||
			!autonomousGates.includes(r.gate) ||
			gates.has(r.gate) ||
			!autonomousId(r.issuer) ||
			issuers.has(r.issuer) ||
			!autonomousHash(r.digest) ||
			digests.has(r.digest) ||
			r.origin !== "PRIVATE_VERIFIED" ||
			r.hash !== m.hash ||
			r.run !== m.run ||
			!autonomousTime(r.verifiedAt) ||
			r.verifiedAt > now ||
			(m.mode === "EARLY" && r.verifiedAt < (m.qualifiedAt ?? Infinity)) ||
			!autonomousTime(r.expiresAt) ||
			r.expiresAt < m.leaseUntil ||
			!sameJson(r.claims, claims[r.gate as Gate])
		)
			return "BLOCKED";
		gates.add(r.gate);
		issuers.add(r.issuer);
		digests.add(r.digest);
	}
	return "READY";
}
