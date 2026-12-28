// Private offline adapter. This module (unlike the common journal mechanics)
// owns the consumed grant and the authenticated verifier identities.
import {
	initialAutonomousSignedDay,
	resolveAutonomousSignedDay,
} from "@dodash/models";
import {
	check,
	signedDayTransition,
	terminal,
	validateEconomicHistory,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { openEconomicJournal } from "./journal.mjs";
import { apply } from "./journal-proof.mjs";
import { isConsumedSignedBinding } from "./signed-admission.mjs";
import { isSignedVerifier } from "./signed-cold.mjs";

const spent = new WeakSet();
const policies = new WeakSet();
const journals = new WeakMap();
export function isSignedPolicy(policy) {
	return policies.has(policy);
}
export function isSignedJournal(journal, binding) {
	return journals.has(journal) && journals.get(journal) === binding;
}
function reference(binding) {
	check(isConsumedSignedBinding(binding), "INVALID_CONFIG");
	const { release, dossier, event, payload } = binding;
	// Check the original inspection time, never readmit at the recovery clock.
	const inspected = resolveAutonomousSignedDay(initialAutonomousSignedDay(), {
		type: "INSPECTED",
		release,
		dossier,
		allocation: payload.allocation,
		now: event.now,
	});
	check(
		inspected.phase === "pending" &&
			event.manifest === dossier.manifest &&
			event.evidence === dossier.evidence &&
			payload.challenge === dossier.challenge &&
			payload.configHash === dossier.configHash,
		"INVALID_CONFIG",
	);
	return inspected;
}
function proof(binding) {
	return (tip, event, state, payload) =>
		signedDayTransition(binding, tip, event, state, payload);
}
export function validateSignedSnapshot(copy, binding) {
	reference(binding);
	const reduce = proof(binding);
	check(
		copy?.rows?.length &&
			copy.head?.state &&
			copy.acks?.length ===
				copy.rows.length - Number(terminal(copy.head.state)),
	);
	// Recompute budget effects from the pinned allocation even though the
	// independent export contains only economic rows and acknowledgements.
	return validateEconomicHistory(copy, (tip, event, _state, payload) =>
		apply(tip, event, payload, binding.payload.allocation, reduce),
	);
}
export function createSignedJournal(storage, { binding, now, owner }) {
	const inspected = reference(binding);
	check(
		typeof now === "function" && typeof owner === "string" && owner.length,
		"INVALID_CONFIG",
	);
	const { event, payload } = binding;
	const policy = Object.freeze({
		reduce: proof(binding),
		begin() {
			check(!spent.has(binding), "CONFLICT");
			spent.add(binding);
			check(owner === inspected.owner, "CONFLICT");
			return { event, payload };
		},
		timely(at) {
			check(at < inspected.validUntil, "EXPIRED");
		},
		assertVerifier(fn, operation) {
			check(isSignedVerifier(fn, journal, operation), "INVALID_CONFIG");
		},
	});
	policies.add(policy);
	const journal = openEconomicJournal(
		storage,
		{ owner, now, allocation: payload.allocation },
		policy,
	);
	journals.set(journal, binding);
	return Object.freeze(journal);
}
