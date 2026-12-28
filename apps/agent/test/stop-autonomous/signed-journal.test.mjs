import { resolvePaperStopAutonomous, STOP_DAY } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import {
	digest,
	genesis,
	validateAutonomousSnapshot,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { createReleaseControl } from "./control.mjs";
import { createAutonomousJournal, openEconomicJournal } from "./journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { signedFinishProof } from "./journal-proof.mjs";
import { consumeSignedDayGrant } from "./signed-admission.mjs";
import { recoverSignedRuntime } from "./signed-cold.mjs";
import { signedDossier } from "./signed-dossier.mjs";
import {
	createSignedJournal,
	validateSignedSnapshot,
} from "./signed-journal.mjs";

const start = STOP_DAY.startAt - 10000;
function fresh() {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	return storage;
}
function fixture() {
	let at = start;
	const now = () => at;
	const { actor, admission, input, owner } = signedDossier(now);
	onTestFinished(() => actor.stop());
	const binding = consumeSignedDayGrant(admission.admit(input));
	const storage = fresh();
	const open = (id = owner, db = storage) =>
		createSignedJournal(db, { binding, now, owner: id });
	const j = open();
	const sql = (q) => storage.sql.exec(q).toArray();
	const row = () => sql("SELECT * FROM release_slice")[0];
	const control = createReleaseControl({
		storage,
		now,
		read: j.projection,
		veto: (code, now) => j.veto({ type: "HALT", code, now }),
		cancel: () => true,
		destroy: () => true,
	});
	async function waiting() {
		const head = await j.arm();
		expect(await control.slice(1, () => at + 60000)).toBe("SCHEDULED");
		return head;
	}
	return {
		binding,
		now,
		storage,
		open,
		j,
		sql,
		row,
		waiting,
		owner,
		control,
		set: (t) => {
			at = t;
		},
	};
}
it("V2: ARM binds the grant, owner, challenge and exact shared allocation before a first debit", async () => {
	const { j, sql, binding, storage, owner, now } = fixture();
	expect(() =>
		openEconomicJournal(
			storage,
			{ owner, now, allocation: binding.payload.allocation },
			{ begin: () => binding },
		),
	).toThrow("INVALID_CONFIG");
	expect(() =>
		createSignedJournal(storage, {
			binding: structuredClone(binding),
			owner,
			now,
		}),
	).toThrow("INVALID_CONFIG");
	await expect(j.append(binding.event, binding.payload)).rejects.toThrow();
	await expect(j.append({ type: "SIMULATE" })).rejects.toThrow();
	const head = await j.arm();
	expect(j.guard()).toEqual(head);
	expect(head).toMatchObject({
		seq: 1,
		owner,
		state: { code: "ARMED", simulated: false, run: "PAPER-C-20270131-v1" },
	});
	expect(sql("SELECT kind FROM aj_unique ORDER BY kind")).toEqual([
		{ kind: "challenges" },
		{ kind: "owners" },
	]);
	const copy = j.snapshot();
	expect(copy.rows[0]).toMatchObject({
		event: binding.event,
		payload: binding.payload,
	});
	expect(copy.acks).toEqual([{ seq: 1, time: start, root: head.root }]);
	expect(validateSignedSnapshot(copy, binding)).toBe(true);
	expect(() => validateAutonomousSnapshot(copy)).toThrow();
	expect(() =>
		createAutonomousJournal(storage, { owner, now, binding }),
	).toThrow();
	for (const change of [
		(x) => {
			x.rows[0].payload.allocation.transportHash = "b".repeat(64);
		},
		(x) => {
			x.rows[0].state.generation++;
		},
		(x) => {
			x.acks = [];
		},
		(x) => {
			x.acks[0].time++;
		},
	]) {
		const invalid = structuredClone(copy);
		change(invalid);
		expect(() => validateSignedSnapshot(invalid, binding)).toThrow();
	}
	expect(() => validateSignedSnapshot(copy, fixture().binding)).toThrow();
});
it("V2: a binding is spent synchronously even across databases", async () => {
	const { j, open } = fixture();
	const rival = open(undefined, fresh());
	const first = j.arm();
	await expect(rival.arm()).rejects.toThrow("CONFLICT");
	expect((await first).seq).toBe(1);
	await expect(j.arm()).rejects.toThrow("CONFLICT");
	expect(rival.head().seq).toBe(0);
});
it("V2: mismatched owner burns the binding without writing", async () => {
	const { open, j } = fixture();
	await expect(open("other").arm()).rejects.toThrow("CONFLICT");
	await expect(j.arm()).rejects.toThrow("CONFLICT");
	expect(j.head().seq).toBe(0);
});
it("V2: a veto before genesis survives opening the journal again", async () => {
	const { control, open, j } = fixture();
	expect(await control.stop()).toBe("STOPPED");
	await expect(open().arm()).rejects.toThrow("STOP");
	expect(j.head().seq).toBe(0);
});
for (const failure of ["sync", "veto", "deadline"])
	it.each([1, 2])(
		`V2: ARM ${failure} at sync %i cannot grant ownership`,
		async (phase) => {
			const { storage, j, open, set } = fixture();
			let calls = 0;
			storage.sync = async () => {
				if (++calls !== phase) return;
				if (failure === "sync") throw Error("interrupted");
				if (failure === "deadline") set(STOP_DAY.startAt);
				if (failure === "veto")
					await open("observer").veto({ type: "STOP", now: start });
			};
			await expect(j.arm()).rejects.toThrow();
			expect(() => j.guard()).toThrow();
			await expect(open(undefined, fresh()).arm()).rejects.toThrow("CONFLICT");
			if (failure === "veto") expect(j.head().state.code).toBe("STOP");
		},
	);
it("V2: no generic callback can acquire a signed lease or grant a replay verdict", async () => {
	const { waiting, j, open } = fixture();
	await waiting();
	await expect(open("next").recover(start, async () => true)).rejects.toThrow(
		"INVALID_CONFIG",
	);
	await expect(j.verifyReplay(async () => true)).rejects.toThrow(
		"INVALID_CONFIG",
	);
	expect(j.guard().seq).toBe(1);
});
it("V2: WATCH and verified cold recovery atomically rebase the same WAITING alarm after DAY start", async () => {
	const { waiting, row, j, binding, open, now, set, storage } = fixture();
	const head = await waiting();
	const first = row();
	set(STOP_DAY.startAt);
	const renewed = await j.renew(head, now() + 300000);
	expect(row()).toEqual({ ...first, root: renewed.root });
	await expect(j.renew(head, now() + 300000)).rejects.toThrow("CONFLICT");
	const next = open("next");
	const ctx = await recoverSignedRuntime(next, binding, now());
	onTestFinished(() => ctx.engine.close());
	expect(row()).toEqual({ ...first, owner: "next", root: next.guard().root });
	expect(next.guard().state).toMatchObject({
		generation: 2,
		code: "RECOVERED",
	});
	expect(await storage.getAlarm()).toBe(first.at);
	expect(() => j.guard()).toThrow("CONFLICT");
	expect(validateSignedSnapshot(next.snapshot(), binding)).toBe(true);
	await expect(recoverSignedRuntime(open(), binding, now())).rejects.toThrow();
});
it.each(["missing", "running", "stale", "alarm", "expired", "veto", "prefix"])(
	"V2: no recovery with %s handoff",
	async (failure) => {
		const { waiting, row, j, sql, open, binding, storage, set, now } =
			fixture();
		await waiting();
		const other = open("next");
		if (failure === "missing") sql("DELETE FROM release_slice");
		if (failure === "running") sql("UPDATE release_slice SET phase='RUNNING'");
		if (failure === "stale") sql("UPDATE release_slice SET root='stale'");
		if (failure === "alarm") await storage.setAlarm(row().at + 1);
		if (failure === "expired") set(j.head().state.dueAt);
		if (failure === "veto")
			sql(`INSERT INTO release_veto VALUES(1,'STOP',${start})`);
		if (failure === "prefix") sql("DELETE FROM aj_chunk WHERE seq=1");
		await expect(recoverSignedRuntime(other, binding, now())).rejects.toThrow();
		expect(() => other.guard()).toThrow();
		expect(j.head().seq).toBe(1);
	},
);

it("V2: rebuilds rolling debits across RESULT ACKs, rejecting a corrupt reservation ledger", async () => {
	const { j, sql, binding, set, owner } = fixture();
	const first = await j.arm();
	set(start + 200000);
	await j.renew(first, start + 500000);
	const now = STOP_DAY.firstDueAt;
	set(now);
	const event = { type: "RESERVE", owner, revision: 1, now };
	const group = resolvePaperStopAutonomous(j.guard().state, event).inFlight;
	await j.reserveGroup([event], group);
	for (const { productId } of group)
		await j.append(
			{
				type: "RESULT",
				revision: 1,
				owner,
				productId,
				now,
				sentAt: now,
				receivedAt: now,
				ok: true,
			},
			{ raw: [] },
		);
	expect(validateSignedSnapshot(j.snapshot(), binding)).toBe(true);
	expect(
		JSON.parse(sql("SELECT body FROM aj_budget")[0].body).allocation,
	).toEqual(binding.payload.allocation);
	sql("UPDATE aj_budget SET stamp='altered'");
	expect(() => j.snapshot()).toThrow();
});
it("V2: stale WAITING parent rolls WATCH and its ACK back together", async () => {
	const { waiting, j, set, sql, now } = fixture();
	const first = await waiting();
	set(start + 100);
	sql("UPDATE release_slice SET root='stale'");
	await expect(j.renew(first, now() + 300000)).rejects.toThrow();
	expect(j.head()).toEqual(first);
	expect(j.snapshot().acks).toHaveLength(1);
});
it.each([1, 2])(
	"V2: removing the alarm during recovery sync %i fences both owners",
	async (phase) => {
		const { waiting, open, storage, binding, j, now } = fixture();
		await waiting();
		const next = open("next");
		let n = 0;
		storage.sync = async () => {
			if (++n === phase) await storage.deleteAlarm();
		};
		await expect(recoverSignedRuntime(next, binding, now())).rejects.toThrow();
		expect(() => next.guard()).toThrow();
		expect(() => j.guard()).toThrow();
		await expect(
			recoverSignedRuntime(open("third"), binding, now()),
		).rejects.toThrow();
	},
);

it("V6: an independent follower can compare each stored ACK seal, including a corrupted prefix", async () => {
	const { j, sql, set } = fixture();
	const first = await j.arm();
	set(start + 1);
	await j.renew(first, start + 300001);
	const prefix = j.confirmedRow(1),
		last = j.confirmedRow(2);
	const link = (prior, { ack }) => digest([prior, ack.seq, ack.root, ack.time]);
	expect(prefix.seal).toBe(link(genesis().root, prefix));
	expect(last.seal).toBe(link(prefix.seal, last));
	expect(last.seal).toBe(j.snapshot().ackRoot);
	sql("UPDATE aj_ack SET seal='forged' WHERE seq=1");
	expect(j.confirmedRow(1).seal).not.toBe(prefix.seal);
	expect(() => j.snapshot()).toThrow("INVALID_JOURNAL");
});
// Exercise the private proof latch without fabricating a production verifier or
// replaying an entire native DAY. Real owner and STOP fences come from SQLite.
async function finishFixture() {
	const { j, sql, storage } = fixture();
	const armed = await j.arm();
	const controller = new AbortController();
	const { signal } = controller;
	const head = { ...armed, state: { ...armed.state, status: "verifying" } };
	const { acks, ackRoot } = j.snapshot();
	const copy = { head, rows: [{ event: { type: "FINISH" } }], acks, ackRoot };
	const expected = {
		seq: head.seq,
		head: head.root,
		bookHash: head.state.bookHash,
		ackAt: acks[0].time,
	};
	const result = { ...expected, ackRoot };
	const payload = {
		early: { ...expected },
		cold: { ...expected },
		ackRoot,
		closed: true,
	};
	const event = { type: "RECONCILED", verified: true, hash: expected.bookHash };
	const current = { ...result };
	const latch = signedFinishProof(() => {
		j.guard();
		return current;
	});
	const spend = () => latch.spend(event, payload);
	const verify = (replay = async () => result, rescan = () => {}) =>
		latch.verify(copy, signal, replay, rescan);
	function interrupt(reason) {
		if (reason === "abort") controller.abort();
		if (reason === "veto")
			sql(`INSERT INTO release_veto VALUES(1,'STOP',${start})`);
		if (reason === "owner") {
			const tip = JSON.parse(sql("SELECT body FROM aj_head")[0].body);
			tip.head.owner = tip.head.state.owner = "new-owner";
			const body = JSON.stringify(tip);
			storage.sql.exec("UPDATE aj_head SET body=?,stamp=?", body, digest(body));
		}
	}
	return {
		verify,
		spend,
		interrupt,
		result,
		payload,
		signal,
		withoutSignal: () =>
			latch.verify(
				copy,
				undefined,
				async () => result,
				() => {},
			),
	};
}
it("V6: only one signed FINISH receipt may be spent and a second verification cannot mint another", async () => {
	const f = await finishFixture();
	await f.verify();
	expect(f.spend()).toBe(f.signal);
	expect(f.spend).toThrow("UNCERTAIN");
	await expect(f.verify()).rejects.toThrow("UNCERTAIN");
});
it.each(["seq", "head", "bookHash", "ackAt", "ackRoot"])(
	"V6: a different final %s cannot issue or be substituted into a one-use proof",
	async (key) => {
		const bad = await finishFixture();
		await expect(
			bad.verify(async () => ({ ...bad.result, [key]: null })),
		).rejects.toThrow("MISMATCH");
		expect(bad.spend).toThrow("UNCERTAIN");
		const f = await finishFixture();
		await f.verify();
		const target = key === "ackRoot" ? f.payload : f.payload.cold;
		const original = target[key];
		target[key] = null;
		expect(f.spend).toThrow("MISMATCH");
		target[key] = original;
		expect(f.spend).toThrow("UNCERTAIN");
	},
);
for (const reason of ["abort", "veto", "owner"])
	it.each(["before", "reader", "rescan", "after"])(
		`V6: ${reason} at %s blocks signed closure`,
		async (when) => {
			const f = await finishFixture();
			const stop = (point) => {
				if (when === point) f.interrupt(reason);
			};
			stop("before");
			const verified = f.verify(
				async () => {
					stop("reader");
					return f.result;
				},
				() => stop("rescan"),
			);
			if (when === "after") {
				await verified;
				stop("after");
			} else await expect(verified).rejects.toThrow();
			expect(f.spend).toThrow();
			expect(f.spend).toThrow("UNCERTAIN");
		},
	);

it("V6: no signed FINISH verification without a live cancellation signal", async () => {
	const f = await finishFixture();
	await expect(f.withoutSignal()).rejects.toThrow("UNCERTAIN");
	expect(f.spend).toThrow("UNCERTAIN");
});
it("V6: even a non-JSON first witness burns the proof", async () => {
	const f = await finishFixture();
	await f.verify();
	const original = f.payload.early.seq;
	f.payload.early.seq = 1n;
	expect(f.spend).toThrow("MISMATCH");
	f.payload.early.seq = original;
	expect(f.spend).toThrow("UNCERTAIN");
});
