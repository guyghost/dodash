import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { roles } from "./early-admission-codec.mjs";
import { canonicalEarly } from "./early-admission-fixture.mjs";
import { earlyAuthoritySigners } from "./early-authority-fixture.mjs";
import { buildEarlyStage } from "./early-stage.mjs";
import { readVerifiedEarlyTrust, verifyEarlyTrust } from "./early-trust.mjs";

const inventory = [...roles, "AUDITOR", "OBSERVER"];
const bytes = (text) => new TextEncoder().encode(text);
const expected = (status, fingerprint = null) => ({
	status,
	fingerprint,
	authorization: "NOT_AUTHORIZED",
});
const blocked = expected("BLOCKED");
let pins, json, reference;
beforeAll(async () => {
	({ pins } = await earlyAuthoritySigners());
	json = JSON.stringify(pins);
	reference = createHash("sha256").update(canonicalEarly(pins)).digest("hex");
});
async function directory() {
	const dir = await mkdtemp(join(tmpdir(), "early-trust-"));
	onTestFinished(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

it("I1: verification snapshots bytes before awaiting and freezes the matched inventory", async () => {
	const raw = Buffer.from(json);
	const verified = readVerifiedEarlyTrust(raw, reference);
	raw.fill(0);
	const result = await verified;
	expect(result).toEqual(pins);
	for (const field of [result, result.keys, ...Object.values(result.keys)])
		expect(Object.isFrozen(field)).toBe(true);
});

it("I1: staging and H2 share strict decoding and closed reference failures", async () => {
	for (const bad of [
		json,
		pins,
		bytes(json.padEnd(8193)),
		bytes(json.replace('"owner":', '"owner":"foreign","owner":')),
		bytes(`\ufeff${json}`),
	]) {
		await expect(readVerifiedEarlyTrust(bad, reference)).rejects.toThrow(
			/^BLOCKED$/,
		);
		expect(await verifyEarlyTrust(bad, reference)).toEqual(blocked);
	}
	await expect(readVerifiedEarlyTrust(undefined, reference)).rejects.toThrow(
		/^MISSING_TRUST$/,
	);
	await expect(readVerifiedEarlyTrust(bytes(json))).rejects.toThrow(
		/^MISSING_REFERENCE$/,
	);
	await expect(readVerifiedEarlyTrust(bytes(json), "invalid")).rejects.toThrow(
		/^BLOCKED$/,
	);
	const other = structuredClone(pins);
	other.keys.STOP.issuer = "changed";
	await expect(
		readVerifiedEarlyTrust(bytes(JSON.stringify(other)), reference),
	).rejects.toThrow(/^MISMATCH$/);
});

it("H2: inert public template covers exactly the twelve shared roles", async () => {
	const raw = await readFile(
		join(import.meta.dirname, "early-trust-template.json"),
	);
	expect(inventory).toHaveLength(12);
	expect(JSON.parse(raw.toString())).toEqual({
		owner: "early-pilot-owner",
		keys: Object.fromEntries(
			inventory.map((role) => [role, { key: "", issuer: "" }]),
		),
	});
	expect(await verifyEarlyTrust(raw, reference)).toEqual(blocked);
});

it("H2: only a separately supplied canonical SHA-256 matches irrespective of member order", async () => {
	const reversed = {
		keys: Object.fromEntries(Object.entries(pins.keys).reverse()),
		owner: pins.owner,
	};
	expect(
		await verifyEarlyTrust(
			bytes(`${JSON.stringify(reversed, null, 2)}\n`),
			reference,
		),
	).toEqual(expected("MATCH", reference));
	expect(await verifyEarlyTrust(bytes(json))).toEqual(
		expected("MISSING_REFERENCE", reference),
	);
	const other = reference.split("");
	other[0] = other[0] === "1" ? "2" : "1";
	expect(await verifyEarlyTrust(bytes(json), other.join(""))).toEqual(
		expected("MISMATCH", reference),
	);
	for (const bad of [
		null,
		"",
		"0".repeat(64),
		"A".repeat(64),
		`${reference}\n`,
	])
		expect(await verifyEarlyTrust(bytes(json), bad)).toEqual(blocked);
});

it("H2: rejects each missing role, repeated issuer or key and malformed inventory", async () => {
	for (const role of inventory) {
		const copy = structuredClone(pins);
		delete copy.keys[role];
		expect(
			await verifyEarlyTrust(bytes(JSON.stringify(copy)), reference),
		).toEqual(blocked);
	}
	for (const change of [
		(p) => (p.keys.OBSERVER.issuer = p.keys.AUDITOR.issuer),
		(p) => (p.keys.STOP.key = p.keys.WATCH.key),
		(p) => (p.keys.PILOT.key = "0".repeat(64)),
		(p) => (p.keys.COMMAND.issuer = ""),
		(p) => (p.owner = "wrong"),
		(p) => (p.keys.foreign = {}),
		(p) => (p.keys.COMMAND.private = "foreign"),
		(p) => (p.reference = reference),
	]) {
		const copy = structuredClone(pins);
		change(copy);
		expect(
			await verifyEarlyTrust(bytes(JSON.stringify(copy)), reference),
		).toEqual(blocked);
	}
});

it("H2: a role swap or issuer substitution changes the canonical fingerprint", async () => {
	const swapped = structuredClone(pins);
	[swapped.keys.AUDITOR, swapped.keys.OBSERVER] = [
		swapped.keys.OBSERVER,
		swapped.keys.AUDITOR,
	];
	const changed = structuredClone(pins);
	changed.keys.WATCH.issuer = "changed";
	for (const altered of [swapped, changed]) {
		const result = await verifyEarlyTrust(
			bytes(JSON.stringify(altered)),
			reference,
		);
		expect(result.status).toBe("MISMATCH");
		expect(result.fingerprint).not.toBe(reference);
	}
});

it("H2: rejects duplicate JSON at every level, malformed UTF-8, BOM and trailing data", async () => {
	for (const raw of [
		json.replace('"owner":', '"owner":"foreign","owner":'),
		json.replace('"COMMAND":', '"COMMAND":{},"COMMAND":'),
		json.replace('"issuer":', '"issu\\u0065r":"other","issuer":'),
		json.replace('"key":', '"key":"hidden","key":'),
		`${json}{}`,
		`\ufeff${json}`,
		"",
		json.slice(1),
	])
		expect(await verifyEarlyTrust(bytes(raw), reference)).toEqual(blocked);
	expect(
		await verifyEarlyTrust(
			Buffer.concat([bytes(json), Buffer.from([255])]),
			reference,
		),
	).toEqual(blocked);
});

it("H2: byte bound includes whitespace and rejects non-byte input", async () => {
	expect(await verifyEarlyTrust(bytes(json.padEnd(8192)), reference)).toEqual(
		expected("MATCH", reference),
	);
	for (const bad of [json, bytes(json.padEnd(8193))])
		expect(await verifyEarlyTrust(bad, reference)).toEqual(blocked);
});

function cli(args, report) {
	const result = spawnSync(
		process.execPath,
		[
			"--no-experimental-fetch",
			join(import.meta.dirname, "early-trust.mjs"),
			...args,
		],
		{
			encoding: "utf8",
			timeout: 5000,
			env: { PAPER_AUTONOMOUS_TRUST: reference },
		},
	);
	expect(result.status).toBe(report.status === "MATCH" ? 0 : 1);
	expect(result.stderr).toBe("");
	expect(result.stdout).toBe(`${JSON.stringify(report)}\n`);
}

it("H2: offline CLI emits only status, public fingerprint and non-authorization, never paths or inputs", async () => {
	const dir = await directory(),
		path = join(dir, "private.json");
	await writeFile(path, json);
	cli([path], expected("MISSING_REFERENCE", reference));
	cli([path, reference], expected("MATCH", reference));
	cli([path, reference, "extra"], blocked);
	await writeFile(path, '{"private":"redact-me"}');
	cli([path, reference], blocked);
	await writeFile(path, json.padEnd(8193));
	cli([path, reference], blocked);
}, 30000);

it("H2: missing paths, directories, symlinks and unconnected FIFOs fail without blocking", async () => {
	const dir = await directory(),
		path = join(dir, "public.json"),
		link = join(dir, "link"),
		fifo = join(dir, "pipe");
	await writeFile(path, json);
	await symlink(path, link);
	execFileSync("mkfifo", [fifo]);
	for (const item of [join(dir, "missing"), dir, link, fifo])
		cli([item, reference], blocked);
}, 30000);

it("H2: even a matching comparison leaves pinned staging at MISSING_TRUST", async () => {
	expect(await verifyEarlyTrust(bytes(json), reference)).toEqual(
		expected("MATCH", reference),
	);
	const out = join(await directory(), "not-staged");
	const image =
		"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
	const pinned = `registry.cloudflare.com/${"a".repeat(32)}/dodash-paper-autonomous@${image}`;
	await expect(
		buildEarlyStage(out, Date.UTC(2026, 11, 29), pinned),
	).rejects.toThrow("MISSING_TRUST");
	expect(existsSync(out)).toBe(false);
});
