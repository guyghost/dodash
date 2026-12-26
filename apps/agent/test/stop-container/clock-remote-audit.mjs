import { isDeepStrictEqual as same } from "node:util";
import { resolveStopMarketClockRemoteAudit } from "@dodash/models";
import { replayClockCloud } from "./clock-cloud-replay.mjs";
import { validateClockRemoteExport } from "./clock-remote-export.mjs";

// A fresh replay may be needed before the independent sale and chronology
// checks. Do not equate replay success with completion of those checks.
export async function replayClockRemote(first, second, dir) {
	if (!first || !second || first === second || first.data === second.data)
		throw Error("UNVERIFIED");
	const a = await validateClockRemoteExport(first);
	const b = await validateClockRemoteExport(second);
	if (!same(a.read, b.read) || !same(a.proof, b.proof)) throw Error("MISMATCH");
	if (a.control.status !== "ended") throw Error("UNVERIFIED");
	const clock = await replayClockCloud(a.proof, dir);
	return { first: a.read, second: b.read, proof: a.proof, clock };
}

/** Returns only model inputs and a sanitized report, never raw evidence. */
export async function auditClockRemote(
	first,
	second,
	dir,
	{ sale = null, chronology = null, dormant = null } = {},
) {
	let result,
		replay = null;
	try {
		result = await replayClockRemote(first, second, dir);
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
	};
	const verdict = resolveStopMarketClockRemoteAudit(proof);
	return {
		verdict,
		clock: result?.clock ?? null,
		first: proof.first,
		second: proof.second,
	};
}
