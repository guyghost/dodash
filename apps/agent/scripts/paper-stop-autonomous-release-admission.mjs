import { hash } from "node:crypto";
import { isDeepStrictEqual as same, types } from "node:util";
import {
	autonomousGates,
	initialPaperStopAutonomousRelease,
	inspectAutonomousNetwork,
	inspectAutonomousSharedNetwork,
	resolvePaperStopAutonomousRelease,
} from "@dodash/models";
import { createAutonomousAdmission } from "./paper-stop-autonomous-admission.mjs";
import { isAutonomousReleaseProof } from "./paper-stop-autonomous-release-proof.mjs";

const budgetBytes = 4096;

// A role signs the digest of the entire private attachment, not a path or a
// self-reported digest. Its contents stay outside the release event.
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
		(receipt.gate === "BUDGET" &&
			evidence.length > 4 * Math.ceil(budgetBytes / 3))
	)
		return null;
	const report = Buffer.from(evidence, "base64");
	if (report.toString("base64") !== evidence) return null;
	const envelope = {
		...fields,
		...binding,
		origin: "PRIVATE_VERIFIED",
		evidence,
	};
	return raw.equals(Buffer.from(canonical(envelope))) ? report : null;
}

// The observation schema is flat. Never evaluate accessors or normalize away
// hidden keys, inherited fields or exotic prototypes when pinning operator data.
function pinObservation(value) {
	try {
		if (
			!value ||
			typeof value !== "object" ||
			types.isProxy(value) ||
			Array.isArray(value)
		)
			return null;
		const proto = Object.getPrototypeOf(value);
		if (proto !== null && proto !== Object.prototype) return null;
		const pin = Object.create(null);
		for (const key of Reflect.ownKeys(value)) {
			const d = Object.getOwnPropertyDescriptor(value, key);
			if (
				typeof key !== "string" ||
				!d?.enumerable ||
				!Object.hasOwn(d, "value") ||
				!["string", "number", "boolean"].includes(typeof d.value)
			)
				return null;
			pin[key] = d.value;
		}
		return Object.freeze(pin);
	} catch {
		return null;
	}
}

function verifiedBudget(report, manifest, configHash, observed, now) {
	if (!observed || report.length > budgetBytes) return null;
	try {
		const proof = JSON.parse(report.toString("utf8"));
		if (!report.equals(Buffer.from(canonical(proof)))) return null;
		const { run, hash, workerVersion, leaseUntil, costLimit } = manifest;
		const target = {
			run,
			hash,
			workerVersion,
			configHash,
			leaseUntil,
			costLimit,
		};
		// Only the independent pin selects the policy. Never retry a rejected
		// fixed dossier under shared-egress rules (or vice versa).
		if (proof?.profile !== observed.profile) return null;
		let result;
		switch (observed.profile) {
			case "FIXED_COLLECTOR_V1":
				result = inspectAutonomousNetwork(proof, target, observed, now);
				break;
			case "CLOUDFLARE_SHARED_V1":
				result = inspectAutonomousSharedNetwork(proof, target, observed, now);
				break;
			default:
				return null;
		}
		return result.code === "VERIFIED" ? result.allocation : null;
	} catch {
		// An opaque or malformed report leaves only BUDGET unjustified.
		return null;
	}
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
export function createAutonomousReleaseAdmission(trust, observed) {
	const { challenge, inspect } = createAutonomousReleaseInspection(
		trust,
		observed,
	);
	return Object.freeze({
		challenge,
		inspect(input) {
			return inspect(input)?.dossier ?? null;
		},
	});
}

// Private inspection retains only the allocation from this exact BUDGET check.
// Neither the diagnostic dossier nor the release actor carries that allocation.
export function createAutonomousReleaseInspection(trust, observed) {
	const network = pinObservation(observed);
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
			let allocation = null;
			for (const receipt of receipts) {
				const gate = receipt.gate;
				if (!Object.hasOwn(proofs, gate)) continue;
				const report = attachment(proofs[gate], receipt, {
					configHash,
					challenge,
					workerVersion,
				});
				if (!report) continue;
				if (gate === "BUDGET") {
					allocation = verifiedBudget(
						report,
						manifest,
						configHash,
						network,
						now,
					);
					if (!allocation) continue;
				}
				justifications[gate] = receipt.digest;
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
				allocation,
				dossier: {
					verdict,
					challenge,
					configHash,
					manifest,
					evidence,
					justifications,
				},
			});
		} catch {
			return null;
		}
	}
	return Object.freeze({ challenge, inspect });
}
