// Only a locally authenticated auditor result can create this deferred trust.
// A structured clone of pins (or a field on the response) cannot select it.
import { initialAutonomousEarly, resolveAutonomousEarly } from "@dodash/models";
import {
	canonical,
	check,
	encoder,
	exact,
	freeze,
	id,
	parse,
	raw,
	replayHash,
	roles,
	sha,
	validHash,
} from "./early-admission-codec.mjs";

const observers = new WeakMap();
export const observationFor = (pins) => observers.get(pins);
const version = (v) =>
	typeof v === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		v,
	);
const time = (t) => Number.isSafeInteger(t) && t >= 0;
const identities = [...roles, "AUDITOR", "OBSERVER"];
const fields = (value, names) => exact(value, names.split(" "));
const hash = (v) => sha(canonical(v));
export const authorityDomain = "P2.1z10a-v1";
export function validateEarlyTrust(input) {
	try {
		const pins = structuredClone(input);
		fields(pins, "owner keys");
		check(pins.owner === "early-pilot-owner");
		exact(pins.keys, identities);
		const keys = new Set(),
			issuers = new Set();
		for (const role of identities) {
			const entry = pins.keys[role];
			fields(entry, "key issuer");
			const { key, issuer } = entry;
			check(
				validHash(key) && id(issuer) && !keys.has(key) && !issuers.has(issuer),
			);
			keys.add(key);
			issuers.add(issuer);
		}
		return freeze(pins);
	} catch {
		throw Error("BLOCKED");
	}
}
async function authenticate(envelope, role, pins) {
	fields(envelope, "issuer body signature");
	const { issuer, key } = pins.keys[role];
	check(envelope.issuer === issuer);
	const publicKey = await crypto.subtle.importKey(
		"raw",
		raw(key, 32),
		"Ed25519",
		false,
		["verify"],
	);
	const bytes = encoder.encode(
		canonical([authorityDomain, role, issuer, envelope.body]),
	);
	check(
		await crypto.subtle.verify(
			"Ed25519",
			publicKey,
			raw(envelope.signature, 64),
			bytes,
		),
	);
	return envelope.body;
}
function exportsMatch(pair, after, before) {
	check(Array.isArray(pair) && pair.length === 2);
	for (const r of pair) {
		fields(r, "at digest");
		check(time(r.at) && validHash(r.digest));
	}
	const [a, b] = pair;
	check(
		a.digest === b.digest && after <= a.at && a.at < b.at && b.at <= before,
	);
	return a.digest;
}
// Signed, independent of both release workers. A second statement from a
// different issuer is required at consumption, even for an identical target.
async function observation(response, challenge, issued, at, pins, q) {
	fields(response, "commandPacket observation");
	const { commandPacket } = response;
	const report = await authenticate(response.observation, "OBSERVER", pins);
	fields(
		report,
		"target qualificationHash challenge observedAt available exclusive unchanged privateChannel embargo reservations proofHashes observed",
	);
	check(
		canonical(report.target) === canonical(q.target) &&
			report.qualificationHash === q.qualificationHash &&
			report.challenge === challenge &&
			time(report.observedAt) &&
			issued <= report.observedAt &&
			report.observedAt <= at &&
			report.available === true &&
			report.exclusive === true &&
			report.unchanged === true &&
			report.privateChannel === true &&
			report.embargo === true &&
			canonical(report.reservations) === canonical(q.records[2].reservations),
	);
	const dossier = parse(commandPacket.command, 65536);
	// Bound the life of this independent inspection by the initial watch. The
	// admission gate rechecks that watch after verification and storage sync.
	check(
		dossier.manifest.watchUntil <= report.observedAt + 300000 &&
			dossier.receipts.every((r) => r.verifiedAt >= issued),
	);
	return {
		commandPacket,
		observed: report.observed,
		proofHashes: report.proofHashes,
	};
}
export async function authorityProof({
	pins: input,
	workerVersion,
	controlVersion,
	image,
	owner,
	now,
}) {
	const pins = validateEarlyTrust(input);
	check(
		owner === pins.owner &&
			typeof now === "function" &&
			version(workerVersion) &&
			version(controlVersion) &&
			workerVersion !== controlVersion &&
			typeof image === "string" &&
			image.startsWith("sha256:") &&
			validHash(image.slice(7)),
	);
	const target = freeze({
		workerVersion,
		controlVersion,
		image,
		owner,
		size: "standard-4",
		trustHash: await hash(pins),
	});
	const grants = new WeakMap();
	async function qualify(bytes) {
		try {
			check(
				bytes instanceof Uint8Array &&
					bytes.byteLength > 0 &&
					bytes.byteLength <= 32768,
			);
			const text = new TextDecoder("utf-8", {
				fatal: true,
				ignoreBOM: true,
			}).decode(new Uint8Array(bytes));
			const envelope = freeze(parse(text, 32768));
			const audit = await authenticate(envelope, "AUDITOR", pins);
			fields(
				audit,
				"target stagedAt deployedAt startedAt finishedAt qualifiedAt testsHash rollbackHash ownerExports controlExports closed alarmsCleared instanceStopped triggerRemoved parity nativeX64 independent exclusive isolated remote reservations",
			);
			const {
				stagedAt,
				deployedAt,
				startedAt,
				finishedAt,
				qualifiedAt,
				testsHash,
				rollbackHash,
				reservations,
				remote,
			} = audit;
			const { configHash, codeHash, ...identity } = audit.target;
			check(
				canonical(identity) === canonical(target) &&
					validHash(configHash) &&
					validHash(codeHash) &&
					codeHash !== configHash,
			);
			check(
				[stagedAt, deployedAt, startedAt, finishedAt, qualifiedAt].every(
					time,
				) &&
					stagedAt <= deployedAt &&
					deployedAt <= startedAt &&
					startedAt < finishedAt &&
					finishedAt <= qualifiedAt,
			);
			check(
				exportsMatch(audit.ownerExports, finishedAt, qualifiedAt) !==
					exportsMatch(audit.controlExports, finishedAt, qualifiedAt),
			);
			check(
				audit.closed === true &&
					audit.alarmsCleared === true &&
					audit.instanceStopped === true &&
					audit.triggerRemoved === true &&
					audit.parity === true &&
					audit.nativeX64 === true &&
					audit.independent === true &&
					audit.exclusive === true &&
					audit.isolated === true,
			);
			check((await hash(remote)) === replayHash);
			const qualificationHash = await sha(text);
			const artifact = { generation: 1, image, configHash, codeHash };
			const records = [
				{
					...artifact,
					type: "STAGED",
					now: stagedAt,
					testsHash,
					rollbackHash,
					isolated: true,
				},
				{
					...artifact,
					type: "DEPLOYED",
					now: deployedAt,
					workerVersion,
					exclusive: true,
					independent: true,
				},
				{
					type: "QUALIFIED",
					generation: 1,
					workerVersion,
					image,
					startedAt,
					now: qualifiedAt,
					qualificationHash,
					closed: true,
					verified: true,
					reservations,
				},
			];
			const state = records.reduce(
				resolveAutonomousEarly,
				initialAutonomousEarly(),
			);
			const at = now();
			check(
				state.phase === "planned" &&
					time(at) &&
					qualifiedAt <= at &&
					at < state.plan.leaseUntil,
			);
			const q = freeze({
				plan: state.plan,
				records,
				qualificationHash,
				qualifiedAt,
				target: audit.target,
			});
			const keys = Object.fromEntries(
				roles.map((role) => [role, pins.keys[role]]),
			);
			const admissionPins = freeze({
				keys,
				configHash,
				codeHash,
				image,
				workerVersion,
				qualifiedAt,
				qualificationHash,
				remote,
				reservations,
			});
			observers.set(admissionPins, (response, challenge, issued, at) =>
				observation(response, challenge, issued, at, pins, q),
			);
			grants.set(q, admissionPins);
			return q;
		} catch {
			throw Error("BLOCKED");
		}
	}
	return {
		target,
		qualify,
		grant(q) {
			check(grants.has(q));
			return grants.get(q);
		},
	};
}
