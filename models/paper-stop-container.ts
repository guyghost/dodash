import type {
	ContainerProbeEvent as Event,
	PaperStopContainerProof as Proof,
	ContainerProbeState as State,
} from "./paper-stop-container.types.js";
import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";

const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"] as const;
const limitMs = 300_000;

export function resolveContainerTick(
	configured: unknown,
	scheduledTime: number,
	now: number,
) {
	return resolveContainerDayTick(23, configured, scheduledTime, now);
}

export function resolveContainerDayTick(
	day: 23 | 24 | 25 | 26,
	configured: unknown,
	scheduledTime: number,
	now: number,
) {
	if (configured === undefined) return "DISARMED";
	if (typeof configured !== "string" || !/^\d{13}$/.test(configured))
		return "INVALID_CONFIG";
	const at = Number(configured);
	if (
		at % 60000 !== 0 ||
		(day !== 23 && day !== 24 && day !== 25 && day !== 26) ||
		at < Date.UTC(2026, 11, day) ||
		at >= Date.UTC(2026, 11, day + 1)
	)
		return "INVALID_CONFIG";
	if (
		!Number.isSafeInteger(scheduledTime) ||
		scheduledTime < at ||
		scheduledTime >= at + 60000
	)
		return "WRONG_TICK";
	if (!Number.isSafeInteger(now) || now < scheduledTime || now >= at + 60000)
		return "OUTSIDE_WINDOW";
	return "ADMIT";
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
const positive = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && n > 0;
function readStep<R extends 12 | 13>(input: unknown, revision: R) {
	if (!exact(input, ["revision", "positions", "fingerprint", "elapsedMs"]))
		return null;
	const { positions, fingerprint, elapsedMs } = input;
	if (
		input.revision !== revision ||
		!exact(positions, products) ||
		typeof fingerprint !== "string" ||
		!/^[a-f0-9]{64}$/.test(fingerprint) ||
		!positive(elapsedMs)
	)
		return null;
	const copy: Record<string, Position | null> = {};
	for (const id of products) {
		const p = positions[id];
		if (p === null) {
			copy[id] = null;
			continue;
		}
		if (!exact(p, ["side", "quantity", "stop", "enteredAt"])) return null;
		const { side, quantity, stop, enteredAt } = p;
		if (
			(side !== "LONG" && side !== "SHORT") ||
			!positive(quantity) ||
			!positive(stop) ||
			!positive(enteredAt) ||
			!Number.isSafeInteger(enteredAt)
		)
			return null;
		copy[id] = Object.freeze({ side, quantity, enteredAt, stop });
	}
	return Object.freeze({
		revision,
		positions: Object.freeze(copy),
		fingerprint,
		elapsedMs,
	});
}
function readProof(input: unknown): Proof | null {
	if (!exact(input, ["scenario", "node", "platform", "arch", "steps"]))
		return null;
	const { scenario, node, platform, arch, steps } = input;
	if (
		scenario !== "P2.1j" ||
		node !== "v22.23.3" ||
		platform !== "linux" ||
		arch !== "x64" ||
		!Array.isArray(steps) ||
		steps.length !== 2 ||
		Reflect.ownKeys(steps).length !== 3
	)
		return null;
	const first = readStep(steps[0], 12),
		second = readStep(steps[1], 13);
	if (!first || !second) return null;
	return Object.freeze({
		scenario,
		node,
		platform,
		arch,
		steps: Object.freeze([first, second] as const),
	});
}
// Témoin synthétique indépendant de l'exécution Node dans le conteneur.
function verdict(proof: Proof | null) {
	if (!proof) return "INVALID_PROOF";
	const [first, second] = proof.steps,
		sol = first.positions["SOL-USD"];
	return first.fingerprint ===
		"7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021" &&
		second.fingerprint ===
			"24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6" &&
		sol?.side === "LONG" &&
		sol.quantity === 5.183766069736804 &&
		sol.enteredAt === Date.UTC(2026, 11, 23, 12) &&
		sol.stop === 165.1895926307038 &&
		products.every(
			(id) =>
				(id === "SOL-USD" || first.positions[id] === null) &&
				second.positions[id] === null,
		)
		? "MATCH"
		: "DIVERGENT";
}
export function resolvePaperStopContainer(proof: unknown) {
	return verdict(readProof(proof));
}
export function initialContainerProbe(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		startedAt: null,
		lastAt: null,
		proof: null,
	});
}
export function resolveContainerProbe(s: State, event: Event): State {
	if (s.status !== "idle" && s.status !== "running") return s;
	const { type, now } = event;
	if (!Number.isSafeInteger(now) || now < (s.lastAt ?? 0))
		return Object.freeze({ ...s, status: "failed", code: "INVALID_TIME" });
	const current = { ...s, lastAt: now };
	if (type === "STOP" || (type === "RECOVER" && s.status === "running"))
		return Object.freeze({
			...current,
			status: "halted",
			code: type === "STOP" ? "STOP" : "LOST",
		});
	if (s.startedAt !== null && now - s.startedAt >= limitMs)
		return Object.freeze({ ...current, status: "failed", code: "EXPIRED" });
	if (type === "FAIL")
		return Object.freeze({ ...current, status: "failed", code: "FAIL" });
	if (type === "RECOVER") return Object.freeze(current);
	if (type === "PROBE")
		return s.status === "running"
			? Object.freeze(current)
			: Object.freeze({
					...current,
					status: "running",
					code: "RESERVED",
					startedAt: now,
				});
	if (type !== "RESULT" || s.status !== "running")
		return Object.freeze({
			...current,
			status: "failed",
			code: "INVALID_SEQUENCE",
		});
	const proof = readProof(event.proof),
		code = verdict(proof);
	return Object.freeze({
		...current,
		proof,
		code,
		status: code === "MATCH" ? "ended" : "failed",
	});
}
