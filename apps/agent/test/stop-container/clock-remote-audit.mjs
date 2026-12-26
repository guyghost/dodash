import { isDeepStrictEqual as same } from "node:util";
import { resolveStopMarketClockRemoteAudit } from "@dodash/models";
import { replayClockCloud } from "./clock-cloud-replay.mjs";
import { validateClockRemoteExport } from "./clock-remote-export.mjs";

const strict = "clock-remote-checkpoint";
// UTC acquisition times are operator observations, not file mtimes, inferred
// acknowledgement times or values selected from the most favorable export.
export function requireCheckpointTarget(target, state) {
	if (!target) throw Error("UNVERIFIED");
	const { at, version, image, lastAt } = state;
	const { stoppedAt, firstAt, secondAt } = target;
	if (target.at !== at || target.version !== version || target.image !== image)
		throw Error("MISMATCH");
	if (
		![stoppedAt, firstAt, secondAt].every(Number.isSafeInteger) ||
		stoppedAt < lastAt ||
		firstAt < Math.max(at + 840000, stoppedAt + 120000) ||
		secondAt <= firstAt
	)
		throw Error("UNVERIFIED");
	if (!same(target, { at, version, image, stoppedAt, firstAt, secondAt }))
		throw Error("MISMATCH");
}

// A fresh replay may be needed before the independent sale and chronology
// checks. Do not equate replay success with completion of those checks.
export async function replayClockRemote(
	first,
	second,
	dir,
	profile = "clock-remote",
	target,
) {
	if (!first || !second || first === second || first.data === second.data)
		throw Error("UNVERIFIED");
	const a = await validateClockRemoteExport(first, profile);
	const b = await validateClockRemoteExport(second, profile);
	if (!same(a.read, b.read) || !same(a.proof, b.proof)) throw Error("MISMATCH");
	if (a.control.status !== "ended") throw Error("UNVERIFIED");
	if (profile === strict) {
		requireCheckpointTarget(target, a.control);
		if (
			!a.checkpoint ||
			!a.alarmCleared ||
			!b.alarmCleared ||
			!same(a.checkpoint, b.checkpoint)
		)
			throw Error("MISMATCH");
	}
	const clock = await replayClockCloud(a.proof, dir);
	return {
		first: a.read,
		second: b.read,
		proof: a.proof,
		clock,
		...(profile === strict
			? { checkpoint: a.checkpoint, alarmCleared: true }
			: {}),
	};
}

/** Returns only model inputs and a sanitized report, never raw evidence. */
export async function auditClockRemote(
	first,
	second,
	dir,
	{ sale = null, chronology = null, dormant = null, target } = {},
	profile = "clock-remote",
) {
	let result,
		replay = null;
	try {
		result = await replayClockRemote(first, second, dir, profile, target);
		replay = true;
	} catch (error) {
		if (error.message !== "UNVERIFIED") replay = false;
	}
	const proof = {
		first: result?.first ?? null,
		second: result?.second ?? null,
		replay,
		sale,
		chronology,
		dormant,
		...(profile === strict
			? {
					checkpoint: result?.checkpoint ? true : null,
					alarmCleared: result?.alarmCleared ?? null,
				}
			: {}),
	};
	const verdict = resolveStopMarketClockRemoteAudit(proof, profile);
	return {
		verdict,
		clock: result?.clock ?? null,
		first: proof.first,
		second: proof.second,
	};
}
