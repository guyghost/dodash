import { resolvePaperStopAutonomous } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { createReleaseControl } from "./control.mjs";
import { createEarlyAdmission } from "./early-admission.mjs";
import { earlyDossier } from "./early-admission-fixture.mjs";
import { createEarlyAudit, recoverEarlyRuntime } from "./early-audit.mjs";
import { createEarlyEngines } from "./early-engine.mjs";
import {
	createEarlyJournal,
	earlySimulation,
	isEarlyJournal,
} from "./early-journal.mjs";
import { createAutonomousJournal } from "./journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";

function fresh() {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	return storage;
}
function rehearsal() {
	const storage = fresh(),
		binding = earlySimulation();
	const { owner } = binding.event;
	let at = binding.event.now;
	const now = () => at;
	const open = (id = owner, b = binding) =>
		createEarlyJournal(storage, { binding: b, owner: id, now });
	const journal = open();
	const control = createReleaseControl({
		storage,
		now,
		read: journal.projection,
		veto: (code, now) => journal.veto({ type: "HALT", code, now }),
		cancel: () => true,
		destroy: () => true,
	});
	function engines(id = owner, generation = 1) {
		const request = vi.fn(() => {
				throw Error("UNEXPECTED");
			}),
			destroy = vi.fn();
		const group = createEarlyEngines({
			run: binding.event.run,
			manifestHash: binding.event.hash,
			generation,
			owner: id,
			qualifiedAt: binding.plan.qualifiedAt,
			request,
			destroy,
		});
		onTestFinished(() => group.close());
		return { ...group, request, destroy };
	}
	return {
		storage,
		binding,
		now,
		owner,
		open,
		journal,
		control,
		engines,
		set(value) {
			at = value;
		},
	};
}
async function signed() {
	const storage = fresh();
	const { at, owner, pins, packet } = await earlyDossier();
	let time = at;
	const now = () => time;
	const issuer = () => createEarlyAdmission({ storage, owner, pins, now });
	const port = issuer(),
		challenge = await port.challenge();
	const binding = await port.admit(await packet(challenge));
	expect(binding?.event.type).toBe("ARM");
	const open = (b = binding, db = storage) =>
		createEarlyJournal(db, { binding: b, owner, now });
	return {
		storage,
		binding,
		open,
		issuer,
		challenge,
		set(value) {
			time = value;
		},
	};
}
it("V2: authenticated EARLY consumes durable authority once; restore rechecks the packet, never mints genesis", async () => {
	const { open, storage, binding, issuer, challenge, set } = await signed();
	expect(() => open(binding, fresh())).toThrow("INVALID_CONFIG");
	expect(() => open(structuredClone(binding))).toThrow("INVALID_CONFIG");
	const j = open();
	await expect(open(await issuer().restore()).arm()).rejects.toThrow(
		"CONFLICT",
	);
	const head = await j.arm();
	expect(head.state).toMatchObject({
		code: "ARMED",
		mode: "EARLY",
		simulated: false,
		run: binding.plan.run,
	});
	expect(j.confirmedRow(1).row.payload).toEqual(binding.payload);
	expect(
		storage.sql
			.exec("SELECT key FROM aj_unique WHERE kind='challenges'")
			.toArray(),
	).toEqual([{ key: JSON.stringify([challenge]) }]);
	await expect(open().arm()).rejects.toThrow("CONFLICT");
	set(binding.plan.startAt + 1000);
	const restored = await issuer().restore();
	expect(restored).toEqual(binding);
	const reopened = open(restored);
	expect(reopened.projection()).toEqual({ head, confirmed: true });
	expect(reopened.guard).toThrow("CONFLICT");
	expect(() => open(earlySimulation())).toThrow("CONFLICT");
	expect(() => createAutonomousJournal(storage)).toThrow("INVALID_JOURNAL");
	storage.sql.exec("UPDATE early_admission SET spent=?", "a".repeat(64));
	expect(await issuer().restore()).toBeNull();
});
it("V2: fixed vector only, no promotion, no replay callback, no producer authority from reopening", async () => {
	const { journal: j, binding, storage, open } = rehearsal();
	expect(binding.plan.startAt).toBe(Date.UTC(2026, 11, 30));
	expect(() => open(undefined, structuredClone(binding))).toThrow(
		"INVALID_CONFIG",
	);
	await expect(j.append(binding.event, binding.payload)).rejects.toThrow();
	const head = await j.arm();
	expect(head.state).toMatchObject({
		simulated: true,
		run: "SIM-EARLY-20261230-v1",
		mode: "EARLY",
		code: "SIMULATED",
	});
	expect(isEarlyJournal(j, binding)).toBe(true);
	expect(j.snapshot).toBeUndefined();
	expect(() => createAutonomousJournal(storage)).toThrow("INVALID_JOURNAL");
	const reopened = open(undefined, earlySimulation());
	expect(reopened.head()).toEqual(head);
	expect(reopened.guard).toThrow("CONFLICT");
	await expect(reopened.recover(binding.event.now, () => true)).rejects.toThrow(
		"INVALID_CONFIG",
	);
	await expect(j.verifyReplay(() => true)).rejects.toThrow("INVALID_CONFIG");
	await expect(
		j.append({ type: "RECONCILED", verified: true }),
	).rejects.toThrow("UNCERTAIN");
	expect(j.guard()).toEqual(head);
});
it.each([1, 2])(
	"V3: a lost genesis sync %i leaves a durable veto and no acquired journal",
	async (failure) => {
		const { storage, journal } = rehearsal();
		let count = 0;
		storage.sync = async () => {
			if (++count === failure) throw Error("UNCERTAIN");
		};
		await expect(journal.arm()).rejects.toThrow("UNCERTAIN");
		expect(journal.guard).toThrow();
		expect(storage.sql.exec("SELECT code FROM release_veto").toArray()).toEqual(
			[{ code: "UNCERTAIN" }],
		);
	},
);
it("V3: actual EARLY time and allocation are debited before dispatch; unresolved sends survive reopening", async () => {
	const { journal: j, now, owner, open, binding, set, storage } = rehearsal();
	const first = await j.arm();
	set(now() + 180000);
	await j.renew(first, now() + 300000);
	set(binding.plan.firstDueAt);
	const event = { type: "RESERVE", revision: 1, owner, now: now() };
	const attempts = resolvePaperStopAutonomous(j.guard().state, event).inFlight;
	await j.reserveGroup([event], attempts);
	expect(attempts).toHaveLength(4);
	const [debit] = storage.sql.exec("SELECT body FROM aj_budget").toArray();
	expect(JSON.parse(debit.body)).toEqual({
		allocation: binding.payload.allocation,
		group: attempts,
		units: 96,
	});
	expect(open().history(now() + 60000)).toEqual(attempts);
	expect(open().history(now() + 60500)).toEqual([]);
});
it("V3: level, identity and origin of readers are checked; a quiet confirmed prefix transfers ownership", async () => {
	const { journal: j, now, control, binding, open, engines } = rehearsal();
	await j.arm();
	const peers = engines();
	const setup = (lanes) =>
		createEarlyAudit({ journal: j, binding, now, lanes, onFailure: vi.fn() });
	expect(() => setup([peers.first, peers.first])).toThrow("INVALID_CONFIG");
	expect(() => setup([peers.first, engines().second])).toThrow(
		"INVALID_CONFIG",
	);
	const audit = setup([peers.first, peers.second]);
	await audit.close();
	await peers.close();
	expect(await control.slice(1, () => now() + 60000)).toBe("SCHEDULED");
	const next = open("new-owner");
	const group = engines("new-owner", 2);
	const replay = await recoverEarlyRuntime(
		next,
		binding,
		group.producer,
		now,
		new AbortController().signal,
	);
	expect(replay.engine).toBe(group.producer);
	expect(replay.control).toEqual(next.guard().state);
	expect(replay.control.code).toBe("RECOVERED");
	expect(j.guard).toThrow("CONFLICT");
	expect(group.request).not.toHaveBeenCalled();
});

it.each([
	["other-owner", 2],
	["new-owner", 3],
])(
	"V3: a producer for %s epoch %i cannot acquire the transfer",
	async (id, generation) => {
		const { journal, now, control, binding, open, engines } = rehearsal();
		await journal.arm();
		expect(await control.slice(1, () => now() + 60000)).toBe("SCHEDULED");
		const next = open("new-owner"),
			group = engines(id, generation);
		await expect(
			recoverEarlyRuntime(
				next,
				binding,
				group.producer,
				now,
				new AbortController().signal,
			),
		).rejects.toThrow("UNCERTAIN");
		expect(next.head().state.code).toBe("UNCERTAIN");
		expect(next.guard).toThrow();
	},
);
