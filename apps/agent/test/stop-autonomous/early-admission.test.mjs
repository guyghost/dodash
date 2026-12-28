import {
	autonomousGates,
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous,
} from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import {
	consumeEarlyGenesis,
	createEarlyAdmission,
	isEarlyBinding,
} from "./early-admission.mjs";
import { canonicalEarly, earlyDossier } from "./early-admission-fixture.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const encode = (value) => new TextEncoder().encode(canonicalEarly(value));
const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
function memory() {
	const s = createJournalStorage();
	onTestFinished(s.close);
	return s;
}
async function open(qualifiedAt) {
	const f = await earlyDossier(qualifiedAt),
		storage = memory();
	let at = f.at;
	const reopen = (pins = f.pins) =>
		createEarlyAdmission({ storage, owner: f.owner, pins, now: () => at });
	const admission = reopen();
	const challenge = await admission.challenge();
	expect(challenge).toMatch(/^[a-f0-9]{64}$/);
	return {
		...f,
		storage,
		challenge,
		reopen,
		admission,
		bytes: await f.packet(challenge),
		set: (v) => {
			at = v;
		},
	};
}

it.each([Date.UTC(2026, 11, 28, 22), Date.UTC(2027, 0, 2, 22)])(
	"V2: EARLY only, exact role and storage binding, fresh genesis once then recovery only (%i)",
	async (qualifiedAt) => {
		const {
			admission,
			reopen,
			challenge,
			bytes,
			storage,
			plan,
			manifest,
			set,
		} = await open(qualifiedAt);
		const other = memory();
		expect(await reopen().challenge()).toBe(challenge);
		const result = await Promise.all([
			admission.admit(bytes),
			reopen().admit(bytes),
		]);
		const [binding] = result.filter(Boolean);
		expect(result.filter(Boolean)).toHaveLength(1);
		expect(binding.event.manifest).toEqual(manifest);
		expect(
			resolvePaperStopAutonomous(initialPaperStopAutonomous(), binding.event),
		).toMatchObject({ code: "ARMED", simulated: false, run: plan.run });
		expect(binding.event.evidence).toMatchObject({
			pilot: "UNVERIFIED",
			stopDay: "RESERVED",
		});
		expect(binding.payload.allocation).toMatchObject({
			profile: "CLOUDFLARE_SHARED_V1",
			qualifiedAt,
		});
		expect(Object.isFrozen(binding.event.evidence.receipts[0].claims)).toBe(
			true,
		);
		expect(isEarlyBinding(binding)).toBe(false);
		expect(isEarlyBinding(structuredClone(binding), storage)).toBe(false);
		expect(consumeEarlyGenesis(binding, other)).toBe(false);
		expect(consumeEarlyGenesis(binding, storage)).toBe(true);
		expect(consumeEarlyGenesis(binding, storage)).toBe(false);
		expect(await reopen().challenge()).toBeNull();
		expect(await reopen().admit(bytes)).toBeNull();
		set(plan.firstDueAt);
		const restored = await reopen().restore();
		expect(restored).toEqual(binding);
		expect(isEarlyBinding(restored, storage)).toBe(true);
		expect(consumeEarlyGenesis(restored, storage)).toBe(false);
		set(plan.leaseUntil);
		expect(await reopen().restore()).toBeNull();
	},
);

it("V2: ten mandatory signatures, six mandatory canonical proofs, pinned issuers and exact EARLY domain", async () => {
	const { admission, bytes, challenge, packet } = await open();
	for (const field of ["signatures", "proofs"])
		for (const role of Object.keys(parse(bytes)[field])) {
			const missing = parse(bytes);
			delete missing[field][role];
			expect(await admission.admit(encode(missing))).toBeNull();
			const swapped = parse(bytes);
			swapped[field][role] =
				swapped[field][role === "WATCH" ? "STOP" : "WATCH"];
			expect(await admission.admit(encode(swapped))).toBeNull();
		}
	for (const domain of ["P2.1z-v1", "SIMULATE", ""])
		expect(
			await admission.admit(await packet(challenge, undefined, domain)),
		).toBeNull();
	expect(await admission.admit(await packet("f".repeat(64)))).toBeNull();
	expect(await admission.admit(bytes)).not.toBeNull();
});

it("V2: even correctly signed substitutions fail the independent plan, policy, approvals and qualification checks", async () => {
	const { admission, packet, challenge } = await open();
	for (const change of [
		(d) => (d.manifest.owner = "other"),
		(d) => (d.manifest.workerVersion = "75d62468-5485-4db8-8ed6-7f57d854c121"),
		(d) => d.manifest.startAt++,
		(d) => d.manifest.qualifiedAt++,
		(d) => (d.manifest.mode = "DAY"),
		(d) => (d.manifest.run = "SIM-EARLY-20261230-v1"),
		(d) => (d.stopDay = "RELEASED"),
		(d) => (d.pilot = "MATCH"),
		(d) => (d.configHash = "1".repeat(64)),
		(d) => (d.qualificationHash = "2".repeat(64)),
		(d) => (d.remoteHash = "3".repeat(64)),
		(d) => d.reservations.push({ archiveStart: 0, lastDueAt: 0 }),
		(d) => d.receipts[0].verifiedAt++,
		(d) => d.receipts[1].expiresAt--,
		(d) => (d.receipts[0].issuer = "foreign"),
		(d) => (d.receipts[0] = d.receipts[1]),
		(d) => (d.receipts.at(-1).claims.human = false),
		(d) => (d.receipts.find((r) => r.gate === "BUDGET").claims.shared = false),
		(d) => (d.verified = true),
	])
		expect(await admission.admit(await packet(challenge, change))).toBeNull();
});

it("V2: rejects missing trusted keys, duplicate identities, incomplete replay, stale qualification and observational substitutions", async () => {
	const { pins, owner, at, packet } = await open();
	for (const change of [
		(p) => delete p.keys,
		(p) => delete p.qualificationHash,
		(p) => delete p.remote,
		(p) => (p.remote.root = "4".repeat(64)),
		(p) => (p.keys.COMMAND.key = p.keys.REMOTE.key),
		(p) => (p.keys.PILOT.issuer = p.keys.WATCH.issuer),
		(p) => (p.keys.COMMAND.key = "0".repeat(64)),
		(p) => (p.observed.profile = "FIXED_COLLECTOR_V1"),
		(p) => p.observed.totalCost++,
		(p) => p.observed.qualifiedAt++,
		(p) => (p.observed.transportHash = "4".repeat(64)),
		(p) => p.reservations.push({ archiveStart: at, lastDueAt: at + 86400000 }),
		...autonomousGates.map(
			(gate) => (p) => (p.proofHashes[gate] = "5".repeat(64)),
		),
	]) {
		const copy = structuredClone(pins);
		change(copy);
		const a = createEarlyAdmission({
			storage: memory(),
			pins: copy,
			owner,
			now: () => at,
		});
		const challenge = await a.challenge();
		if (challenge) expect(await a.admit(await packet(challenge))).toBeNull();
		expect(await a.restore()).toBeNull();
	}
	const empty = createEarlyAdmission({
		storage: memory(),
		owner,
		now: () => at,
	});
	expect(await empty.challenge()).toBeNull();
	expect(await empty.admit(await packet("1".repeat(64)))).toBeNull();
});

it("V2: no freeform packet, unknown fields, noncanonical JSON, ambiguous UTF-8 or oversized input; takes an immediate byte snapshot", async () => {
	const { admission, bytes, pins } = await open();
	const text = new TextDecoder().decode(bytes);
	for (const bad of [
		null,
		{},
		parse(bytes),
		text,
		encode({ ...parse(bytes), pins }),
		new Uint8Array(262145),
		new Uint8Array([0xff]),
		new Uint8Array([239, 187, 191, ...bytes]),
		new TextEncoder().encode(` ${text}`),
		new TextEncoder().encode(`{"proofs":{},${text.slice(1)}`),
	])
		expect(await admission.admit(bad)).toBeNull();
	const accepted = admission.admit(bytes);
	bytes.fill(0);
	expect(await accepted).not.toBeNull();
});

it("V2: no resurrection on interrupted sync, record corruption, replaced trust source or deleted singleton", async () => {
	const { admission, storage, reopen, pins, bytes } = await open();
	storage.sync = async () => {
		throw Error("uncertain");
	};
	expect(await admission.admit(bytes)).toBeNull();
	storage.sync = async () => {};
	expect(await reopen().admit(bytes)).toBeNull();
	const restored = await reopen().restore();
	expect(isEarlyBinding(restored, storage)).toBe(true);
	expect(consumeEarlyGenesis(restored, storage)).toBe(false);
	expect(
		await reopen({ ...pins, codeHash: "9".repeat(64) }).restore(),
	).toBeNull();
	for (const mutation of [
		"packet=packet||' '",
		"packet=packet||char(0)",
		"spent=lower(hex(randomblob(32)))",
		"consumed=consumed+1",
		"issued=issued-1",
		"challenge=lower(hex(randomblob(32)))",
	]) {
		storage.db.exec(`BEGIN; UPDATE early_admission SET ${mutation}`);
		expect(await reopen().restore()).toBeNull();
		storage.db.exec("ROLLBACK");
	}
	storage.db.exec("DELETE FROM early_admission");
	expect(await reopen().challenge()).toBeNull();
});

it("V2: mutation between consumption and genesis burns the right, even if the record is put back", async () => {
	const { admission, storage, bytes } = await open();
	const binding = await admission.admit(bytes);
	expect(isEarlyBinding(binding, storage)).toBe(true);
	storage.db.exec(
		"BEGIN; UPDATE early_admission SET spent=lower(hex(randomblob(32)))",
	);
	expect(consumeEarlyGenesis(binding, storage)).toBe(false);
	storage.db.exec("ROLLBACK");
	expect(consumeEarlyGenesis(binding, storage)).toBe(false);
});

it("V2: exact deadline, clock regression and late sync cannot issue an ARM right", async () => {
	const { admission, storage, reopen, plan, set, bytes, at } = await open();
	for (const time of [plan.startAt, at - 1, Number.NaN]) {
		set(time);
		expect(await admission.admit(bytes)).toBeNull();
	}
	set(at);
	storage.sync = async () => set(plan.startAt);
	expect(await admission.admit(bytes)).toBeNull();
	set(at);
	expect(await reopen().challenge()).toBeNull();
});
