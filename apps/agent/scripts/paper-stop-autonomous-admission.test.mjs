import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { autonomousGates, autonomousPolicy, STOP_DAY } from "@dodash/models";
import { expect, it } from "vitest";
import { createAutonomousAdmission } from "./paper-stop-autonomous-admission.mjs";

// Only ephemeral test identities; no signer or activation API in the verifier.
const roles = ["COMMAND", "REMOTE", "CALENDAR", "PILOT", ...autonomousGates];
const keys = Object.fromEntries(
	roles.map((role) => [role, generateKeyPairSync("ed25519")]),
);
const issuer = (role) => `private-${role}`;
const trust = () =>
	Object.fromEntries(
		roles.map((role) => [
			role,
			{ key: keys[role].publicKey, issuer: issuer(role) },
		]),
	);
function sorted(x) {
	if (Array.isArray(x)) return x.map(sorted);
	if (!x || typeof x !== "object") return x;
	return Object.fromEntries(
		Object.keys(x)
			.sort()
			.map((k) => [k, sorted(x[k])]),
	);
}
const text = (x) => JSON.stringify(sorted(x));
const digest = (x) => createHash("sha256").update(text(x)).digest("hex");
function signatures(command) {
	return Object.fromEntries(
		roles.map((role) => [
			role,
			sign(
				null,
				Buffer.from(JSON.stringify(["P2.1z-v1", role, issuer(role), command])),
				keys[role].privateKey,
			),
		]),
	);
}
function fixture(mode = "DAY", pins = trust()) {
	const verifier = createAutonomousAdmission(pins);
	const startAt = mode === "DAY" ? STOP_DAY.startAt : Date.UTC(2027, 2, 11),
		now = startAt - 1;
	const run =
		mode === "DAY" ? "PAPER-C-20270131-v1" : "PAPER-C-CONTINUOUS-20270311-v1";
	const manifest = {
		enabled: true,
		run,
		owner: "owner",
		mode,
		workerVersion: "v1",
		image: `sha256:${digest(2)}`,
		codeHash: digest(3),
		policy: autonomousPolicy,
		startAt,
		watchUntil: now + 300000,
		leaseUntil: startAt + 86400000 + 300000,
		costLimit: 12,
	};
	manifest.hash = digest(manifest);
	const claims = {
		ARTIFACT: {
			workerVersion: manifest.workerVersion,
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
		APPROVAL: { human: true, mode, exclusive: true },
	};
	const receipts = autonomousGates.map((gate) => ({
		gate,
		run,
		hash: manifest.hash,
		issuer: issuer(gate),
		digest: digest(gate),
		verifiedAt: now,
		expiresAt: manifest.leaseUntil,
		claims: claims[gate],
	}));
	const dossier = {
		challenge: verifier.challenge,
		manifest,
		receipts,
		remote: "MATCH",
		remoteHash: digest(27),
		stopDay: "RELEASED",
		reservations: [],
		pilot: "MATCH",
	};
	const inspect = (
		command = text(dossier),
		signed = signatures(command),
		at = now,
	) => verifier.verify(command, signed, at);
	return { dossier, inspect, now };
}
it.each(["DAY", "CONTINUOUS"])(
	"delegates %s to the model once; signatures cannot move between instances",
	(mode) => {
		const { dossier, inspect } = fixture(mode);
		const command = text(dossier),
			signed = signatures(command);
		expect(fixture(mode).inspect(command, signed)).toBe("BLOCKED");
		expect(inspect(command, signed)).toBe("READY");
		expect(inspect(command, signed)).toBe("BLOCKED");
	},
);
it("is disabled by default, blocks malformed input and delegates signed disabled manifests", () => {
	const { inspect, dossier } = fixture();
	expect(inspect(null, null)).toBe("DISABLED");
	expect(inspect("{", {})).toBe("BLOCKED");
	dossier.manifest.enabled = false;
	delete dossier.manifest.hash;
	dossier.manifest.hash = digest(dossier.manifest);
	expect(inspect()).toBe("DISABLED");
});
it.each(roles)(
	"requires an authentic detached %s signature over the identical command",
	(role) => {
		const { inspect, dossier } = fixture();
		const command = text(dossier),
			signed = signatures(command);
		const other = signatures(text({ ...dossier, remoteHash: digest(28) }));
		expect(inspect(command, { ...signed, [role]: other[role] })).toBe(
			"BLOCKED",
		);
		expect(inspect(command, { ...signed, [role]: Buffer.alloc(63) })).toBe(
			"BLOCKED",
		);
		delete signed[role];
		expect(inspect(command, signed)).toBe("BLOCKED");
	},
);
it("rejects noncanonical signed bytes, unknown fields and a signed manifest with an old hash", () => {
	const { inspect, dossier } = fixture();
	for (const raw of [
		JSON.stringify(dossier),
		`${text(dossier)}\n`,
		text({ ...dossier, authenticated: true }),
		text(dossier).replace("{", '{"pilot":"MATCH",'),
	])
		expect(inspect(raw)).toBe("BLOCKED");
	dossier.manifest.owner = "another";
	expect(inspect()).toBe("BLOCKED");
});
it("does not trust caller-supplied verification signals or an issuer swap", () => {
	const { dossier, inspect } = fixture();
	const [a, b] = dossier.receipts;
	a.origin = "PRIVATE_VERIFIED";
	expect(inspect()).toBe("BLOCKED");
	delete a.origin;
	[a.issuer, b.issuer] = [b.issuer, a.issuer];
	expect(inspect()).toBe("BLOCKED");
});
it.each(["alias", "same issuer", "fake", "wrong curve", "private", "missing"])(
	"blocks %s trust pins",
	(kind) => {
		const pins = trust();
		switch (kind) {
			case "alias":
				pins.WATCH.key = structuredClone(pins.STOP.key);
				break;
			case "same issuer":
				pins.WATCH.issuer = pins.STOP.issuer;
				break;
			case "fake":
				pins.WATCH.key = Object.create(pins.WATCH.key);
				break;
			case "wrong curve":
				pins.WATCH.key = generateKeyPairSync("ed448").publicKey;
				break;
			case "private":
				pins.WATCH.key = keys.WATCH.privateKey;
				break;
			case "missing":
				delete pins.COMMAND;
				break;
		}
		expect(fixture("DAY", pins).inspect()).toBe("BLOCKED");
	},
);
it("cannot overrule signed adverse evidence or the model clock", () => {
	const { inspect, dossier: d } = fixture();
	expect(inspect(undefined, undefined, d.manifest.startAt)).toBe("BLOCKED");
	for (const patch of [
		{ stopDay: "RESERVED" },
		{ remote: "UNVERIFIED" },
		{
			reservations: [
				{ archiveStart: STOP_DAY.archiveStart, lastDueAt: STOP_DAY.lastDueAt },
			],
		},
		{ receipts: d.receipts.slice(1) },
	])
		expect(inspect(text({ ...d, ...patch }))).toBe("BLOCKED");
	d.receipts[0].expiresAt--;
	expect(inspect()).toBe("BLOCKED");
	const c = fixture("CONTINUOUS");
	c.dossier.pilot = "UNVERIFIED";
	expect(c.inspect()).toBe("BLOCKED");
});
