import type {
	PaperStopReplayEvent as Event,
	ReplayBinding,
	ReplayTarget,
	ReplayVeto,
	PaperStopReplayCheckpoint as State,
} from "./paper-stop-autonomous-replay.types.js";

export type * from "./paper-stop-autonomous-replay.types.js";

const hash = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const time = (v: number) => Number.isSafeInteger(v) && v >= 0;
function identity(v: ReplayBinding) {
	return (
		v &&
		hash(v.manifest) &&
		hash(v.root) &&
		time(v.generation) &&
		v.generation > 0
	);
}
function equal(a: ReplayTarget, b: ReplayTarget) {
	return a.seq === b.seq && a.head === b.head && a.bookHash === b.bookHash;
}
export function initialPaperStopReplayCheckpoint(): State {
	return {
		status: "idle",
		code: "IDLE",
		binding: null,
		deadline: 0,
		lastAt: 0,
		checkpoint: null,
		frozen: null,
	};
}
export function resolvePaperStopReplayCheckpoint(s: State, e: Event): State {
	if (s.status === "failed" || s.status === "halted" || s.status === "checked")
		return e.type === "RESET" ? initialPaperStopReplayCheckpoint() : s;
	const veto = (code: ReplayVeto): State => ({
		...s,
		status: ["STOP", "INCOMPLETE", "UNCERTAIN"].includes(code)
			? "halted"
			: "failed",
		code,
		lastAt: time(e.now) ? Math.max(e.now, s.lastAt) : s.lastAt,
	});
	if (e.type === "STOP") return veto("STOP");
	if (!time(e.now) || e.now < s.lastAt) return veto("INVALID_JOURNAL");
	if (s.binding && e.now >= s.deadline) return veto("EXPIRED");
	if (e.type === "VETO")
		return veto(
			[
				"STOP",
				"INCOMPLETE",
				"UNCERTAIN",
				"INVALID_JOURNAL",
				"MISMATCH",
				"EXPIRED",
			].includes(e.code)
				? e.code
				: "INVALID_JOURNAL",
		);
	if (e.type === "OPEN") {
		if (s.status !== "idle" || !identity(e.binding) || !time(e.deadline))
			return veto("INVALID_JOURNAL");
		if (e.now >= e.deadline) return veto("EXPIRED");
		return {
			...s,
			status: "following",
			code: "OPEN",
			binding: { ...e.binding },
			deadline: e.deadline,
			lastAt: e.now,
		};
	}
	const binding = s.binding;
	if (
		!binding ||
		e.type === "RESET" ||
		!identity(e.binding) ||
		binding.manifest !== e.binding.manifest ||
		binding.generation !== e.binding.generation ||
		binding.root !== e.binding.root
	)
		return veto("INVALID_JOURNAL");
	const tip = e.tip,
		prior = s.checkpoint;
	if (
		!tip ||
		!time(tip.seq) ||
		tip.seq === 0 ||
		!hash(tip.head) ||
		!hash(tip.bookHash)
	)
		return veto("INVALID_JOURNAL");
	if (
		prior &&
		(tip.seq < prior.seq || (tip.seq === prior.seq && !equal(prior, tip)))
	)
		return veto("MISMATCH");
	if (e.type === "FREEZE") {
		if (s.status !== "following") return veto("INVALID_JOURNAL");
		return {
			...s,
			status: "draining",
			code: "FROZEN",
			lastAt: e.now,
			frozen: { ...tip },
		};
	}
	if (e.from !== (prior?.seq ?? 0)) return veto("INCOMPLETE");
	if (e.parent !== (prior?.head ?? binding.root)) return veto("MISMATCH");
	if (!time(e.tip.ackAt) || e.tip.ackAt > e.now) return veto("UNCERTAIN");
	if (
		prior &&
		(e.tip.ackAt < prior.ackAt ||
			(tip.seq === prior.seq && e.tip.ackAt !== prior.ackAt))
	)
		return veto("MISMATCH");
	if (e.type === "CHECKPOINT") {
		if (s.status !== "following" || tip.seq <= e.from)
			return veto("INVALID_JOURNAL");
		return {
			...s,
			lastAt: e.now,
			code: "CHECKPOINT",
			checkpoint: { ...e.tip },
		};
	}
	if (e.type !== "CAUGHT_UP" || s.status !== "draining" || !s.frozen)
		return veto("INVALID_JOURNAL");
	if (!equal(tip, s.frozen)) return veto("MISMATCH");
	if (e.complete !== true) return veto("INCOMPLETE");
	return {
		...s,
		status: "checked",
		code: "CHECKED",
		lastAt: e.now,
		checkpoint: { ...e.tip },
	};
}
