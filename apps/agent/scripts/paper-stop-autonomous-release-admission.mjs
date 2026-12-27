import { hash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousGates,
	initialPaperStopAutonomousRelease,
	resolvePaperStopAutonomousRelease,
} from "@dodash/models";
import { createAutonomousAdmission } from "./paper-stop-autonomous-admission.mjs";
import { isAutonomousReleaseProof } from "./paper-stop-autonomous-release-proof.mjs";

// A role signs the digest of the entire private attachment, not a path or a
// self-reported digest. Its opaque report stays outside the release event.
function canonical(value) {
	return JSON.stringify(value, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.keys(v)
						.sort()
						.map((k) => [k, v[k]]),
				)
			: v,
	);
}
function attachment(bytes, receipt, binding) {
	if (
		!Buffer.isBuffer(bytes) ||
		!bytes.length ||
		bytes.length > 4 * 1024 * 1024
	)
		return null;
	const raw = Buffer.from(bytes);
	const { digest, ...fields } = receipt;
	const actual = hash("sha256", raw, "hex");
	if (actual !== digest) return null;
	const { evidence } = JSON.parse(raw.toString("utf8"));
	if (
		typeof evidence !== "string" ||
		!evidence ||
		Buffer.from(evidence, "base64").toString("base64") !== evidence
	)
		return null;
	const envelope = {
		...fields,
		...binding,
		origin: "PRIVATE_VERIFIED",
		evidence,
	};
	return raw.equals(Buffer.from(canonical(envelope))) ? actual : null;
}

function immutable(value) {
	if (value && typeof value === "object") {
		for (const entry of Object.values(value)) immutable(entry);
		Object.freeze(value);
	}
	return value;
}

// A successful verification consumes the original verifier's one-use challenge.
// This adapter emits only a model input for INSPECT, never an execution command.
export function createAutonomousReleaseAdmission(trust) {
	const verifier = createAutonomousAdmission(trust);
	const { challenge } = verifier;
	function inspect(input) {
		try {
			const {
				command,
				signatures,
				qualification,
				candidate,
				workerVersion,
				proofs,
				now,
			} = input;
			if (
				!isAutonomousReleaseProof(qualification) ||
				typeof command !== "string" ||
				Buffer.byteLength(command) > 256 * 1024 ||
				now < qualification.secondReadAt
			)
				return null;
			const initial = initialPaperStopAutonomousRelease();
			const checked = resolvePaperStopAutonomousRelease(initial, {
				type: "PREPARE",
				generation: initial.generation,
				now,
				candidate,
			});
			if (
				checked.status !== "checking" ||
				!checked.candidate ||
				typeof workerVersion !== "string" ||
				!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
					workerVersion,
				)
			)
				return null;
			const {
				manifest,
				remote,
				remoteHash,
				pilot,
				stopDay,
				reservations,
				receipts,
			} = JSON.parse(command);
			const { configHash, ...target } = checked.candidate;
			const { mode, run, policy, startAt, image, codeHash } = manifest;
			if (
				!same(target, { mode, run, policy, startAt, image, codeHash }) ||
				manifest.workerVersion !== workerVersion ||
				remoteHash !== qualification.remoteHash ||
				remote !== qualification.verdict
			)
				return null;
			const verdict = verifier.verify(command, signatures, now);
			if (verdict !== "READY") return null;
			if (
				!proofs ||
				typeof proofs !== "object" ||
				Array.isArray(proofs) ||
				Object.keys(proofs).some((k) => !autonomousGates.includes(k))
			)
				return null;
			const justifications = {};
			for (const receipt of receipts) {
				const gate = receipt.gate;
				if (!Object.hasOwn(proofs, gate)) continue;
				const digest = attachment(proofs[gate], receipt, {
					configHash,
					challenge,
					workerVersion,
				});
				if (digest) justifications[gate] = digest;
			}
			// READY describes the ten-role signed dossier only. The release model also
			// requires every digest above, and can report each missing gate separately.
			const evidence = {
				candidate: JSON.stringify(manifest),
				remote,
				remoteHash,
				pilot,
				stopDay,
				reservations,
				receipts: receipts.map((r) => ({ ...r, origin: "PRIVATE_VERIFIED" })),
			};
			return immutable({
				verdict,
				challenge,
				configHash,
				manifest,
				evidence,
				justifications,
			});
		} catch {
			return null;
		}
	}
	return Object.freeze({ challenge, inspect });
}
