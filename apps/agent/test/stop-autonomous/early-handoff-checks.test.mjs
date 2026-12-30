import { beforeAll, expect, it } from "vitest";
import { canonical, freeze, roles, sha } from "./early-admission-codec.mjs";
import { earlyAuthorityFixture } from "./early-authority-fixture.mjs";
import { verifyHandoffRole } from "./early-handoff-checks.mjs";

const challenge = "1".repeat(64),
	other = "2".repeat(64);
const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const contributors = [...roles, "OBSERVER"];
let f, packet, reference;
beforeAll(async () => {
	f = await earlyAuthorityFixture();
	packet = decode(await f.response(challenge));
	const pristine = decode(await f.response(challenge));
	reference = expected(pristine);
});
function expected({ commandPacket: { command, proofs }, observation }) {
	return freeze({
		target: decode(f.qualification).body.target,
		qualificationHash: f.qualificationHash,
		command,
		proofs,
		observation,
	});
}
function input(role, p = packet, ref = reference) {
	const { command, proofs, signatures } = p.commandPacket;
	return {
		role,
		part: role === "OBSERVER" ? p.observation : signatures[role],
		command,
		proofs,
		pins: f.pins,
		challenge,
		issued: f.plan.startAt - 1800000,
		now: f.at,
		reference: ref,
	};
}

it.each(contributors)(
	"K2: %s requires its own valid detached contribution",
	async (role) => {
		const args = input(role);
		expect(await verifyHandoffRole(args)).toBe(true);
		const swapped =
			role === "COMMAND" ? input("REMOTE").part : input("COMMAND").part;
		const broken =
			role === "OBSERVER"
				? { ...args.part, signature: "0".repeat(128) }
				: "0".repeat(128);
		for (const part of [undefined, null, "", swapped, broken])
			expect(await verifyHandoffRole({ ...args, part })).toBe(false);
		expect(await verifyHandoffRole({ ...args, challenge: other })).toBe(false);
	},
);

it("K2: no unknown, audit or malformed contribution; pins and challenge are not selected by the packet", async () => {
	const args = input("COMMAND");
	const pins = structuredClone(f.pins);
	pins.keys.COMMAND.issuer = "foreign";
	for (const patch of [
		{ role: "AUDITOR" },
		{ role: "__proto__" },
		{ role: null },
		{ pins },
		{ pins: (await earlyAuthorityFixture()).pins },
		{ command: ` ${args.command}` },
		{ part: "F".repeat(128) },
	])
		expect(await verifyHandoffRole({ ...args, ...patch })).toBe(false);
	expect(await verifyHandoffRole(null)).toBe(false);
	const fresh = decode(await f.response(other));
	expect(
		await verifyHandoffRole({ ...input("COMMAND", fresh), challenge: other }),
	).toBe(false);
});

it("K2: a second valid signed command cannot replace the frozen command or reuse its signature", async () => {
	const changed = decode(
		await f.response(challenge, { changePacket: (d) => d.receipts.reverse() }),
	);
	const alternate = input("COMMAND", changed, expected(changed));
	expect(await verifyHandoffRole(alternate)).toBe(true);
	expect(await verifyHandoffRole({ ...alternate, reference })).toBe(false);
	expect(
		await verifyHandoffRole({ ...alternate, part: input("COMMAND").part }),
	).toBe(false);
});

it("K2: observer verifies its own domain and pinned issuer, not the reference signature", async () => {
	const args = input("OBSERVER");
	const ref = structuredClone(reference);
	ref.observation.signature = "untrusted";
	expect(await verifyHandoffRole({ ...args, reference: freeze(ref) })).toBe(
		true,
	);
	const wrong = decode(await f.response(challenge, { domain: "P2.1z10-v1" }));
	for (const part of [
		wrong.observation,
		{ ...args.part, issuer: "wrong" },
		{ ...args.part, extra: true },
		decode(await f.response(other)).observation,
	])
		expect(await verifyHandoffRole({ ...args, part })).toBe(false);
});

it("K2: observation and receipt dates must lie within the current handoff and precede the watch deadline", async () => {
	const args = input("OBSERVER");
	expect(await verifyHandoffRole({ ...args, issued: f.at })).toBe(true);
	for (const patch of [
		{ issued: args.issued - 1 },
		{ issued: f.at + 1, now: f.at + 1 },
		{ now: f.at - 1 },
		{ now: f.plan.startAt },
		{ issued: NaN },
	])
		expect(await verifyHandoffRole({ ...args, ...patch })).toBe(false);
	const earlier = await earlyAuthorityFixture({ at: f.plan.startAt - 360000 });
	const p = decode(await earlier.response(challenge));
	const ref = {
		...expected(p),
		target: decode(earlier.qualification).body.target,
		qualificationHash: earlier.qualificationHash,
	};
	const original = { ...input("OBSERVER", p, freeze(ref)), pins: earlier.pins };
	for (const delta of [-1, 0, 1])
		expect(
			await verifyHandoffRole({
				...original,
				now: earlier.manifest.watchUntil + delta,
			}),
		).toBe(delta < 0);
});

// Even a fixture that signs internally consistent but invalid claims must fail.
async function invalid(role, options) {
	const altered = decode(await f.response(challenge, options));
	expect(await verifyHandoffRole(input(role, altered, expected(altered)))).toBe(
		false,
	);
}
it("K2: command rejects missing or duplicate receipts, out-of-window evidence and a changed manifest", async () => {
	for (const changePacket of [
		(d) => d.receipts.pop(),
		(d) => (d.receipts[0] = d.receipts[1]),
		(d) => d.receipts[0].verifiedAt++,
		(d) => d.receipts[0].expiresAt--,
		(d) => (d.receipts[0].verifiedAt = f.plan.startAt - 1800001),
		(d) => d.manifest.costLimit++,
		(d) => (d.manifest.hash = other),
		(d) => (d.configHash = other),
		(d) => (d.qualificationHash = other),
	])
		await invalid("COMMAND", { changePacket });
});

it("K2: rejects substituted remote record, calendar conflict, release and prior pilot success", async () => {
	await invalid("REMOTE", { changePacket: (d) => (d.remoteHash = other) });
	await invalid("REMOTE", { changePacket: (d) => (d.remote = "UNVERIFIED") });
	await invalid("PILOT", { changePacket: (d) => (d.pilot = "MATCH") });
	await invalid("CALENDAR", { changePacket: (d) => (d.stopDay = "RELEASED") });
	const reservations = [
		{ archiveStart: f.plan.archiveStart, lastDueAt: f.plan.archiveStart },
	];
	await invalid("CALENDAR", {
		changeObservation: (o) => (o.reservations = reservations),
		changePacket: (d) => (d.reservations = reservations),
	});
});

it("K2: observer rejects stale, future, unavailable, substituted target and proof observations even when signed", async () => {
	for (const changeObservation of [
		(o) => o.observedAt--,
		(o) => o.observedAt++,
		(o) => (o.target.controlVersion = f.workerVersion),
		(o) => (o.challenge = other),
		(o) => o.observed.totalCost++,
		(o) => (o.proofHashes.STOP = other),
		...["available", "exclusive", "unchanged", "embargo", "privateChannel"].map(
			(k) => (o) => (o[k] = false),
		),
	])
		await invalid("OBSERVER", { changeObservation });
});

it.each(["ARTIFACT", "NUMERIC_PARITY", "WATCH", "BUDGET", "STOP", "APPROVAL"])(
	"K2: %s rejects proof substitution and rehashed false claims",
	async (role) => {
		const args = input(role);
		expect(
			await verifyHandoffRole({
				...args,
				proofs: { ...args.proofs, [role]: "{}" },
			}),
		).toBe(false);
		let observation;
		await invalid(role, {
			changeObservation(o) {
				observation = o;
			},
			async changePacket(d, proofs) {
				const report = JSON.parse(proofs[role]);
				const receipt = d.receipts.find((r) => r.gate === role);
				if (role === "BUDGET") {
					report.evidence.totalCost = d.manifest.costLimit + 1;
					observation.observed.totalCost = report.evidence.totalCost;
				} else {
					const claim = {
						ARTIFACT: "codeHash",
						NUMERIC_PARITY: "oracleSha256",
						WATCH: "alertTested",
						STOP: "durable",
						APPROVAL: "human",
					}[role];
					receipt.claims[claim] =
						typeof receipt.claims[claim] === "boolean" ? false : other;
					report.evidence.claims = receipt.claims;
				}
				observation.proofHashes[role] = await sha(canonical(report.evidence));
				proofs[role] = canonical(report);
				receipt.digest = await sha(proofs[role]);
			},
		});
	},
);
