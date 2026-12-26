import { createHash, KeyObject, randomBytes, verify } from "node:crypto";
import {
	autonomousGates,
	preparePaperStopAutonomous as prepare,
} from "@dodash/models";

const roles = ["COMMAND", "REMOTE", "CALENDAR", "PILOT", ...autonomousGates];
const commandKeys =
	"challenge manifest remote remoteHash stopDay pilot reservations receipts".split(
		" ",
	);
const manifestKeys =
	"enabled run owner mode hash workerVersion image codeHash policy startAt watchUntil leaseUntil costLimit".split(
		" ",
	);
const receiptKeys =
	"gate run hash issuer digest verifiedAt expiresAt claims".split(" ");
const exact = (obj, keys) =>
	obj &&
	typeof obj === "object" &&
	!Array.isArray(obj) &&
	Object.keys(obj).length === keys.length &&
	keys.every((k) => Object.hasOwn(obj, k));
// Compact UTF-8 JSON, sorted object keys recursively, arrays in supplied order.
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
function pin(trust) {
	const keys = new Set(),
		issuers = new Set();
	return roles.map((role) => {
		// Native cloning strips forged prototypes and custom export methods.
		const { key, issuer } = structuredClone(trust[role]);
		if (
			!(key instanceof KeyObject) ||
			key.type !== "public" ||
			key.asymmetricKeyType !== "ed25519" ||
			typeof issuer !== "string" ||
			!issuer
		)
			throw Error("INVALID_CONFIG");
		const id = key.export({ type: "spki", format: "der" }).toString("hex");
		if (keys.has(id) || issuers.has(issuer)) throw Error("INVALID_CONFIG");
		keys.add(id);
		issuers.add(issuer);
		return { role, issuer, key };
	});
}

// Each role signs the whole dossier, not an interchangeable subset. A new
// verifier issues a fresh challenge; a successful challenge is single-use.
// This read-only adapter returns a verdict, never an ARM event or capability.
export function createAutonomousAdmission(trust) {
	const challenge = randomBytes(32).toString("hex");
	let pins;
	try {
		pins = pin(trust);
	} catch {
		pins = null;
	}
	function inspect(command, signatures, now) {
		if (command == null) return prepare(null, null, now);
		try {
			if (!pins || typeof command !== "string" || !exact(signatures, roles))
				return "BLOCKED";
			const dossier = JSON.parse(command);
			if (
				!exact(dossier, commandKeys) ||
				dossier.challenge !== challenge ||
				canonical(dossier) !== command
			)
				return "BLOCKED";
			const {
				manifest,
				remote,
				remoteHash,
				pilot,
				stopDay,
				reservations,
				receipts,
			} = dossier;
			if (
				!exact(manifest, manifestKeys) ||
				typeof manifest.enabled !== "boolean" ||
				!["MATCH", "UNVERIFIED"].includes(pilot) ||
				!["RESERVED", "RELEASED"].includes(stopDay) ||
				!Array.isArray(reservations) ||
				!reservations.every((r) => exact(r, ["archiveStart", "lastDueAt"]))
			)
				return "BLOCKED";
			const { hash, ...candidate } = manifest;
			if (
				createHash("sha256").update(canonical(candidate)).digest("hex") !== hash
			)
				return "BLOCKED";
			for (const { role, key, issuer } of pins) {
				const signature = signatures[role];
				const bytes = Buffer.from(
					JSON.stringify(["P2.1z-v1", role, issuer, command]),
				);
				if (
					!Buffer.isBuffer(signature) ||
					signature.length !== 64 ||
					!verify(null, bytes, key, signature)
				)
					return "BLOCKED";
			}
			if (!pins || !Array.isArray(receipts)) return "BLOCKED";
			const verified = receipts.map((r) => {
				if (
					!exact(r, receiptKeys) ||
					pins.find((p) => p.role === r.gate)?.issuer !== r.issuer
				)
					throw Error("INVALID_SOURCE");
				return { ...r, origin: "PRIVATE_VERIFIED" };
			});
			const verdict = prepare(
				manifest,
				{
					candidate: JSON.stringify(manifest),
					remote,
					remoteHash,
					pilot,
					stopDay,
					reservations,
					receipts: verified,
				},
				now,
			);
			if (verdict === "READY") pins = null;
			return verdict;
		} catch {
			return "BLOCKED";
		}
	}
	return Object.freeze({ challenge, verify: inspect });
}
