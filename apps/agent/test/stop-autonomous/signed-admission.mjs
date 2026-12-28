import { isDeepStrictEqual as same, types } from "node:util";
import {
	autonomousGates,
	autonomousSharedProfile,
	inspectPaperStopAutonomousRelease,
	paperStopAutonomousReleaseMachine as machine,
	preparePaperStopAutonomous,
	resolvePaperStopAutonomousRelease,
} from "@dodash/models";
import { Actor } from "xstate";
import { createAutonomousReleaseInspection } from "../../scripts/paper-stop-autonomous-release-admission.mjs";
import { isAutonomousReleaseProof } from "../../scripts/paper-stop-autonomous-release-proof.mjs";

const grants = new WeakMap();
const consumed = new WeakSet();
const roles = ["COMMAND", "REMOTE", "CALENDAR", "PILOT", ...autonomousGates];
function check(ok) {
	if (!ok) throw Error("INVALID_CONFIG");
}

// Snapshot the entire bounded packet before verification. Never run caller
// accessors or accept a shared buffer whose bytes could change during signing.
function fields(value, keys) {
	check(
		value &&
			typeof value === "object" &&
			!types.isProxy(value) &&
			[Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
			Reflect.ownKeys(value).length === keys.length,
	);
	return Object.fromEntries(
		keys.map((key) => {
			const d = Object.getOwnPropertyDescriptor(value, key);
			check(d?.enumerable && Object.hasOwn(d, "value"));
			return [key, d.value];
		}),
	);
}
function buffers(record, keys, limit) {
	const copy = fields(record, keys);
	for (const key of keys) {
		const b = copy[key];
		check(
			types.isUint8Array(b) &&
				Object.getPrototypeOf(b) === Buffer.prototype &&
				!Object.hasOwn(b, "buffer") &&
				!Object.hasOwn(b, "length") &&
				!types.isSharedArrayBuffer(b.buffer) &&
				b.length > 0 &&
				b.length <= limit,
		);
		copy[key] = Buffer.from(new Uint8Array(b).buffer);
	}
	return copy;
}
function packet(input) {
	const { command, signatures, proofs } = fields(input, [
		"command",
		"signatures",
		"proofs",
	]);
	check(
		typeof command === "string" && Buffer.byteLength(command) <= 256 * 1024,
	);
	return {
		command,
		signatures: buffers(signatures, roles, 64),
		proofs: buffers(proofs, autonomousGates, 4 * 1024 * 1024),
	};
}
function current(actor) {
	check(
		!types.isProxy(actor) && actor instanceof Actor && actor.logic === machine,
	);
	const snapshot = Actor.prototype.getSnapshot.call(actor);
	check(
		snapshot.machine === machine &&
			snapshot.status === "active" &&
			snapshot.value === "dormant" &&
			snapshot.context.control.status === "dormant",
	);
	return snapshot.context.control;
}
function fresh(actor, release, at) {
	check(
		current(actor) === release &&
			inspectPaperStopAutonomousRelease(release, at).code === "VERIFIED",
	);
}

// No caller-supplied verdict, ARM event or allocation crosses this boundary.
export function createSignedDayAdmission({
	actor,
	qualification,
	trust,
	observed,
	now,
}) {
	check(isAutonomousReleaseProof(qualification) && typeof now === "function");
	const before = current(actor);
	const { candidate, workerVersion, generation } = before;
	const { challenge, inspect } = createAutonomousReleaseInspection(
		trust,
		observed,
	);
	let used = false;
	function admit(input) {
		if (used) return null;
		used = true;
		try {
			const bytes = packet(input);
			const at = now();
			check(current(actor) === before);
			const inspected = inspect({
				...bytes,
				qualification,
				candidate,
				workerVersion,
				now: at,
			});
			check(inspected);
			const { allocation, dossier } = inspected;
			const inspection = Object.freeze({
				type: "INSPECT",
				proof: dossier,
				generation,
				now: at,
			});
			const expected = resolvePaperStopAutonomousRelease(before, inspection);
			Actor.prototype.send.call(actor, inspection);
			const release = current(actor);
			check(
				same(release, expected) &&
					release.consumed.length === before.consumed.length + 1 &&
					release.consumed.at(-1) === challenge &&
					release.missing.length === 0 &&
					allocation?.profile === autonomousSharedProfile.profile,
			);
			const { manifest, evidence, configHash } = dossier;
			check(
				manifest.mode === "DAY" &&
					preparePaperStopAutonomous(manifest, evidence, at) === "READY",
			);
			const issuedAt = now();
			fresh(actor, release, issuedAt);
			const event = Object.freeze({
				type: "ARM",
				manifest,
				evidence,
				authenticated: true,
				now: at,
			});
			const payload = Object.freeze({ challenge, configHash, allocation });
			const binding = Object.freeze({ event, payload, release, dossier });
			const grant = Object.freeze(Object.create(null));
			grants.set(grant, { binding, actor, now, issuedAt });
			return grant;
		} catch {
			return null;
		}
	}
	return Object.freeze({ challenge, admit });
}
export function consumeSignedDayGrant(grant) {
	const entry = grants.get(grant);
	check(grants.delete(grant));
	const { actor, binding, now, issuedAt } = entry;
	const at = now();
	check(at >= issuedAt);
	fresh(actor, binding.release, at);
	consumed.add(binding);
	return binding;
}
export function isConsumedSignedBinding(binding) {
	return consumed.has(binding);
}
