import {
	autonomousGates,
	autonomousPolicy,
	autonomousHash as hash,
	autonomousTime as time,
} from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import { diagnoseReleaseDossier } from "./paper-stop-autonomous-release.dossier.js";
import type {
	PaperStopAutonomousReleaseEvent as Event,
	ReleaseCandidate,
	ReleaseFailure,
	ReleaseMissing,
	ReleaseQualification,
	ReleaseStage,
	PaperStopAutonomousReleaseReport as Report,
	PaperStopAutonomousReleaseState as State,
} from "./paper-stop-autonomous-release.types.js";
import { STOP_DAY } from "./paper-stop-day.js";
import { sameJson, snapshot } from "./paper-stop-market-relay.book.js";

export type * from "./paper-stop-autonomous-release.types.js";
export const autonomousReleaseRemoteHash =
	"0391755a0a6477292159a5ed1abbc081ade373d0a45a2522e2d44f57a74b9ecc";
// Projection du vérificateur privé, jamais une commande reçue d'un utilisateur.
const pinned: ReleaseQualification = Object.freeze({
	verdict: "MATCH",
	profile: "clock-remote-checkpoint",
	origin: "PRIVATE_REPLAY",
	cronAt: 1798302060000,
	remoteHash: autonomousReleaseRemoteHash,
	exportHash:
		"a7f2282242c96d921ae623273ac7492806da9b2bfe5c927efec1be37e0ab8b70",
	sqliteSha256:
		"d117c3e33a99f235509de64c17a224142de7838cd6757a36931c939838a8aba3",
	root: "9ce16f7378f56ee135d6248cf4f21eb9ed6a77084e6a695c18ecfea57dbbbc17",
	sealHash: "7c93a149f8037f1b9fe00ac4f8ba9814b9d69eda9890d7e930342978bae053dd",
	finalBookHash:
		"bf45c7b9100c9b03d025b6fbfc5f4c1fdfef6e16441d79978907b4a43937077f",
	firstReadAt: 1798304783081,
	secondReadAt: 1798304790488,
});
const missing: readonly ReleaseMissing[] = Object.freeze([
	"CANDIDATE",
	"QUALIFICATION",
	"STAGED",
	"DEPLOYED",
	"DOSSIER",
	"CALENDAR",
	...autonomousGates,
]);
export function initialPaperStopAutonomousRelease(): State {
	return Object.freeze({
		status: "idle",
		code: "DISABLED",
		generation: 1,
		lastAt: 0,
		candidate: null,
		stage: null,
		workerVersion: null,
		validUntil: null,
		consumed: Object.freeze([]),
		missing,
	});
}
function change(s: State, patch: Partial<State>): State {
	return Object.freeze({ ...s, ...patch });
}
const terminal = (s: State) => s.status === "halted" || s.status === "failed";
const fail = (s: State, code: ReleaseFailure = "INVALID_PROOF") =>
	change(s, { status: "failed", code, validUntil: null });
function advance(
	s: State,
	status: State["status"],
	patch: Partial<State> = {},
): State {
	return change(s, {
		...patch,
		status,
		code: "BLOCKED",
		missing: Object.freeze(s.missing.slice(1)),
	});
}
function candidate(c: ReleaseCandidate, now: number) {
	const early = c.mode === "EARLY";
	const plan =
		early && c.qualifiedAt !== undefined
			? planAutonomousEarly(c.qualifiedAt, [])
			: null;
	if (
		plan === "BLOCKED" ||
		(early && (!plan || plan.qualifiedAt > now || now >= plan.startAt))
	)
		return false;
	return (
		sameJson(c, {
			mode: plan ? "EARLY" : "DAY",
			...(plan ? { qualifiedAt: plan.qualifiedAt } : {}),
			run: plan?.run ?? "PAPER-C-20270131-v1",
			policy: autonomousPolicy,
			startAt: plan?.startAt ?? STOP_DAY.startAt,
			image: c.image,
			codeHash: c.codeHash,
			configHash: c.configHash,
		}) &&
		hash(c.codeHash) &&
		hash(c.configHash) &&
		typeof c.image === "string" &&
		c.image.startsWith("sha256:") &&
		hash(c.image.slice(7)) &&
		c.image !==
			"sha256:fce694f9546a2edc20d6a3404143bbf6898e26ee843b5443edb02f6b8cb5f9ca"
	);
}
function stage(c: ReleaseCandidate | null, p: ReleaseStage) {
	return (
		c &&
		sameJson(p, {
			codeHash: c.codeHash,
			configHash: c.configHash,
			image: c.image,
			rollbackHash: p.rollbackHash,
			buildHash: p.buildHash,
			testsHash: p.testsHash,
		}) &&
		hash(p.rollbackHash) &&
		hash(p.buildHash) &&
		hash(p.testsHash)
	);
}
export function resolvePaperStopAutonomousRelease(
	previous: State,
	e: Event,
): State {
	if (terminal(previous) && e?.type !== "RESET") return previous;
	if (!e || !time(e.now) || e.now < previous.lastAt)
		return terminal(previous) ? previous : fail(previous, "INVALID_TIME");
	const s = change(previous, { lastAt: e.now });
	if (e.generation !== s.generation)
		return terminal(previous) ? previous : fail(s);
	if (e.type === "RESET")
		return terminal(previous) || s.status === "idle"
			? change(initialPaperStopAutonomousRelease(), {
					lastAt: e.now,
					generation: s.generation + 1,
					consumed: s.consumed,
				})
			: fail(s);
	if (e.type === "STOP" || e.type === "UNCERTAIN")
		return change(s, { status: "halted", code: e.type, validUntil: null });
	if (e.type === "FAIL")
		return fail(
			s,
			[
				"INVALID_CONFIG",
				"INVALID_TIME",
				"INVALID_PROOF",
				"MISMATCH",
				"EXPIRED",
			].includes(e.code)
				? e.code
				: "INVALID_PROOF",
		);
	if (e.type === "PREPARE" && s.status === "idle" && e.candidate == null)
		return s;
	if (e.now >= (s.candidate?.startAt ?? STOP_DAY.startAt))
		return fail(s, "EXPIRED");
	switch (e.type) {
		case "PREPARE": {
			if (s.status !== "idle") return fail(s);
			const c = snapshot(e.candidate);
			return c && candidate(c, e.now)
				? advance(s, "checking", { candidate: c })
				: fail(s, "INVALID_CONFIG");
		}
		case "QUALIFICATION": {
			if (s.status !== "checking") return fail(s);
			const p = e.proof;
			if (!p || p.verdict === "BLOCKED") return s;
			if (!sameJson(p, pinned) || e.now < 1798304790488)
				return fail(s, "MISMATCH");
			return advance(s, "qualified");
		}
		case "STAGED": {
			if (s.status !== "qualified") return fail(s);
			if (!e.proof) return s;
			const p = snapshot(e.proof);
			return p && stage(s.candidate, p)
				? advance(s, "staged", { stage: p })
				: fail(s, "MISMATCH");
		}
		case "DEPLOYED": {
			if (s.status !== "staged") return fail(s);
			if (!e.proof) return s;
			const {
				workerVersion,
				origin,
				approved,
				bindings,
				triggers,
				routes,
				instances,
				...p
			} = e.proof;
			if (
				!sameJson(p, s.stage) ||
				origin !== "PRIVATE_VERIFIED" ||
				approved !== true ||
				bindings !== true ||
				triggers !== 0 ||
				routes !== 0 ||
				instances !== 0 ||
				typeof workerVersion !== "string" ||
				!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
					workerVersion,
				)
			)
				return fail(s, "MISMATCH");
			return advance(s, "dormant", { workerVersion });
		}
		case "INSPECT":
			return s.status === "dormant"
				? change(
						s,
						diagnoseReleaseDossier(s, e.proof, autonomousReleaseRemoteHash),
					)
				: fail(s);
		default:
			return fail(s);
	}
}
export function inspectPaperStopAutonomousRelease(
	s: State,
	now: number,
): Report {
	const { status, code } = s;
	if (!terminal(s)) {
		if (!time(now) || now < s.lastAt)
			return { status: "failed", code: "INVALID_TIME", missing: s.missing };
		if (status !== "idle" && now >= (s.candidate?.startAt ?? STOP_DAY.startAt))
			return { status: "failed", code: "EXPIRED", missing: s.missing };
		if (code === "VERIFIED" && (s.validUntil === null || now >= s.validUntil))
			return {
				status,
				code: "BLOCKED",
				missing: Object.freeze(missing.slice(4)),
			};
	}
	return { status, code, missing: s.missing };
}
