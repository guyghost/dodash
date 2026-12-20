import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	PilotEvidence,
	PilotGate,
	PilotInput,
	PilotResult,
} from "./paper-abc-pilot.types.js";

export type * from "./paper-abc-pilot.types.js";

// Reuse only immutable calendar and economics. Never use this candidate to
// initialize the synthetic coordinator, nor inherit a journal or a position.
export const ABC_PILOT = Object.freeze({
	...ABC_CONTINUOUS,
	version: "P1.9-v1",
	transport: "PUBLIC_CANDLES",
	indicators: "TAU_200",
	numericProfile: "POWER_QUARTER_V1_EXACT",
	oracleSha256:
		"9a88667ce135b88879ed32a93a4496e4e4231bd3a12def174447a5fcf19a8c94",
	namespace: "paper-abc-c3/ABC-20270202-v1",
	books: Object.freeze({
		A: "ABC-20270202-v1:A",
		B: "ABC-20270202-v1:B",
		C: "ABC-20270202-v1:C",
	}),
} as const);
// Exact serialized identity, not a caller-provided digest. The operator shell
// prints its SHA-256 for review. A separate artifact hash pins executable code.
export const pilotCandidate = JSON.stringify(ABC_PILOT);
const gates: readonly PilotGate[] = Object.freeze([
	"MANIFEST",
	"NUMERIC_PARITY",
	"WATCH",
	"STOP",
	"BUDGET",
	"APPROVAL",
]);
export function initialPaperAbcPilot(): PilotResult {
	return {
		state: "idle",
		code: "DISABLED",
		missing: gates,
		checkedAt: null,
		evidenceAt: null,
		effect: "NONE",
	};
}
function validTime(n: number) {
	return Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
}
function bound(e: PilotEvidence | undefined, now: number): e is PilotEvidence {
	return (
		e?.origin === "PRIVATE_VERIFIED" &&
		e.candidate === pilotCandidate &&
		typeof e.artifactHash === "string" &&
		/^[0-9a-f]{64}$/.test(e.artifactHash) &&
		validTime(e.verifiedAt) &&
		validTime(e.expiresAt) &&
		e.verifiedAt <= now &&
		now < e.expiresAt &&
		now < ABC_PILOT.startAt
	);
}
function exact(value: unknown, expected: unknown): boolean {
	if (value === expected) return true;
	if (
		!value ||
		!expected ||
		typeof value !== "object" ||
		typeof expected !== "object" ||
		Array.isArray(value) !== Array.isArray(expected)
	)
		return false;
	const keys = Object.keys(expected);
	return (
		Object.keys(value).length === keys.length &&
		keys.every(
			(k) =>
				Object.hasOwn(value, k) &&
				exact(Reflect.get(value, k), Reflect.get(expected, k)),
		)
	);
}
/** Offline preparation only. Even a complete verified dossier cannot issue
 * market requests, mutate books or arm a campaign through this adapter. */
export function resolvePaperAbcPilot({
	manifest,
	previous,
	now,
	event,
	evidence,
	human,
	reconciled,
}: PilotInput): PilotResult {
	const quiet: PilotResult = { ...previous, effect: "NONE" };
	if (previous.state === "halted" || previous.state === "failed")
		return event === "RESET" && human === true && reconciled === true
			? initialPaperAbcPilot()
			: quiet;
	if (event === "STOP") return { ...quiet, state: "halted", code: "STOPPED" };
	if (event === "ARM" || event === "TICK")
		return { ...quiet, code: "NOT_AUTHORIZED" };
	if (event === "RESET") return quiet;
	const checking = previous.state === "checking" && event === "CHECKED";
	const prepare = previous.state === "idle" && event === "PREPARE";
	const recheck = previous.state === "blocked" && event === "RECHECK";
	if (!checking && !prepare && !recheck) return quiet;
	if (
		!validTime(now) ||
		now < (previous.checkedAt ?? 0) ||
		(manifest !== null && !exact(manifest, ABC_PILOT))
	)
		return {
			...quiet,
			state: "failed",
			code: "INVALID_CONFIG",
			missing: gates,
		};
	const usable = bound(evidence, now);
	if (
		recheck &&
		(!usable || evidence.verifiedAt <= (previous.evidenceAt ?? -1))
	)
		return quiet;
	if (!checking)
		return {
			...quiet,
			state: "checking",
			code: "CHECKING",
			checkedAt: now,
			effect: "CHECK",
		};
	const missing =
		manifest && usable
			? gates.filter(
					(key) =>
						!Object.hasOwn(evidence.gates ?? {}, key) ||
						evidence.gates[key] !== evidence.artifactHash,
				)
			: gates;
	return {
		...quiet,
		missing,
		checkedAt: now,
		evidenceAt: usable ? evidence.verifiedAt : null,
		...(missing.length
			? ({ state: "blocked", code: "MISSING_EVIDENCE" } as const)
			: ({ state: "ready", code: "READY" } as const)),
	};
}
