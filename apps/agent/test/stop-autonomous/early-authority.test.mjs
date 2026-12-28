import { expect, it, onTestFinished } from "vitest";
import { consumeEarlyGenesis, isEarlyBinding } from "./early-admission.mjs";
import { canonicalEarly } from "./early-admission-fixture.mjs";
import {
	createEarlyAuthority,
	validateEarlyTrust,
} from "./early-authority.mjs";
import {
	earlyAuthorityFixture,
	earlyAuthoritySigners,
} from "./early-authority-fixture.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const encode = (value) => new TextEncoder().encode(canonicalEarly(value));
const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const hash = "f".repeat(64);
function memory() {
	const s = createJournalStorage();
	onTestFinished(s.close);
	return s;
}
function authority(f, options = {}) {
	return createEarlyAuthority({ ...f, now: () => f.at, ...options });
}
async function open() {
	const signers = await earlyAuthoritySigners(),
		f = await signers.fixture();
	const s = memory(),
		a = await authority(f),
		q = await a.qualify(f.qualification),
		port = a.admission(s, q);
	const challenge = await port.challenge(),
		bytes = await f.response(challenge);
	expect(challenge).toMatch(/^[a-f0-9]{64}$/);
	return { signers, f, s, a, q, port, challenge, bytes };
}
it("V5: pins are known before building, role-complete, distinct and immutable", async () => {
	const { pins, fixture } = await earlyAuthoritySigners();
	const baked = validateEarlyTrust(pins);
	expect(Object.keys(baked.keys)).toHaveLength(12);
	expect(Object.isFrozen(baked.keys.AUDITOR)).toBe(true);
	const f = await fixture({ codeHash: hash, configHash: "e".repeat(64) });
	const a = await authority(f, { pins: baked });
	const q = await a.qualify(f.qualification);
	expect(q.target).toMatchObject({
		codeHash: hash,
		configHash: f.configHash,
		controlVersion: f.controlVersion,
		size: "standard-4",
	});
	expect(q.records.map((r) => r.type)).toEqual([
		"STAGED",
		"DEPLOYED",
		"QUALIFIED",
	]);
	expect(q.qualificationHash).toBe(f.qualificationHash);
	expect(q.plan).toEqual(f.plan);
	for (const role of Object.keys(pins.keys)) {
		const p = structuredClone(pins);
		delete p.keys[role];
		expect(() => validateEarlyTrust(p)).toThrow("BLOCKED");
	}
	for (const change of [
		(p) => (p.owner = "other"),
		(p) => (p.keys.OBSERVER.key = p.keys.COMMAND.key),
		(p) => (p.keys.WATCH.issuer = p.keys.AUDITOR.issuer),
		(p) => (p.keys.AUDITOR.key = "0".repeat(64)),
		(p) => (p.keys.STOP.secret = "forbidden"),
		(p) => (p.unexpected = true),
	]) {
		const p = structuredClone(pins);
		change(p);
		expect(() => validateEarlyTrust(p)).toThrow("BLOCKED");
	}
	await expect(authority(f, { pins: null })).rejects.toThrow("BLOCKED");
});
it("V5: rechecks both runtime identities, issuer assignments, image and qualification time on every open", async () => {
	const f = await earlyAuthorityFixture();
	const pins = structuredClone(f.pins);
	[pins.keys.STOP, pins.keys.WATCH] = [pins.keys.WATCH, pins.keys.STOP];
	for (const patch of [
		{ pins },
		{ workerVersion: crypto.randomUUID() },
		{ controlVersion: crypto.randomUUID() },
		{ image: `sha256:${hash}` },
		{ now: () => f.qualifiedAt - 1 },
		{ now: () => f.plan.leaseUntil },
	]) {
		const a = await authority(f, patch);
		await expect(a.qualify(f.qualification)).rejects.toThrow("BLOCKED");
	}
	for (const patch of [
		{ owner: "sim-owner" },
		{ image: hash },
		{ workerVersion: f.controlVersion },
	])
		await expect(authority(f, patch)).rejects.toThrow("BLOCKED");
});
it("V5: even signed evidence requires two stable exports per distinct object, exact size, closure, independence and no residual trigger", async () => {
	const { fixture } = await earlyAuthoritySigners();
	const f = await fixture();
	const a = await authority(f);
	for (const changeAudit of [
		(b) => b.ownerExports.pop(),
		(b) => (b.controlExports[0].digest = hash),
		(b) => b.ownerExports.reverse(),
		(b) => (b.controlExports = b.ownerExports),
		(b) => (b.finishedAt = b.qualifiedAt),
		(b) => (b.startedAt = b.qualifiedAt - 1800001),
		(b) => (b.deployedAt = b.qualifiedAt),
		(b) => (b.target.size = "standard-2"),
		(b) => (b.target.trustHash = hash),
		(b) => (b.remote.root = hash),
		(b) =>
			b.reservations.push({
				archiveStart: f.plan.startAt,
				lastDueAt: f.plan.endAt,
			}),
		...[
			"closed",
			"nativeX64",
			"isolated",
			"exclusive",
			"independent",
			"alarmsCleared",
			"instanceStopped",
			"triggerRemoved",
			"parity",
		].map((k) => (b) => (b[k] = false)),
	]) {
		const bad = await fixture({ changeAudit });
		await expect(a.qualify(bad.qualification)).rejects.toThrow("BLOCKED");
	}
});
it("V5: canonical signed qualification bytes only; a grant cannot cross an authority or JSON boundary", async () => {
	const { f, a, q, signers, s } = await open();
	const forged = decode(f.qualification);
	forged.body.qualifiedAt++;
	const foreign = await earlyAuthorityFixture();
	const wrong = await signers.fixture({ domain: "P2.1z10-v1" });
	for (const bytes of [
		null,
		encode(forged),
		foreign.qualification,
		wrong.qualification,
		new Uint8Array(32769),
		new Uint8Array([0xff]),
		new Uint8Array([32, ...f.qualification]),
	])
		await expect(a.qualify(bytes)).rejects.toThrow("BLOCKED");
	expect(() => a.admission(s, structuredClone(q))).toThrow("BLOCKED");
	const other = await authority(f);
	expect(() => other.admission(s, q)).toThrow("BLOCKED");
	const pending = a.qualify(f.qualification);
	f.qualification.fill(0);
	expect(await pending).toEqual(q);
});
it("V5: an authenticated observation must cover this challenge, live target, availability, six proof digests and the current calendar", async () => {
	const { f, port, challenge, bytes } = await open();
	for (const changeObservation of [
		(r) => (r.challenge = hash),
		(r) => (r.qualificationHash = hash),
		(r) => (r.target.configHash = hash),
		(r) => (r.target.controlVersion = crypto.randomUUID()),
		(r) => r.observedAt++,
		(r) => r.observedAt--,
		(r) => r.observed.totalCost++,
		(r) => (r.observed.transportHash = hash),
		(r) => r.reservations.push({ archiveStart: 1, lastDueAt: 2 }),
		...["exclusive", "available", "privateChannel", "unchanged", "embargo"].map(
			(k) => (r) => (r[k] = false),
		),
		...Object.keys(decode(bytes).observation.body.proofHashes).map(
			(g) => (r) => (r.proofHashes[g] = hash),
		),
	]) {
		expect(
			await port.admit(await f.response(challenge, { changeObservation })),
		).toBeNull();
	}
	expect(
		await port.admit(await f.response(challenge, { domain: "P2.1z10-v1" })),
	).toBeNull();
	expect(
		await port.admit(
			await f.response(challenge, {
				changePacket: (d) => (d.configHash = hash),
			}),
		),
	).toBeNull();
	expect(await port.admit(bytes)).not.toBeNull();
});
it("V5: neither bare command, replaced observation nor a signature subset grants authority; copies fail closed", async () => {
	const { f, challenge, bytes, port } = await open();
	const r = decode(bytes);
	for (const role of Object.keys(r.commandPacket.signatures)) {
		const copy = structuredClone(r);
		delete copy.commandPacket.signatures[role];
		expect(await port.admit(encode(copy))).toBeNull();
	}
	const replaced = decode(await f.response(hash));
	for (const bad of [
		encode(r.commandPacket),
		encode({ ...r, observation: replaced.observation }),
		encode({ ...r, keys: f.pins.keys }),
		encode({ ...r, observation: decode(f.qualification) }),
		new Uint8Array([32, ...bytes]),
		new Uint8Array(262145),
	])
		expect(await port.admit(bad)).toBeNull();
	const pending = port.admit(bytes);
	bytes.fill(0);
	expect((await pending)?.payload.challenge).toBe(challenge);
});
it("V5: one durable challenge; renewed worker revalidates the audit and observation but cannot resurrect genesis", async () => {
	const { f, port, s, challenge, bytes, signers } = await open();
	async function reopen(fixture, at = f.at) {
		const a = await authority(fixture, { now: () => at });
		return a.admission(s, await a.qualify(fixture.qualification));
	}
	expect(await (await reopen(f)).challenge()).toBe(challenge);
	const switched = await reopen(await signers.fixture({ configHash: hash }));
	expect(await switched.challenge()).toBeNull();
	const both = await Promise.all([
		port.admit(bytes),
		(await reopen(f)).admit(bytes),
	]);
	const accepted = both.filter(Boolean);
	expect(accepted).toHaveLength(1);
	expect(consumeEarlyGenesis(accepted[0], s)).toBe(true);
	const late = await reopen(f, f.plan.firstDueAt);
	expect(await late.challenge()).toBeNull();
	expect(await late.admit(bytes)).toBeNull();
	const restored = await late.restore();
	expect(isEarlyBinding(restored, s)).toBe(true);
	expect(consumeEarlyGenesis(restored, s)).toBe(false);
	expect(await switched.restore()).toBeNull();
	s.db.exec("UPDATE early_admission SET packet=packet||' '");
	expect(await late.restore()).toBeNull();
});
