// Offline synthetic handoff only. Validate detached contributions, never issue
// credentials or call an authority. The model alone counts accepted roles.
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousGates,
	autonomousPolicy,
	autonomousReleaseRemoteHash,
	inspectAutonomousSharedNetwork,
	planAutonomousEarly,
	preparePaperStopAutonomous,
} from "@dodash/models";
import {
	canonical,
	check,
	encoder,
	exact,
	parse,
	raw,
	roles,
	sha,
	validHash,
} from "./early-admission-codec.mjs";
import {
	authorityDomain,
	validateEarlyTrust,
} from "./early-authority-proof.mjs";

const fields = (value, names) => exact(value, names.split(" "));
const version = (v) =>
	typeof v === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		v,
	);

async function signature(role, part, command, pins, observation) {
	const { key, issuer } = pins.keys[role];
	const observer = role === "OBSERVER";
	if (observer) {
		fields(part, "issuer body signature");
		check(part.issuer === issuer && same(part.body, observation.body));
	}
	const data = observer
		? canonical([authorityDomain, role, issuer, part.body])
		: JSON.stringify(["P2.1z10-v1", role, issuer, command]);
	const bytes = raw(observer ? part.signature : part, 64);
	const publicKey = await crypto.subtle.importKey(
		"raw",
		raw(key, 32),
		"Ed25519",
		false,
		["verify"],
	);
	check(
		await crypto.subtle.verify(
			"Ed25519",
			publicKey,
			bytes,
			encoder.encode(data),
		),
	);
}

// COMMAND binds all six proof envelopes, not just the claims. The independent
// observation pins their inner evidence; never infer it from the packet.
async function receipts(d, proofs, pins, body, issued, now) {
	const {
		manifest: m,
		challenge,
		qualificationHash,
		configHash,
		reservations,
	} = d;
	const { run, hash, workerVersion, leaseUntil, costLimit, qualifiedAt } = m;
	exact(body.proofHashes, autonomousGates);
	check(
		Array.isArray(d.receipts) && d.receipts.length === autonomousGates.length,
	);
	const verified = [];
	for (const r of d.receipts) {
		fields(r, "gate issuer run hash verifiedAt expiresAt digest claims");
		const { gate, issuer } = r;
		check(
			autonomousGates.includes(gate) &&
				issuer === pins.keys[gate].issuer &&
				r.verifiedAt >= issued,
		);
		const text = proofs[gate],
			report = parse(text, 16384);
		const { evidence } = report;
		check(
			same(report, {
				gate,
				issuer,
				challenge,
				qualificationHash,
				configHash,
				run,
				hash,
				evidence,
			}) &&
				(await sha(text)) === r.digest &&
				(await sha(canonical(evidence))) === body.proofHashes[gate],
		);
		if (gate === "BUDGET") {
			const target = {
				run,
				hash,
				workerVersion,
				configHash,
				leaseUntil,
				costLimit,
				qualifiedAt,
			};
			check(
				inspectAutonomousSharedNetwork(evidence, target, body.observed, now)
					.code === "VERIFIED",
			);
		} else {
			const approval =
				gate === "APPROVAL"
					? {
							embargo: true,
							exception: "P1.1b",
							reservations,
							operational: true,
						}
					: {};
			check(
				validHash(evidence.attestationHash) &&
					same(evidence, {
						gate,
						run,
						hash,
						qualificationHash,
						configHash,
						claims: r.claims,
						attestationHash: evidence.attestationHash,
						...approval,
					}),
			);
		}
		verified.push({ ...r, origin: "PRIVATE_VERIFIED" });
	}
	// Checks receipt uniqueness, dates, ARTIFACT, NUMERIC_PARITY, WATCH,
	// STOP, BUDGET and APPROVAL claims, including the frozen policy and oracle.
	const { remote, remoteHash, pilot, stopDay } = d;
	check(
		preparePaperStopAutonomous(
			m,
			{
				candidate: JSON.stringify(m),
				remote,
				remoteHash,
				pilot,
				stopDay,
				reservations,
				receipts: verified,
			},
			now,
		) === "READY",
	);
}

export async function verifyHandoffRole(input) {
	try {
		const {
			role,
			part,
			command,
			proofs,
			pins: inventory,
			challenge,
			issued,
			now,
			reference,
		} = structuredClone(input);
		check(roles.includes(role) || role === "OBSERVER");
		const pins = validateEarlyTrust(inventory);
		const { target, qualificationHash, observation } = reference;
		const d = parse(command, 65536);
		fields(
			d,
			"manifest challenge remote remoteHash stopDay pilot reservations receipts qualificationHash configHash",
		);
		exact(proofs, autonomousGates);
		check(
			command === reference.command &&
				same(proofs, reference.proofs) &&
				validHash(challenge) &&
				d.challenge === challenge &&
				validHash(qualificationHash) &&
				d.qualificationHash === qualificationHash,
		);
		const m = d.manifest;
		fields(
			m,
			"enabled run owner mode hash workerVersion image codeHash policy startAt watchUntil leaseUntil costLimit qualifiedAt",
		);
		const { hash, ...candidate } = m;
		const { workerVersion, image, codeHash, owner } = m;
		const { controlVersion } = target;
		check(
			m.mode === "EARLY" &&
				owner === pins.owner &&
				version(workerVersion) &&
				version(controlVersion) &&
				workerVersion !== controlVersion &&
				validHash(d.configHash) &&
				codeHash !== d.configHash &&
				(await sha(canonical(candidate))) === hash,
		);
		check(
			same(target, {
				owner,
				workerVersion,
				controlVersion,
				image,
				codeHash,
				configHash: d.configHash,
				size: "standard-4",
				trustHash: await sha(canonical(pins)),
			}),
		);
		// REMOTE, CALENDAR and PILOT are checked even if the reference is malformed.
		const plan = planAutonomousEarly(m.qualifiedAt, d.reservations);
		check(
			plan !== "BLOCKED" &&
				Number.isSafeInteger(issued) &&
				Number.isSafeInteger(now) &&
				issued >= plan.startAt - 1800000 &&
				issued <= now &&
				now < plan.startAt &&
				d.remoteHash === autonomousReleaseRemoteHash,
		);
		const { body } = observation;
		fields(
			body,
			"target qualificationHash challenge observedAt available exclusive unchanged privateChannel embargo reservations proofHashes observed",
		);
		check(
			observation.issuer === pins.keys.OBSERVER.issuer &&
				same(body.target, target) &&
				body.challenge === challenge &&
				body.qualificationHash === qualificationHash &&
				same(body.reservations, d.reservations),
		);
		check(
			body.available === true &&
				body.exclusive === true &&
				body.unchanged === true &&
				body.privateChannel === true &&
				body.embargo === true,
		);
		check(
			Number.isSafeInteger(body.observedAt) &&
				issued <= body.observedAt &&
				body.observedAt <= now &&
				m.watchUntil <= body.observedAt + autonomousPolicy.watchMs,
		);
		await signature(role, part, command, pins, observation);
		await receipts(d, proofs, pins, body, issued, now);
		return true;
	} catch {
		return false;
	}
}
