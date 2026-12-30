// Local synthetic exercise only. No path, endpoint, credential or packet input.
import {
	createEarlyHandoffActor,
	initialEarlyHandoff,
	planAutonomousEarly,
} from "@dodash/models";
import { isEarlyBinding } from "./early-admission.mjs";
import {
	canonical,
	check,
	encoder,
	freeze,
	parse,
	roles,
	sha,
	validHash,
} from "./early-admission-codec.mjs";
import { createEarlyAuthority } from "./early-authority.mjs";
import { earlyAuthoritySigners } from "./early-authority-fixture.mjs";
import { verifyHandoffRole } from "./early-handoff-checks.mjs";
import { waitForHandoff } from "./early-handoff-wait.mjs";
import { readVerifiedEarlyTrust } from "./early-trust.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const scenarios = new Set([
	"NOMINAL",
	"SHORT_WATCH",
	"INTERACTIVE",
	"VETO",
	"INVENTORY",
	"SIGNATURE",
	"PROOF",
	"COMMAND",
	"STALE_OBSERVER",
	"BUDGET",
	...initialEarlyHandoff().missing.map((role) => `MISSING_${role}`),
]);
const qualifiedAt = Date.UTC(2026, 11, 30, 18);
const decode = (bytes) =>
	parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
const encode = (value) => encoder.encode(canonical(value));

// Both fixtures share ephemeral test signers, not operational independence.
// Freeze a separate expected packet before detaching anything from the other.
async function exercise(scenario, now) {
	const { pins: inventory, fixture } = await earlyAuthoritySigners();
	const { startAt } = planAutonomousEarly(qualifiedAt, []);
	const at = startAt - (scenario === "SHORT_WATCH" ? 360000 : 240000);
	const expected = await fixture({ qualifiedAt, at });
	const trustHash = decode(expected.qualification).body.target.trustHash;
	if (scenario === "INVENTORY") {
		const keys = inventory.keys;
		[keys.STOP, keys.WATCH] = [keys.WATCH, keys.STOP];
	}
	const pins = await readVerifiedEarlyTrust(encode(inventory), trustHash);
	const f = await fixture({ qualifiedAt, at });
	const authority = await createEarlyAuthority({ ...f, pins, now });
	const q = await authority.qualify(f.qualification);
	check(q.qualificationHash === expected.qualificationHash);
	return { pins, f, expected, authority, q };
}

async function detach({ pins, f, expected, q }, challenge, issued, scenario) {
	const { commandPacket, observation } = decode(
		await expected.response(challenge),
	);
	const { target, qualificationHash } = q;
	const reference = freeze({
		target,
		qualificationHash,
		command: commandPacket.command,
		proofs: commandPacket.proofs,
		observation,
	});
	const sessionHash = await sha(
		canonical([qualificationHash, challenge, reference.command]),
	);
	const packet = decode(
		await f.response(challenge, {
			changePacket(d) {
				if (scenario === "COMMAND") d.receipts.reverse();
			},
			changeObservation(o) {
				if (scenario === "STALE_OBSERVER") o.observedAt--;
				if (scenario === "BUDGET") o.observed.totalCost++;
			},
		}),
	);
	const { command, proofs, signatures } = packet.commandPacket;
	if (scenario === "SIGNATURE") signatures.STOP = signatures.WATCH;
	if (scenario === "PROOF") proofs.WATCH = proofs.STOP;
	const parts = freeze({ ...signatures, OBSERVER: packet.observation });
	return {
		sessionHash,
		parts,
		input: freeze({ command, proofs, pins, challenge, issued, reference }),
	};
}

async function confirm(port, storage, input, accepted) {
	const { command, proofs } = input;
	const { OBSERVER: observation, ...signatures } = accepted;
	const bytes = encode({
		commandPacket: { command, proofs, signatures },
		observation,
	});
	const binding = await port.admit(bytes);
	check(isEarlyBinding(binding, storage));
	const restored = await port.restore();
	check(
		isEarlyBinding(restored, storage) &&
			canonical(restored) === canonical(binding),
	);
	check((await port.challenge()) === null);
	check(
		!storage.db
			.prepare("SELECT 1 FROM sqlite_master WHERE name='aj_head'")
			.get(),
	);
}

export async function runEarlyHandoff(scenario = "NOMINAL", delayMs = 0) {
	const interactive = scenario === "INTERACTIVE";
	check(
		scenarios.has(scenario) &&
			Number.isSafeInteger(delayMs) &&
			delayMs >= 0 &&
			delayMs <= 1800000,
	);
	check(
		!interactive ||
			(delayMs === 0 && process.stdin.isTTY && process.stderr.isTTY),
	);
	const actor = createEarlyHandoffActor().start();
	const state = () => actor.getSnapshot().context.control;
	let now = qualifiedAt,
		storage,
		failure = "INVALID_PROOF";
	let measuredMs = null;
	const send = (event) => {
		actor.send({ ...event, now });
		return state();
	};
	async function collect() {
		if (scenario === "MISSING_AUDITOR")
			return send({ type: "REJECTED", reason: "INCOMPLETE" });
		const trial = await exercise(scenario, () => now);
		const { authority, q, f } = trial;
		const { qualificationHash } = q;
		if (
			send({
				type: "AUDIT_CHECKED",
				qualifiedAt: q.qualifiedAt,
				reservations: q.records[2].reservations,
				qualificationHash,
			}).phase !== "audited"
		)
			return;
		now = q.plan.startAt - 1800000;
		storage = createJournalStorage();
		const port = authority.admission(storage, q);
		const challenge = await port.challenge();
		check(validHash(challenge));
		const { sessionHash, parts, input } = await detach(
			trial,
			challenge,
			now,
			scenario,
		);
		if (
			send({
				type: "CHALLENGE_BOUND",
				qualificationHash,
				sessionHash,
				watchUntil: f.manifest.watchUntil,
			}).phase !== "collecting"
		)
			return;
		now = f.at;
		const accepted = {};
		for (const role of [...roles, "OBSERVER"]) {
			if (scenario === `MISSING_${role}`) continue;
			if (role === "APPROVAL" && scenario === "VETO")
				return send({ type: "VETO" });
			const part = parts[role];
			check(await verifyHandoffRole({ ...input, role, part, now }));
			const stamp =
				role === "OBSERVER" ? { observedAt: part.body.observedAt } : {};
			if (
				send({ type: "ROLE_CHECKED", sessionHash, role, ...stamp }).phase ===
				"failed"
			)
				return;
			accepted[role] = part;
		}
		if (state().phase !== "assembled")
			return send({ type: "REJECTED", reason: "INCOMPLETE" });
		failure = "UNCERTAIN";
		if (interactive) {
			const wait = await waitForHandoff(state().marginMs);
			measuredMs = wait.delayMs;
			now += measuredMs;
			if (wait.veto) return send({ type: "VETO" });
		} else now += delayMs;
		if (send({ type: "DELIVERY_STARTED", sessionHash }).phase !== "checking")
			return;
		await confirm(port, storage, input, accepted);
		send({ type: "DELIVERY_CHECKED", sessionHash });
	}
	try {
		await collect();
	} catch {
		send({ type: "REJECTED", reason: failure });
	} finally {
		actor.stop();
		storage?.close();
	}
	const { phase, reason, missing, marginMs } = state();
	return {
		scenario,
		phase,
		reason,
		missing,
		injectedMs: interactive ? null : delayMs,
		measuredMs,
		marginMs,
		authorization: "NOT_AUTHORIZED",
	};
}
