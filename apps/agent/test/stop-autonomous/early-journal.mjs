// Only these two origins can open the EARLY profile. The simulation always
// reconstructs the same synthetic identity; it cannot select a real manifest.
import { isDeepStrictEqual as same } from "node:util";
import { autonomousSharedProfile, planAutonomousEarly } from "@dodash/models";
import {
	check,
	digest,
	earlyTransition,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { consumeEarlyGenesis, isEarlyBinding } from "./early-admission.mjs";
import { isEarlyVerifier } from "./early-audit.mjs";
import { openEconomicJournal } from "./journal.mjs";

const policies = new WeakSet();
const journals = new WeakMap();
const simulations = new WeakSet();
export function isEarlyPolicy(policy) {
	return policies.has(policy);
}
export function isEarlyJournal(journal, binding) {
	return journals.has(journal) && journals.get(journal) === binding;
}
export function earlySimulation() {
	const run = "SIM-EARLY-20261230-v1";
	const plan = Object.freeze({
		...planAutonomousEarly(Date.UTC(2026, 11, 28, 22), []),
		run,
	});
	const { qualifiedAt, startAt, leaseUntil } = plan,
		now = startAt - 10000;
	const allocation = Object.freeze({
		...autonomousSharedProfile,
		qualifiedAt,
		transportHash: digest(["SYNTHETIC", run]),
		verified: true,
		costsKnown: true,
		validFrom: now,
		validUntil: leaseUntil,
		leaseUntil,
	});
	const payload = Object.freeze({ allocation, profile: run });
	const event = Object.freeze({
		type: "SIMULATE",
		mode: "EARLY",
		owner: "sim-owner",
		run,
		hash: digest(payload),
		startAt,
		watchUntil: now + 300000,
		leaseUntil,
		now,
	});
	const binding = Object.freeze({ event, payload, plan });
	simulations.add(binding);
	return binding;
}
export function createEarlyJournal(storage, { binding, now, owner }) {
	const simulation = simulations.has(binding);
	check(
		(simulation || isEarlyBinding(binding, storage)) &&
			typeof now === "function" &&
			typeof owner === "string" &&
			owner.length,
		"INVALID_CONFIG",
	);
	const { event, payload, plan } = binding,
		manifest = simulation ? event : event.manifest;
	const { allocation } = payload;
	check(
		manifest.mode === "EARLY" &&
			manifest.run === plan.run &&
			manifest.startAt === plan.startAt &&
			allocation.qualifiedAt === plan.qualifiedAt &&
			allocation.leaseUntil === manifest.leaseUntil,
		"INVALID_CONFIG",
	);
	function origin() {
		if (simulation) {
			check(
				!storage.sql
					.exec(
						"SELECT 1 FROM sqlite_master WHERE type='table' AND name='early_admission'",
					)
					.toArray().length,
				"CONFLICT",
			);
			return;
		}
		const [r] = storage.sql
			.exec("SELECT challenge,spent FROM early_admission WHERE id=1")
			.toArray();
		check(
			r?.challenge === payload.challenge &&
				typeof r.spent === "string" &&
				/^[a-f0-9]{64}$/.test(r.spent),
			"INVALID_CONFIG",
		);
	}
	origin();
	const policy = Object.freeze({
		reduce: (tip, e, state, p) => earlyTransition(binding, tip, e, state, p),
		validate(state) {
			check(
				state.mode === "EARLY" &&
					state.simulated === simulation &&
					state.hash === manifest.hash &&
					state.run === manifest.run,
				"INVALID_JOURNAL",
			);
		},
		begin() {
			check(
				simulation || consumeEarlyGenesis(binding, storage) === true,
				"CONFLICT",
			);
			check(owner === manifest.owner, "CONFLICT");
			return { event, payload };
		},
		timely(at) {
			origin();
			check(at < manifest.startAt && at < manifest.watchUntil, "EXPIRED");
		},
		assertVerifier(fn, operation) {
			check(isEarlyVerifier(fn, journal, operation), "INVALID_CONFIG");
		},
	});
	policies.add(policy);
	const journal = openEconomicJournal(
		storage,
		{ owner, now, allocation },
		policy,
	);
	if (journal.head().seq && journal.projection().confirmed) {
		const { row } = journal.confirmedRow(1);
		check(
			same(event, row.event) && same(payload, row.payload),
			"INVALID_JOURNAL",
		);
	}
	journals.set(journal, binding);
	return Object.freeze(journal);
}
