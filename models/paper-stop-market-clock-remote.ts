import type { StopMarketClockCloudState } from "./paper-stop-market-clock-cloud.types.js";
import type {
	StopMarketClockRemoteCloud as Cloud,
	StopMarketClockRemoteEvent as Event,
	StopMarketClockRemoteFailure as Failure,
	StopMarketClockRemoteProfile as Profile,
	StopMarketClockRemoteProof as Proof,
	StopMarketClockRemoteRead as Read,
	StopMarketClockRemoteState as State,
} from "./paper-stop-market-clock-remote.types.js";
import { sameJson } from "./paper-stop-market-relay.book.js";
import { isRestoreBootId } from "./paper-stop-restore.js";

const minute = 60000,
	work = 810000,
	close = 840000,
	health = 30000;
const time = Number.isSafeInteger;
const hash = (v: unknown) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
function identity(
	{
		object,
		mode,
		image,
		version,
	}: Pick<State, "object" | "mode" | "image" | "version">,
	profile: Profile,
) {
	return (
		mode === profile &&
		((profile === "clock-remote" && object === "P2.1y-v1") ||
			(profile === "clock-remote-checkpoint" && object === "P2.1y2-v1")) &&
		typeof image === "string" &&
		image.startsWith("sha256:") &&
		hash(image.slice(7)) &&
		typeof version === "string" &&
		/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			version,
		)
	);
}
// M vient de la configuration de publication ; aucune date de marché n'entre ici.
export function resolveStopMarketClockRemoteTick(
	probeAt: unknown,
	scheduledTime: number,
	now: number,
) {
	if (probeAt === undefined) return "DISARMED";
	if (typeof probeAt !== "string" || !/^\d{13}$/.test(probeAt))
		return "INVALID_CONFIG";
	const at = Number(probeAt);
	if (
		at % minute !== 0 ||
		at < Date.UTC(2026, 11, 26) ||
		at >= Date.UTC(2026, 11, 28)
	)
		return "INVALID_CONFIG";
	if (
		!time(scheduledTime) ||
		scheduledTime < at ||
		scheduledTime >= at + minute
	)
		return "WRONG_TICK";
	return !time(now) || now < scheduledTime || now >= at + minute
		? "OUTSIDE_WINDOW"
		: "ADMIT";
}
export function resolveStopMarketClockRemoteDeadline(s: State, now: number) {
	const limit =
		s.status === "reserved"
			? minute
			: s.status === "running"
				? work
				: s.status === "closing"
					? close
					: 0;
	return limit && time(now) && now >= s.lastAt && now < s.at + limit
		? "OK"
		: "EXPIRED";
}
// La ligne de contrôle ne duplique pas le livre. Le journal P2.1x le conserve et le rejoue.
export function stopMarketClockRemoteCloud({
	status,
	code,
	mode,
	session,
	bootId,
	seq,
	digest,
	ack,
	saleSeq,
}: StopMarketClockCloudState): Cloud {
	return Object.freeze({
		status,
		code,
		mode,
		session,
		bootId,
		seq,
		digest,
		ack,
		saleSeq,
	});
}
function proof(s: State, c: Cloud, ended: boolean) {
	return (
		c?.mode === "WALL" &&
		c.session === "P2.1x-v1" &&
		c.bootId === s.bootId &&
		c.seq === 250 &&
		c.ack === null &&
		c.saleSeq === 246 &&
		hash(c.digest) &&
		(ended
			? c.status === "ended" && c.code === "MATCH" && c.digest === s.digest
			: c.status === "sealed" && c.code === "SEALED")
	);
}
export function initialStopMarketClockRemote(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		at: 0,
		scheduledTime: 0,
		lastAt: 0,
		startedAt: 0,
		bootId: "",
		object: "",
		mode: "",
		image: "",
		version: "",
		digest: "",
	});
}
function change(
	s: State,
	status: State["status"],
	code: State["code"],
	patch: Partial<State> = {},
): State {
	return Object.freeze({ ...s, ...patch, status, code });
}
const fail = (s: State, code: Failure = "INVALID_PROOF") =>
	change(s, "failed", code);
function tick(s: State, e: Extract<Event, { type: "TICK" }>, profile: Profile) {
	if (s.status !== "idle") return s;
	const { probeAt, scheduledTime, now, object, mode, version, image } = e,
		code = resolveStopMarketClockRemoteTick(probeAt, scheduledTime, now);
	if (code === "INVALID_CONFIG") return fail(s, code);
	if (code !== "ADMIT") return change(s, "idle", code);
	if (!identity(e, profile)) return fail(s, "INVALID_CONFIG");
	return change(s, "reserved", "RESERVED", {
		at: Number(probeAt),
		scheduledTime,
		lastAt: now,
		object,
		mode,
		version,
		image,
	});
}
function ready(s: State, e: Extract<Event, { type: "READY" }>) {
	if (s.status !== "reserved") return fail(s);
	const { startedAt, now, bootId } = e;
	if (!time(now) || !time(startedAt) || startedAt < s.lastAt || now < startedAt)
		return fail(s);
	if (
		resolveStopMarketClockRemoteDeadline(s, startedAt) !== "OK" ||
		now >= startedAt + health
	)
		return fail(s, "EXPIRED");
	if (
		!isRestoreBootId(bootId) ||
		e.image !== s.image ||
		e.node !== "22.23.3" ||
		e.platform !== "linux" ||
		e.arch !== "x64"
	)
		return fail(s);
	return change(s, "running", "READY", { bootId, startedAt, lastAt: now });
}
export function resolveStopMarketClockRemote(
	s: State,
	e: Event,
	profile: Profile = "clock-remote",
): State {
	if (["ended", "halted", "failed"].includes(s.status)) return s;
	if (s.status !== "idle" && !identity(s, profile))
		return fail(s, "INVALID_CONFIG");
	switch (e.type) {
		case "TICK":
			return tick(s, e, profile);
		case "READY":
			return ready(s, e);
		case "SEALED":
			if (s.status !== "running") return fail(s);
			if (resolveStopMarketClockRemoteDeadline(s, e.now) !== "OK")
				return fail(s, "EXPIRED");
			if (!proof(s, e.cloud, false)) return fail(s);
			return change(s, "closing", "SEALED", {
				digest: e.cloud.digest,
				lastAt: e.now,
			});
		case "STOPPED":
			if (s.status !== "closing") return fail(s);
			if (resolveStopMarketClockRemoteDeadline(s, e.now) !== "OK")
				return fail(s, "EXPIRED");
			if (e.destroyed !== true || e.inFlight !== false || e.alarm !== false)
				return fail(s, "SHUTDOWN_FAILED");
			if (!proof(s, e.cloud, true)) return fail(s, "MISMATCH");
			return change(s, "ended", "RECORDED", { lastAt: e.now });
		case "STOP":
			return change(s, "halted", "STOP");
		case "HALT":
			return change(s, "halted", "INCOMPLETE");
		case "RECOVER":
			return s.status === "idle" ? s : change(s, "halted", "UNCERTAIN");
		case "FAIL":
			return fail(
				s,
				[
					"INVALID_CONFIG",
					"INVALID_PROOF",
					"EXPIRED",
					"MISMATCH",
					"SHUTDOWN_FAILED",
				].includes(e.code)
					? e.code
					: "INVALID_PROOF",
			);
		case "RESET":
			return s.status === "idle" ? initialStopMarketClockRemote() : s;
		default:
			return fail(s);
	}
}
function validRead(r: Read, profile: Profile) {
	const s = r.state;
	return (
		hash(r.root) &&
		hash(r.hash) &&
		time(r.pages) &&
		r.pages > 0 &&
		r.pages <= 32 &&
		time(r.bytes) &&
		r.bytes > 0 &&
		r.bytes <= 8 * 1024 * 1024 &&
		r.bytes <= r.pages * 512 * 1024 &&
		identity(s, profile) &&
		time(s.at) &&
		time(s.startedAt) &&
		time(s.lastAt) &&
		resolveStopMarketClockRemoteTick(
			String(s.at),
			s.scheduledTime,
			s.startedAt,
		) === "ADMIT" &&
		s.lastAt >= s.startedAt &&
		s.lastAt < s.at + close &&
		isRestoreBootId(s.bootId) &&
		hash(s.digest)
	);
}
// Les lectures indépendantes contrôlent les fragments et les empreintes avant projection.
export function resolveStopMarketClockRemoteAudit(
	p: Proof,
	profile: Profile = "clock-remote",
): "MATCH" | "MISMATCH" | "UNVERIFIED" {
	if (!p) return "UNVERIFIED";
	const { first: a, second: b, replay, sale, chronology, dormant } = p,
		checks = [replay, sale, chronology, dormant];
	if (profile === "clock-remote-checkpoint")
		checks.push(p.checkpoint ?? null, p.alarmCleared ?? null);
	if (checks.includes(false)) return "MISMATCH";
	if (!a?.state || !b?.state) return "UNVERIFIED";
	if (
		!sameJson(a.state, b.state) ||
		a.root !== b.root ||
		a.hash !== b.hash ||
		a.pages !== b.pages ||
		a.bytes !== b.bytes
	)
		return "MISMATCH";
	if (a.state.status !== "ended") return "UNVERIFIED";
	if (
		a.state.code !== "RECORDED" ||
		!validRead(a, profile) ||
		!validRead(b, profile)
	)
		return "MISMATCH";
	return checks.every((v) => v === true) ? "MATCH" : "UNVERIFIED";
}
