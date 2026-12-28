import {
	initialAutonomousSignedDay,
	initialPaperStopAutonomous,
	resolveAutonomousSignedDay,
	resolvePaperStopAutonomous,
	STOP_DAY,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import {
	consumeSignedDayGrant as consume,
	createSignedDayAdmission,
	isConsumedSignedBinding as trusted,
} from "./signed-admission.mjs";
import { signedDossier } from "./signed-dossier.mjs";

const now = STOP_DAY.startAt - 1000;
function fixture(clock = now, options) {
	return signedDossier(clock, options);
}
it("V1: one immutable shared DAY binding, from this exact INSPECT and BUDGET, never from a diagnostic", () => {
	const { admission, input, actor, observed, manifest } = fixture();
	const { transportHash } = observed;
	observed.transportHash = "f".repeat(64);
	const grant = admission.admit(input);
	expect(grant).not.toBeNull();
	expect(Reflect.ownKeys(grant)).toEqual([]);
	expect(admission.admit(input)).toBeNull();
	expect(trusted(grant)).toBe(false);
	expect(() => consume({ ...grant })).toThrow("INVALID_CONFIG");
	input.proofs.BUDGET.fill(0);
	const binding = consume(grant);
	expect(trusted(binding)).toBe(true);
	expect(trusted(structuredClone(binding))).toBe(false);
	expect(() => consume(grant)).toThrow("INVALID_CONFIG");
	const { event, payload, dossier, release } = binding;
	expect(release).toBe(actor.getSnapshot().context.control);
	expect(
		resolveAutonomousSignedDay(initialAutonomousSignedDay(), {
			type: "INSPECTED",
			now,
			release,
			dossier,
			allocation: payload.allocation,
		}),
	).toMatchObject({
		phase: "pending",
		owner: manifest.owner,
		budgetHash: dossier.justifications.BUDGET,
	});
	expect(release).toMatchObject({
		status: "dormant",
		code: "VERIFIED",
		consumed: [admission.challenge],
		missing: [],
	});
	expect(payload).toEqual({
		challenge: admission.challenge,
		configHash: dossier.configHash,
		allocation: {
			profile: "CLOUDFLARE_SHARED_V1",
			exclusive: false,
			fallback: false,
			guaranteed: false,
			otherUnitsPerMinute: "UNKNOWN",
			on429: "HALT",
			unitsPerMinute: 192,
			capacityPerMinute: 1200,
			transportHash,
			verified: true,
			costsKnown: true,
			validFrom: now,
			validUntil: manifest.leaseUntil,
			leaseUntil: manifest.leaseUntil,
		},
	});
	expect(event).toEqual({
		type: "ARM",
		manifest,
		evidence: dossier.evidence,
		authenticated: true,
		now,
	});
	expect(
		resolvePaperStopAutonomous(initialPaperStopAutonomous(), event),
	).toMatchObject({
		status: "waiting",
		code: "ARMED",
		simulated: false,
		run: manifest.run,
		owner: manifest.owner,
	});
	for (const value of [
		binding,
		event,
		payload,
		payload.allocation,
		dossier,
		dossier.evidence.receipts[0].claims,
		release,
		release.candidate,
	])
		expect(Object.isFrozen(value)).toBe(true);
	for (const value of [binding, release, dossier, event, { code: "VERIFIED" }])
		expect(() => consume(value)).toThrow("INVALID_CONFIG");
});
it("V1: no fake actor, qualification copy, proxy, stale or substituted release snapshot", () => {
	const f = fixture();
	const options = { ...f, now: () => now };
	for (const change of [
		{ actor: { getSnapshot: f.actor.getSnapshot.bind(f.actor) } },
		{ actor: new Proxy(f.actor, {}) },
		{ qualification: { ...f.qualification } },
	])
		expect(() => createSignedDayAdmission({ ...options, ...change })).toThrow(
			"INVALID_CONFIG",
		);
	f.actor.send({ type: "INSPECT", proof: null, generation: 1, now });
	expect(f.admission.admit(f.input)).toBeNull();
});
it("V1: tampering, foreign challenges, missing proofs or injected authorization cannot be retried", () => {
	for (const change of [
		(i) => delete i.signatures.COMMAND,
		(i) => i.signatures.APPROVAL.fill(0),
		(i) => delete i.proofs.BUDGET,
		(i) => i.proofs.STOP.fill(0),
		(i) => (i.command += " "),
		(i) => Object.assign(i, { authenticated: true }),
		(i) => Object.assign(i, { now }),
		(i) => Object.assign(i, { allocation: {} }),
		(i) => Object.assign(i, fixture().input),
	]) {
		const f = fixture();
		const packet = {
			...f.input,
			signatures: { ...f.input.signatures },
			proofs: { ...f.input.proofs },
		};
		change(packet);
		expect(f.admission.admit(packet)).toBeNull();
		expect(f.admission.admit(f.input)).toBeNull();
	}
});
it("V1: no accessors, shared signature memory or hidden packet fields", () => {
	const get = vi.fn();
	for (const change of [
		(i) => Object.defineProperty(i, "command", { get }),
		(i) => Object.defineProperty(i.proofs, "WATCH", { get }),
		(i) => Object.defineProperty(i, "proof", { value: true }),
		(i) => (i.signatures.WATCH = Buffer.from(new SharedArrayBuffer(64))),
	]) {
		const { admission, input } = fixture();
		change(input);
		expect(admission.admit(input)).toBeNull();
	}
	expect(get).not.toHaveBeenCalled();
});
it("V1: fixed-profile VERIFIED cannot grant shared admission; calendar, target and observation must match", () => {
	for (const options of [
		{ profile: "fixed" },
		{ observation: {} },
		{ change: (d) => (d.stopDay = "RESERVED") },
		{ change: (d) => (d.manifest.owner = "other") },
		{
			change: (d) =>
				(d.reservations = [
					{
						archiveStart: STOP_DAY.archiveStart,
						lastDueAt: STOP_DAY.lastDueAt,
					},
				]),
		},
	]) {
		const f = fixture(now, options);
		expect(f.admission.admit(f.input)).toBeNull();
		if (options.profile)
			expect(f.actor.getSnapshot().context.control.code).toBe("VERIFIED");
	}
});
it("V1: a grant cannot outlive its initial watch or a clock regression after issuance", () => {
	for (const boundary of ["rollback", "expiry"]) {
		const at = STOP_DAY.startAt - 600000;
		let calls = 0;
		const clock = () =>
			[at, at, at + 2, boundary === "rollback" ? at + 1 : at + 300000][calls++];
		const { admission, input } = fixture(clock);
		const grant = admission.admit(input);
		expect(grant).not.toBeNull();
		expect(() => consume(grant)).toThrow("INVALID_CONFIG");
	}
});
it.each(["stop", "inspection", "expired", "backwards"])(
	"V1: %s between inspection and consumption irreversibly invalidates a grant",
	(reason) => {
		let at = now;
		const f = fixture(() => at);
		const grant = f.admission.admit(f.input);
		expect(grant).not.toBeNull();
		if (reason === "expired") at = STOP_DAY.startAt;
		if (reason === "backwards") at--;
		if (reason === "stop") f.actor.send({ type: "STOP", generation: 1, now });
		if (reason === "inspection")
			f.actor.send({ type: "INSPECT", proof: null, generation: 1, now });
		expect(() => consume(grant)).toThrow("INVALID_CONFIG");
		at = now;
		expect(() => consume(grant)).toThrow("INVALID_CONFIG");
	},
);
