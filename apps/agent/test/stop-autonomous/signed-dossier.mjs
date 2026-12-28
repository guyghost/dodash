import { generateKeyPairSync, hash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import {
	autonomousGates,
	autonomousPolicy,
	autonomousReleaseRemoteHash,
	autonomousSharedProfile,
	createPaperStopAutonomousReleaseActor,
	STOP_DAY,
} from "@dodash/models";
import { onTestFinished, vi } from "vitest";
import { createAutonomousReleaseAdmission } from "../../scripts/paper-stop-autonomous-release-admission.mjs";
import * as proof from "../../scripts/paper-stop-autonomous-release-proof.mjs";
import { createSignedDayAdmission } from "./signed-admission.mjs";

// Importing vitest alone is also possible in a standalone Node process.
// This signer is never available to a CLI or a deployment entrypoint.
if (!process.env.VITEST) throw Error("INVALID_CONFIG");
const summary = JSON.parse(
	readFileSync(
		new URL(
			"../../../../docs/operations/evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json",
			import.meta.url,
		),
		"utf8",
	),
);
const qualification = Object.freeze({
	origin: "PRIVATE_REPLAY",
	verdict: summary.verdict,
	profile: summary.profile,
	cronAt: summary.cronAt,
	remoteHash: autonomousReleaseRemoteHash,
	exportHash: summary.exportHash,
	sqliteSha256: summary.sqliteSha256,
	root: summary.storage.root,
	sealHash: summary.sealHash,
	finalBookHash: summary.finalBookHash,
	firstReadAt: summary.monitor.firstReadAt,
	secondReadAt: summary.monitor.secondReadAt,
});
const roles = ["COMMAND", "REMOTE", "CALENDAR", "PILOT", ...autonomousGates];
const keys = Object.fromEntries(
	roles.map((role) => [role, generateKeyPairSync("ed25519")]),
);
const pins = Object.fromEntries(
	roles.map((role) => [
		role,
		{ key: keys[role].publicKey, issuer: `test-${role}` },
	]),
);
const workerVersion = "75d62468-5485-4db8-8ed6-7f57d854c120";
const digest = (b) => hash("sha256", b, "hex");
const text = (x) =>
	JSON.stringify(x, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.keys(v)
						.sort()
						.map((k) => [k, v[k]]),
				)
			: v,
	);
export function signedAdmissionFixture(now) {
	const candidate = {
		mode: "DAY",
		run: "PAPER-C-20270131-v1",
		policy: autonomousPolicy,
		startAt: STOP_DAY.startAt,
		codeHash: digest("code"),
		configHash: digest("config"),
		image: `sha256:${digest("image")}`,
	};
	const { configHash, ...target } = candidate;
	const deployment = {
		...target,
		workerVersion,
		owner: "owner",
		enabled: true,
		watchUntil: now + 300000,
		leaseUntil: STOP_DAY.endAt + 300000,
		costLimit: 12,
	};
	const budgetTarget = {
		run: candidate.run,
		hash: digest(text(deployment)),
		workerVersion,
		configHash,
		leaseUntil: deployment.leaseUntil,
		costLimit: deployment.costLimit,
	};
	const shared = Object.freeze({
		...budgetTarget,
		...autonomousSharedProfile,
		transportHash: digest("direct"),
		validFrom: now,
		validUntil: deployment.leaseUntil,
		totalCost: 12,
	});
	const network = Object.freeze({
		...budgetTarget,
		profile: "FIXED_COLLECTOR_V1",
		routeHash: digest("route"),
		collectorHash: digest("collector"),
		ipv4Hash: digest("exclusive IPv4"),
		transportHash: digest("policy"),
		exclusive: true,
		fallback: false,
		otherUsers: 0,
		unitsPerMinute: 192,
		otherUnitsPerMinute: 0,
		capacityPerMinute: 1200,
		validFrom: now,
		validUntil: deployment.leaseUntil,
		totalCost: 12,
		skewMs: 1,
	});
	function fixture(
		change = () => {},
		verifier = createAutonomousReleaseAdmission(pins, network),
		budget = text(network),
	) {
		const { challenge } = verifier;
		const manifest = { ...deployment, hash: digest(text(deployment)) };
		const claims = {
			ARTIFACT: {
				workerVersion,
				image: manifest.image,
				codeHash: manifest.codeHash,
				schema: 1,
			},
			NUMERIC_PARITY: {
				target: true,
				exact: true,
				oracleSha256: STOP_DAY.oracleSha256,
			},
			WATCH: { independent: true, alertTested: true },
			STOP: { independent: true, durable: true },
			BUDGET: { weighted: true, shared: true, costLimit: 12, parallel: true },
			APPROVAL: { human: true, mode: "DAY", exclusive: true },
		};
		const proofs = {};
		const receipts = autonomousGates.map((gate) => {
			const r = {
				gate,
				run: manifest.run,
				hash: manifest.hash,
				issuer: pins[gate].issuer,
				verifiedAt: now,
				expiresAt: manifest.leaseUntil,
				claims: claims[gate],
			};
			proofs[gate] = Buffer.from(
				text({
					...r,
					configHash,
					challenge,
					workerVersion,
					origin: "PRIVATE_VERIFIED",
					evidence: Buffer.from(
						gate === "BUDGET" ? budget : `fixture ${gate}`,
					).toString("base64"),
				}),
			);
			return { ...r, digest: digest(proofs[gate]) };
		});
		const dossier = {
			challenge,
			manifest,
			receipts,
			remote: "MATCH",
			remoteHash: qualification.remoteHash,
			stopDay: "RELEASED",
			reservations: [],
			pilot: "MATCH",
		};
		change(dossier, proofs);
		const command = text(dossier);
		const signatures = Object.fromEntries(
			roles.map((role) => [
				role,
				sign(
					null,
					Buffer.from(
						JSON.stringify(["P2.1z-v1", role, pins[role].issuer, command]),
					),
					keys[role].privateKey,
				),
			]),
		);
		const input = {
			qualification,
			command,
			signatures,
			proofs,
			candidate,
			workerVersion,
			now,
		};
		return { verifier, input };
	}
	function dormant(expected = candidate) {
		const { image, codeHash, configHash } = expected;
		const stage = {
			image,
			codeHash,
			configHash,
			rollbackHash: digest("rollback"),
			buildHash: digest("build"),
			testsHash: digest("tests"),
		};
		const actor = createPaperStopAutonomousReleaseActor().start();
		const send = (event) => actor.send({ ...event, now, generation: 1 });

		send({ type: "PREPARE", candidate: expected });
		send({ type: "QUALIFICATION", proof: qualification });
		send({ type: "STAGED", proof: stage });
		send({
			type: "DEPLOYED",
			proof: {
				...stage,
				workerVersion,
				origin: "PRIVATE_VERIFIED",
				approved: true,
				bindings: true,
				triggers: 0,
				routes: 0,
				instances: 0,
			},
		});
		return actor;
	}
	return {
		candidate,
		network,
		shared,
		pins,
		workerVersion,
		fixture,
		dormant,
		qualification,
		digest,
		text,
		roles,
	};
}

// Vitest only. The real, private qualification verifier never learns this identity.
// A spy installed here also works when a consumer imports the adapter first.
export function signedDossier(
	clock,
	{ change, profile = "shared", observation } = {},
) {
	const now = typeof clock === "function" ? clock : () => clock;
	const { pins, shared, network, fixture, dormant } = signedAdmissionFixture(
		now(),
	);
	const actor = dormant();
	const budget = profile === "fixed" ? network : shared;
	const observed = observation ?? { ...budget };
	onTestFinished(() => actor.stop());
	const identity = vi
		.spyOn(proof, "isAutonomousReleaseProof")
		.mockImplementation((value) => value === qualification);
	onTestFinished(() => identity.mockRestore());
	const admission = createSignedDayAdmission({
		actor,
		qualification,
		trust: pins,
		observed,
		now,
	});
	const {
		input: { command, signatures, proofs },
	} = fixture(change, admission, text(budget));
	const { manifest } = JSON.parse(command);
	return {
		admission,
		input: { command, signatures, proofs },
		actor,
		qualification,
		trust: pins,
		observed,
		manifest,
		owner: manifest.owner,
	};
}
