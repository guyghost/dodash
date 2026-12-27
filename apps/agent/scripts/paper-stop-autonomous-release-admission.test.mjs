import { generateKeyPairSync, hash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import {
	autonomousGates,
	autonomousPolicy,
	autonomousReleaseRemoteHash,
	createPaperStopAutonomousReleaseActor,
	STOP_DAY,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import { inspectAutonomousRelease } from "./paper-stop-autonomous-release.mjs";
import { createAutonomousReleaseAdmission } from "./paper-stop-autonomous-release-admission.mjs";

// Stand in for a live private replay result. All ten signatures are real, over
// the complete command, with newly generated test-only identities.
vi.mock("./paper-stop-autonomous-release-proof.mjs", () => ({
	isAutonomousReleaseProof: (q) => q === qualification,
}));
const summary = JSON.parse(
	readFileSync(
		new URL(
			"../../../docs/operations/evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json",
			import.meta.url,
		),
		"utf8",
	),
);
const qualification = {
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
};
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
const now = STOP_DAY.startAt - 1;
const candidate = {
	mode: "DAY",
	run: "PAPER-C-20270131-v1",
	policy: autonomousPolicy,
	startAt: STOP_DAY.startAt,
	codeHash: digest("code"),
	configHash: digest("config"),
	image: `sha256:${digest("image")}`,
};
function fixture(
	change = () => {},
	verifier = createAutonomousReleaseAdmission(pins),
) {
	const { challenge } = verifier;
	const { configHash, ...target } = candidate;
	const manifest = {
		...target,
		workerVersion,
		owner: "owner",
		enabled: true,
		watchUntil: now + 300000,
		leaseUntil: STOP_DAY.startAt + 86400000 + 300000,
		costLimit: 12,
	};
	manifest.hash = digest(text(manifest));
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
				evidence: Buffer.from(`fixture ${gate}`).toString("base64"),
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
function diagnose(proof, expected = candidate) {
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
	try {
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
		expect(actor.getSnapshot().value).toBe("dormant");
		if (typeof proof === "function") return proof(actor);
		send({ type: "INSPECT", proof });
		return actor.getSnapshot().context.control;
	} finally {
		actor.stop();
	}
}
it("V1: the private diagnostic reads the version from the dormant actor, not the packet, and emits no command", () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(now);
	try {
		const report = diagnose((actor) => {
			const port = inspectAutonomousRelease(actor, qualification, pins);
			const { input } = fixture(undefined, port);
			expect(
				port.inspect({
					...input,
					workerVersion: "from-packet",
					candidate: null,
				}),
			).toEqual({ status: "dormant", code: "VERIFIED", missing: [] });
			return port.inspect(input);
		});
		expect(report.code).toBe("BLOCKED");
		const actor = createPaperStopAutonomousReleaseActor().start();
		try {
			expect(() =>
				inspectAutonomousRelease(actor, qualification, pins),
			).toThrow("INVALID_CONFIG");
		} finally {
			actor.stop();
		}
	} finally {
		clock.mockRestore();
	}
});
it("V1: one challenge, canonical signatures and external attachments give only a dormant diagnostic", () => {
	const { verifier, input } = fixture();
	const proof = verifier.inspect(input);
	expect(diagnose(proof)).toMatchObject({
		status: "dormant",
		code: "VERIFIED",
		missing: [],
	});
	expect(verifier.inspect(input)).toBeNull();
	expect(Object.isFrozen(proof.justifications)).toBe(true);
	expect(Object.isFrozen(proof.evidence.receipts[0])).toBe(true);
	expect(Object.keys(verifier).sort()).toEqual(["challenge", "inspect"]);
	expect(JSON.stringify(proof)).not.toContain("fixture");
});
it.each(autonomousGates)(
	"V1: missing or mismatched %s proof stays blocked even with all ten signatures",
	(gate) => {
		for (const missing of [true, false]) {
			const { verifier, input } = fixture();
			if (missing) delete input.proofs[gate];
			else input.proofs[gate][0] ^= 1;
			const report = diagnose(verifier.inspect(input));
			expect(report.code).toBe("BLOCKED");
			expect(report.missing.filter((g) => autonomousGates.includes(g))).toEqual(
				[gate],
			);
		}
	},
);
it.each(roles)("V1: rejects missing %s signature", (role) => {
	const { verifier, input } = fixture();
	delete input.signatures[role];
	expect(verifier.inspect(input)).toBeNull();
});
it("V1: rejects unsigned projection, stale challenge, non-canonical bytes, swapped target and unqualified summary", () => {
	const { input, verifier } = fixture();
	for (const mutation of [
		{ command: `${input.command} ` },
		{ qualification: { ...qualification } },
		{ workerVersion: "other" },
		{ candidate: { ...candidate, codeHash: digest("swapped") } },
		{ signatures: {} },
		{ now: STOP_DAY.startAt },
	])
		expect(verifier.inspect({ ...input, ...mutation })).toBeNull();
	expect(fixture().verifier.inspect(input)).toBeNull();
	expect(verifier.inspect()).toBeNull();
});
it("V1: rejects correctly signed calendar conflicts, foreign remote digest, expired receipts and wrong proof provenance", () => {
	for (const change of [
		(d) => {
			d.stopDay = "RESERVED";
		},
		(d) => {
			d.reservations = [
				{ archiveStart: STOP_DAY.archiveStart, lastDueAt: STOP_DAY.lastDueAt },
			];
		},
		(d) => {
			d.remoteHash = digest("other");
		},
		(d) => {
			d.receipts[0].expiresAt--;
		},
		(d, p) => {
			const a = JSON.parse(p.ARTIFACT);
			a.origin = "SIMULATE";
			p.ARTIFACT = Buffer.from(text(a));
			d.receipts[0].digest = digest(p.ARTIFACT);
		},
	]) {
		const { input, verifier } = fixture(change);
		expect(diagnose(verifier.inspect(input)).code).toBe("BLOCKED");
	}
});
it("V1: a digest signed for another configuration cannot qualify the same image", () => {
	const { input, verifier } = fixture();
	input.candidate = { ...candidate, configHash: digest("other") };
	const proof = verifier.inspect(input);
	expect(proof.justifications).toEqual({});
	expect(diagnose(proof).missing).toEqual([
		"DOSSIER",
		"CALENDAR",
		...autonomousGates,
	]);
	expect(diagnose(proof, input.candidate).missing).toEqual(autonomousGates);
});
