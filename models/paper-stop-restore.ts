import type {
	PaperStopRestoreEvent as Event,
	PaperStopRestoreProof as Proof,
	PaperStopRestoreState as State,
} from "./paper-stop-restore.types.js";

// Octets JSON du témoin indépendant Node, jamais les octets déclarés par le processus distant.
export const STOP_RESTORE_SNAPSHOTS = Object.freeze({
	12: Object.freeze({
		snapshotHash:
			"5f1370f933260f48fe8d6ff1a49cdde748895f8773ce02967d56772dd9fb3b5f",
		snapshotBytes: 196039,
	}),
	13: Object.freeze({
		snapshotHash:
			"ff88de28fca03d57ed9f670626ee474e3c389c5036a44b847bc27c76e1aa0c83",
		snapshotBytes: 195821,
	}),
});
const flat = Object.freeze({
	"BTC-USD": null,
	"ETH-USD": null,
	"SOL-USD": null,
	"XRP-USD": null,
});
export const STOP_RESTORE_SOL = Object.freeze({
	side: "LONG",
	quantity: 5.183766069736804,
	enteredAt: Date.UTC(2026, 11, 23, 12),
	stop: 165.1895926307038,
} as const);
const protectedSol = Object.freeze({ ...flat, "SOL-USD": STOP_RESTORE_SOL });
const fingerprints = {
	12: "7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021",
	13: "24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6",
};
const limit = 300_000;
export function isRestoreBootId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
			value,
		)
	);
}
function exact(
	value: unknown,
	keys: readonly string[],
): value is Record<string, unknown> {
	return (
		!!value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Reflect.ownKeys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}
function proof(
	input: unknown,
	revision: 12 | 13,
	prior: Proof | null,
): Proof | null {
	if (
		!exact(input, [
			"scenario",
			"node",
			"platform",
			"arch",
			"bootId",
			"revision",
			"steps",
			"parent",
			"snapshotHash",
			"snapshotBytes",
			"positions",
			"fingerprint",
			"elapsedMs",
		])
	)
		return null;
	const { scenario, node, platform, arch, bootId, elapsedMs, positions } =
		input;
	const { snapshotHash, snapshotBytes } = STOP_RESTORE_SNAPSHOTS[revision];
	const steps = revision === 12 ? 12 : 1,
		parent = prior?.snapshotHash ?? null,
		fingerprint = fingerprints[revision];
	if (
		scenario !== "P2.1k" ||
		node !== "v22.23.3" ||
		platform !== "linux" ||
		arch !== "x64" ||
		input.revision !== revision ||
		input.steps !== steps ||
		input.parent !== parent ||
		input.fingerprint !== fingerprint ||
		!isRestoreBootId(bootId) ||
		bootId === prior?.bootId ||
		typeof elapsedMs !== "number" ||
		!Number.isFinite(elapsedMs) ||
		elapsedMs <= 0 ||
		elapsedMs >= limit ||
		snapshotBytes <= 0 ||
		snapshotBytes > 1048576 ||
		input.snapshotBytes !== snapshotBytes ||
		input.snapshotHash !== snapshotHash ||
		!exact(positions, Object.keys(flat))
	)
		return null;
	const expected = revision === 12 ? protectedSol : flat;
	for (const [id, p] of Object.entries(expected)) {
		const actual = positions[id];
		if (p === null) {
			if (actual !== null) return null;
			continue;
		}
		if (
			!exact(actual, Object.keys(p)) ||
			Object.entries(p).some(([k, v]) => actual[k] !== v)
		)
			return null;
	}
	return Object.freeze({
		scenario,
		node,
		platform,
		arch,
		bootId,
		revision,
		steps,
		parent,
		snapshotHash,
		snapshotBytes,
		positions: expected,
		fingerprint,
		elapsedMs,
	});
}
export function initialPaperStopRestore(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		revision: 0,
		startedAt: null,
		lastAt: null,
		first: null,
		second: null,
	});
}
export function resolvePaperStopRestore(state: State, event: Event): State {
	const { status, startedAt, lastAt } = state;
	if (status === "failed" || status === "ended" || status === "halted")
		return state;
	const { type, now } = event;
	if (!Number.isSafeInteger(now) || now < (lastAt ?? 0))
		return Object.freeze({ ...state, status: "failed", code: "INVALID_TIME" });
	const s = { ...state, lastAt: now };
	function fail(code: State["code"]): State {
		return Object.freeze({ ...s, status: "failed", code });
	}
	if (
		type === "STOP" ||
		(type === "RECOVER" && status !== "idle" && status !== "offline")
	)
		return Object.freeze({
			...s,
			status: "halted",
			code: type === "STOP" ? "STOP" : "LOST",
		});
	if (type === "FAIL") return fail("FAIL");
	// À la relecture, ne pas admettre une sauvegarde modifiée même si le statut est plausible.
	const expected =
		status === "idle" || status === "computing12"
			? 0
			: status === "restored"
				? 13
				: 12;
	const first = proof(s.first, 12, null);
	if (
		state.revision !== expected ||
		(expected === 0 ? s.first !== null : !first)
	)
		return fail("INVALID_PROOF");
	const second = proof(s.second, 13, first);
	if (expected === 13 ? !second : s.second !== null)
		return fail("INVALID_PROOF");
	if (status === "idle" || status === "offline") {
		if (startedAt !== null) return fail("INVALID_SEQUENCE");
		if (type === "RECOVER") return Object.freeze({ ...s, first });
		if (status === "idle" && type === "RESERVE_12")
			return Object.freeze({
				...s,
				status: "computing12",
				code: "RESERVED_12",
				startedAt: now,
			});
		if (status === "offline" && type === "RESERVE_13")
			return Object.freeze({
				...s,
				first,
				status: "computing13",
				code: "RESERVED_13",
				startedAt: now,
			});
		return fail("INVALID_SEQUENCE");
	}
	if (
		startedAt === null ||
		!Number.isSafeInteger(startedAt) ||
		startedAt < 0 ||
		lastAt === null ||
		startedAt > lastAt
	)
		return fail("INVALID_TIME");
	if (now - startedAt >= limit) return fail("EXPIRED");
	if (status === "computing12" && type === "SAVE_12") {
		const saved = proof(event.proof, 12, null);
		return saved
			? Object.freeze({
					...s,
					status: "saved",
					code: "SAVED",
					revision: 12,
					first: saved,
				})
			: fail("INVALID_PROOF");
	}
	if (status === "saved" && type === "STOPPED_12")
		return Object.freeze({
			...s,
			status: "offline",
			code: "OFFLINE",
			startedAt: null,
			first,
		});
	if (status === "computing13" && type === "SAVE_13") {
		const saved = proof(event.proof, 13, first);
		return saved
			? Object.freeze({
					...s,
					status: "restored",
					code: "RESTORED",
					revision: 13,
					first,
					second: saved,
				})
			: fail("INVALID_PROOF");
	}
	if (status === "restored" && type === "STOPPED_13")
		return Object.freeze({
			...s,
			status: "ended",
			code: "MATCH",
			startedAt: null,
			first,
			second,
		});
	return fail("INVALID_SEQUENCE");
}
