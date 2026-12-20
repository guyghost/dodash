import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	EnduranceCode,
	EnduranceEffect,
	EnduranceEvidence,
	EnduranceInput,
	EnduranceManifest,
	EnduranceResult,
	EnduranceState,
} from "./paper-abc-endurance.types.js";

export type * from "./paper-abc-endurance.types.js";

export const ABC_ENDURANCE = Object.freeze({
	runId: "ABC-ENDURANCE-v1",
	count: 144,
	maxAttempts: 152,
	maxElapsedMs: 30_000,
	maxDbBytes: 16 * 1024 * 1024,
	maxRowsWritten: 25_000,
	maxDurationMs: 45 * 60_000,
	maxAccessMs: 60 * 60_000,
	interruptAt: 48,
	pauseAfter: 72,
	pauseMs: 90_000,
	unknownAt: 96,
});
const limits = ABC_ENDURANCE;
const natural = (n: number) => Number.isSafeInteger(n) && n >= 0;
const clock = (n: number) => natural(n) && n <= 8_640_000_000_000_000;
const digest = (s: unknown) =>
	typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

/** Horloge économique du seul lot suivant, indépendante des délais de la sonde. */
export function enduranceSyntheticNow(cursor: number) {
	return natural(cursor) && cursor < limits.count
		? ABC_CONTINUOUS.firstClose + cursor * ABC_CONTINUOUS.intervalMs + 60_000
		: null;
}

function configured(m: EnduranceManifest, checkAll: boolean) {
	return (
		m?.runId === limits.runId &&
		m.preflight === true &&
		typeof m.version === "string" &&
		/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(m.version) &&
		clock(m.issuedAt) &&
		clock(m.expiresAt) &&
		m.expiresAt > m.issuedAt &&
		m.expiresAt - m.issuedAt <= limits.maxAccessMs &&
		Array.isArray(m.hashes) &&
		m.hashes.length === limits.count &&
		(!checkAll ||
			(Array.from(m.hashes).every(digest) &&
				new Set(m.hashes).size === limits.count))
	);
}

function result(
	state: EnduranceState,
	code: EnduranceCode,
	effect: EnduranceEffect = "NONE",
): EnduranceResult {
	return { state, code, effect };
}
const conflict = () => result("halted", "CONFLICT");
const runtimeError = () => result("failed", "RUNTIME_ERROR");

/** Le journal atteste les douze décisions, opérations et trois révisions, pas la télémétrie. */
function confirmed(m: EnduranceManifest, e: EnduranceEvidence) {
	return (
		e.cursor > 0 &&
		e.proof === "PRESENT" &&
		digest(e.hash) &&
		m.hashes[e.cursor - 1] === e.hash
	);
}
function matchesPrevious(m: EnduranceManifest, e: EnduranceEvidence) {
	return e.cursor === 0
		? e.hash === undefined
		: digest(e.hash) && e.hash === m.hashes[e.cursor - 1];
}

function budget({ event, evidence: e }: EnduranceInput) {
	if (![e.attempts, e.rowsWritten, e.dbBytes, e.elapsedMs].every(natural))
		return runtimeError();
	// VERIFY précède l'incrément ; les autres événements utilisent la réservation déjà comptée.
	if (
		e.attempts > limits.maxAttempts ||
		(event === "VERIFY" && e.attempts === limits.maxAttempts) ||
		e.elapsedMs >= limits.maxElapsedMs ||
		e.dbBytes >= limits.maxDbBytes ||
		e.rowsWritten >= limits.maxRowsWritten
	)
		return result("halted", "BUDGET_LIMIT");
	return null;
}

export function resolvePaperAbcEndurance(
	input: EnduranceInput,
): EnduranceResult {
	const { state, manifest: m, event, evidence: e, now } = input;
	if (e?.authorized !== true) return result(state, "FORBIDDEN");
	if (event === "CLEANUP_UNVERIFIED")
		return result(
			state === "completed" || state === "halted" ? state : "failed",
			event,
		);
	if (state === "completed") return result(state, "COMPLETED");
	if (state === "failed") return result(state, "FAILED");
	if (state === "halted") return result(state, "HALTED");
	if (
		event === "OPERATOR_STOP" ||
		(event === "STOP" && state !== "draining") ||
		(e.stopped && state !== "stopped" && state !== "draining")
	)
		return result("halted", "OPERATOR_STOP");
	if (
		event === "INVALID_CONFIG" ||
		!configured(m, state === "idle" || state === "checking")
	)
		return result("failed", "INVALID_CONFIG");
	if (!clock(now) || now < m.issuedAt) return runtimeError();
	if (
		event === "EXPIRED" ||
		now >= m.expiresAt ||
		now - m.issuedAt >= limits.maxDurationMs
	)
		return result("halted", "EXPIRED");
	if (event === "STORAGE_UNAVAILABLE" || event === "RUNTIME_ERROR")
		return result("failed", event);
	if (event === "BUDGET_LIMIT" || event === "MISMATCH")
		return result("halted", event);
	if (event === "CONFLICT" || e.proof === "CONFLICT") return conflict();
	if (
		event === "VERIFY" &&
		(e.busy ||
			["recovering", "running", "comparing", "committing"].includes(state))
	)
		return result(state, "BUSY");
	const limit = budget(input);
	if (limit) return limit;
	if (!natural(e.cursor) || e.cursor > limits.count || e.cursor > e.attempts)
		return conflict();
	if (state === "idle" && event === "PREFLIGHT")
		return result("checking", event, "CHECK");
	if (state === "checking" && event === "READY")
		return result("waiting", event);

	const { cursor } = e;
	if (
		(cursor >= limits.interruptAt && e.interrupted48 !== true) ||
		(cursor < limits.interruptAt - 1 && e.interrupted48) ||
		(cursor < limits.unknownAt && e.reconciled96) ||
		(cursor >= limits.unknownAt &&
			!e.reconciled96 &&
			!(
				cursor === limits.unknownAt &&
				state === "recovering" &&
				event === "COMMITTED"
			))
	)
		return conflict();
	if (state === "stopped" && event === "VERIFY")
		return e.stopped === true && cursor === limits.count && confirmed(m, e)
			? result("completed", "COMPLETED")
			: conflict();
	if (state === "draining" && event === "STOP")
		return cursor === limits.count && confirmed(m, e)
			? result("stopped", "STOP", "STOP")
			: conflict();

	if (
		event === "COMMITTED" &&
		(state === "committing" || state === "recovering" || state === "waiting")
	) {
		if (
			!confirmed(m, e) ||
			e.revision !== cursor ||
			(cursor === limits.unknownAt && state === "committing")
		)
			return conflict();
		if (state === "waiting") return result(state, "DUPLICATE");
		return result(cursor === limits.count ? "draining" : "waiting", event);
	}
	if (cursor >= limits.count) return conflict();
	if (state === "committing" && event === "COMMIT_UNKNOWN")
		return result("recovering", event, "READ");
	if (state === "recovering" && event === "ABSENT")
		return e.proof === "ABSENT" &&
			e.revision === cursor + 1 &&
			matchesPrevious(m, e)
			? result("waiting", event)
			: conflict();

	if (cursor === limits.pauseAfter) {
		if (
			e.pausedAt === undefined ||
			!clock(e.pausedAt) ||
			e.pausedAt < m.issuedAt ||
			e.pausedAt > now
		)
			return conflict();
		if (now - e.pausedAt < limits.pauseMs) return result("waiting", "PAUSE");
	}
	if (state === "waiting" && event === "VERIFY")
		return result("recovering", event, "ADMIT");
	// La coupure 48 a consommé une réservation : impossible de réutiliser
	// cette même tentative pour valider le lot à la reprise.
	if (e.attempts <= cursor + (e.interrupted48 ? 1 : 0)) return conflict();
	if (state === "recovering" && event === "DUE") {
		if (
			cursor === 0
				? e.proof === "PRESENT" || !matchesPrevious(m, e)
				: !confirmed(m, e)
		)
			return conflict();
		return result("running", event, "RUN");
	}
	if (state === "running" && event === "STAGED")
		return result("comparing", event, "COMPARE");
	if (state === "comparing" && event === "MATCH") {
		if (e.revision !== cursor + 1) return conflict();
		if (!digest(e.hash) || e.hash !== m.hashes[cursor])
			return result("halted", "MISMATCH");
		if (e.revision === limits.interruptAt && !e.interrupted48)
			return result("waiting", "INTERRUPTED", "INTERRUPT");
		return result("committing", event, "COMMIT");
	}
	return runtimeError();
}
