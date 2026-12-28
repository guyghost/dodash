import {
	autonomousGates,
	createPaperStopAutonomousReleaseActor,
	STOP_DAY,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import { signedAdmissionFixture } from "../test/stop-autonomous/signed-dossier.mjs";
import { inspectAutonomousRelease } from "./paper-stop-autonomous-release.mjs";
import { createAutonomousReleaseAdmission } from "./paper-stop-autonomous-release-admission.mjs";

// Stand in for a live private replay result. All ten signatures are real, over
// the complete command, with newly generated test-only identities.
vi.mock("./paper-stop-autonomous-release-proof.mjs", () => ({
	isAutonomousReleaseProof: (q) => q === qualification,
}));
const now = STOP_DAY.startAt - 1;
const {
	candidate,
	network,
	shared,
	pins,
	fixture,
	dormant,
	qualification,
	digest,
	text,
	roles,
} = signedAdmissionFixture(now);
function diagnose(proof, expected = candidate) {
	const actor = dormant(expected);
	const send = (event) => actor.send({ ...event, now, generation: 1 });
	try {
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
			const port = inspectAutonomousRelease(
				actor,
				qualification,
				pins,
				network,
			);
			const { input } = fixture(undefined, port);
			expect(
				port.inspect({
					...input,
					workerVersion: "from-packet",
					candidate: null,
					observed: null,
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
	const serialized = JSON.stringify(proof);
	for (const privateValue of [
		"fixture",
		network.profile,
		network.routeHash,
		network.ipv4Hash,
		network.collectorHash,
		network.transportHash,
		JSON.parse(input.proofs.BUDGET).evidence,
		"allocation",
	])
		expect(serialized).not.toContain(privateValue);
});

// Sign the actual private report digest before testing semantic rejection.
function signedBudget(inner, observed = network) {
	return fixture(
		undefined,
		createAutonomousReleaseAdmission(pins, observed),
		inner,
	);
}
function missingBudget({ input, verifier }) {
	const proof = verifier.inspect({
		...input,
		observed: network,
		verified: true,
	});
	expect(proof?.verdict).toBe("READY");
	expect(diagnose(proof)).toMatchObject({
		status: "dormant",
		code: "BLOCKED",
		missing: ["BUDGET"],
	});
	expect(verifier.inspect(input)).toBeNull();
}
it("V1: only independently pinned shared egress yields a one-use dormant shared diagnostic", () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(now);
	try {
		for (const observed of [{ ...shared }, { ...network }, undefined]) {
			const valid = observed?.profile === "CLOUDFLARE_SHARED_V1";
			diagnose((actor) => {
				const port = inspectAutonomousRelease(
					actor,
					qualification,
					pins,
					observed,
				);
				if (observed)
					observed.profile = valid ? network.profile : shared.profile;
				const { input } = fixture(undefined, port, text(shared));
				expect(port.inspect({ ...input, observed: shared })).toEqual({
					status: "dormant",
					code: valid ? "VERIFIED" : "BLOCKED",
					missing: valid ? [] : ["BUDGET"],
				});
				expect(port.inspect(input).code).toBe("BLOCKED");
			});
		}
	} finally {
		clock.mockRestore();
	}
});
it("V1: a signed shared report cannot replace fixed evidence or an independent transport pin", () => {
	const swapped = { ...shared, transportHash: digest("other") };
	missingBudget(signedBudget(text(network), shared));
	missingBudget(signedBudget(text(shared), network));
	missingBudget(signedBudget(text(shared), swapped));
	missingBudget(signedBudget(text(swapped), shared));
	missingBudget(signedBudget(`${text(shared)} `, shared));
	const { input, verifier } = signedBudget(text(shared), shared);
	const proof = verifier.inspect(input);
	expect(diagnose(proof).code).toBe("VERIFIED");
	for (const privateValue of [
		shared.profile,
		shared.transportHash,
		JSON.parse(input.proofs.BUDGET).evidence,
		"allocation",
	])
		expect(JSON.stringify(proof)).not.toContain(privateValue);
});
it("V1: matching shared claims cannot relax the signed target, coverage, cost or policy", () => {
	for (const change of [
		{ profile: "UNKNOWN" },
		{ profile: network.profile },
		{ ipv4Hash: network.ipv4Hash },
		{ collectorHash: network.collectorHash },
		{ hash: digest("other") },
		{ configHash: digest("other") },
		{ costLimit: 13 },
		{ totalCost: 12.01 },
		{ validFrom: now + 1 },
		{ validUntil: shared.leaseUntil - 1 },
		{ guaranteed: true },
		{ exclusive: true },
		{ fallback: true },
		{ on429: "RETRY" },
		{ otherUnitsPerMinute: 0 },
		{ unitsPerMinute: 193 },
		{ capacityPerMinute: 1201 },
	]) {
		const forged = { ...shared, ...change };
		missingBudget(signedBudget(text(forged), forged));
	}
	const { profile, ...unmarked } = shared;
	missingBudget(signedBudget(text(unmarked), unmarked));
});
it("V1: a signed opaque, malformed, oversized or noncanonical report loses only BUDGET", () => {
	const canonical = text(network);
	for (const report of [
		"fixture BUDGET",
		Buffer.from([0xff, 0x80]),
		"null",
		"{}",
		JSON.stringify(network),
		`${canonical} `,
		`{"exclusive":false,${canonical.slice(1)}`,
		canonical.replace('"skewMs":1', '"skewMs":1.0'),
		text({ ...network, verified: true }),
		text({ ...network, ipv4: "192.0.2.1" }),
		canonical.padEnd(4097),
		text({ ...network, padding: "x".repeat(8192) }),
	])
		missingBudget(signedBudget(report));
});
it("V1: a substituted route, IPv4, collector or policy cannot stand in for the operator's pin", () => {
	for (const key of [
		"routeHash",
		"ipv4Hash",
		"collectorHash",
		"transportHash",
	]) {
		const swapped = { ...network, [key]: digest("other") };
		missingBudget(signedBudget(text(swapped)));
		missingBudget(signedBudget(text(network), swapped));
	}
});
it("V1: even matching reports cannot change the authenticated target, timing, quota or cost", () => {
	for (const change of [
		{ run: "PAPER-C-20270131-v2" },
		{ hash: digest("other") },
		{ workerVersion: "75d62468-5485-4db8-8ed6-7f57d854c121" },
		{ configHash: digest("other") },
		{ leaseUntil: network.leaseUntil - 1 },
		{ costLimit: 13 },
		{ validFrom: now + 1 },
		{ validUntil: network.leaseUntil - 1 },
		{ skewMs: 501 },
		{ exclusive: false },
		{ fallback: true },
		{ otherUsers: 1 },
		{ unitsPerMinute: 191 },
		{ capacityPerMinute: 1201 },
		{ otherUnitsPerMinute: 1 },
		{ totalCost: 12.01 },
	]) {
		const forged = { ...network, ...change };
		missingBudget(signedBudget(text(forged), forged));
	}
});
it("V1: observations are pinned once in the private port and cannot be supplied by a packet", () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(now);
	try {
		for (const observed of [
			undefined,
			{ ...network, otherUsers: 1 },
			{ ...network },
		]) {
			const valid = observed?.otherUsers === 0;
			const report = diagnose((actor) => {
				const port = inspectAutonomousRelease(
					actor,
					qualification,
					pins,
					observed,
				);
				if (observed) observed.otherUsers = valid ? 1 : 0;
				const { input } = fixture(undefined, port);
				return port.inspect({ ...input, observed: network, verified: true });
			});
			expect(report).toEqual({
				status: "dormant",
				code: valid ? "VERIFIED" : "BLOCKED",
				missing: valid ? [] : ["BUDGET"],
			});
		}
	} finally {
		clock.mockRestore();
	}
});
it("V1: the observation must be plain, own, enumerable data, without executing getters", () => {
	const get = vi.fn(() => network.routeHash);
	for (const observed of [
		null,
		{ ...network, verified: true },
		{ ...network, [Symbol()]: true },
		Object.defineProperty({ ...network }, "hidden", { value: true }),
		Object.defineProperty({ ...network }, "routeHash", { get }),
		Object.assign(Object.create({ forged: true }), network),
		new Proxy(network, {}),
	])
		missingBudget(
			fixture(undefined, createAutonomousReleaseAdmission(pins, observed)),
		);
	expect(get).not.toHaveBeenCalled();
});
it("V1: replacing BUDGET and rehashing its receipt after signing invalidates the dossier", () => {
	const { verifier, input } = fixture();
	const dossier = JSON.parse(input.command);
	const envelope = JSON.parse(input.proofs.BUDGET);
	envelope.evidence = Buffer.from("fixture BUDGET").toString("base64");
	const forged = Buffer.from(text(envelope));
	dossier.receipts.find((r) => r.gate === "BUDGET").digest = digest(forged);
	expect(
		verifier.inspect({
			...input,
			command: text(dossier),
			proofs: { ...input.proofs, BUDGET: forged },
		}),
	).toBeNull();
	expect(diagnose(verifier.inspect(input)).code).toBe("VERIFIED");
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
