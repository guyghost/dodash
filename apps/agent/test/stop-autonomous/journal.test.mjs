import {
	STOP_DAY as grid,
	resolvePaperStopAutonomous as step,
} from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import {
	digest,
	validateAutonomousSnapshot,
} from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { createAutonomousJournal } from "./journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const owner = "alice",
	due = grid.firstDueAt,
	start = due - 10000,
	leaseUntil = grid.endAt + 300000;
const allocation = {
	egress: "unit-A",
	actualEgress: "unit-A",
	verified: true,
	validFrom: grid.startAt,
	validUntil: leaseUntil,
	leaseUntil,
	unitsPerMinute: 192,
	otherUnitsPerMinute: 1008,
	costsKnown: true,
};
async function fixture(plan = "plan", budget = allocation) {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	let at = start;
	const open = (id = owner) =>
		createAutonomousJournal(storage, {
			owner: id,
			now: () => at,
			allocation: budget,
		});
	const j = open();
	const event = {
		type: "SIMULATE",
		mode: "DAY",
		owner,
		run: "SIM-PAPER-C",
		watchUntil: start + 300000,
		now: start,
		leaseUntil,
		hash: digest(plan),
	};
	const head = await j.append(event, plan);
	function reserve() {
		at = due;
		const events = [{ type: "RESERVE", owner, revision: 1, now: at }];
		return { events, group: step(head.state, events[0]).inFlight };
	}
	const sql = (q) => storage.sql.exec(q).toArray();
	return {
		storage,
		open,
		j,
		head,
		reserve,
		sql,
		set: (t) => {
			at = t;
		},
	};
}
it("chunks large UTF-8 payloads, binds immutable roots, pages and validates a compatible cold export", async () => {
	const plan = { text: "é🚀".repeat(800000) };
	const { j, sql, open } = await fixture(plan);
	expect(sql("SELECT count(*) n FROM aj_chunk")[0].n).toBeGreaterThan(30);
	const snapshot = j.snapshot();
	expect(snapshot.rows[0].payload).toEqual(plan);
	expect(validateAutonomousSnapshot(snapshot)).toBe(true);
	expect(open().snapshot()).toEqual(snapshot);
	expect(j.page(0)).toEqual(snapshot.rows);
	expect(j.page(1)).toEqual([]);
	for (const n of [0, 9, 1.5, -1]) expect(() => j.page(0, n)).toThrow();
});
it("privileged watch CAS and new-owner recovery fence stale/ordinary writers", async () => {
	const { j, head, open, set } = await fixture();
	set(start + 100);
	const stale = open();
	expect(() => stale.guard()).toThrow("CONFLICT");
	expect(() => stale.guard(head)).toThrow("CONFLICT");
	await expect(stale.renew(head, start + 300100)).rejects.toThrow("CONFLICT");
	await expect(
		j.append({ type: "WATCH", now: start + 100, watchUntil: start + 300100 }),
	).rejects.toThrow();
	const renewed = await j.renew(head, start + 300100);
	expect(renewed.state.code).toBe("WATCH");
	await expect(j.renew(head, start + 300100)).rejects.toThrow("CONFLICT");
	const other = open("bob");
	expect(
		(
			await other.recover(start + 100, async (proof) =>
				validateAutonomousSnapshot(proof),
			)
		).state.code,
	).toBe("RECOVERED");
	expect(() => j.guard()).toThrow("CONFLICT");
	expect(other.guard().owner).toBe("bob");
	await expect(open().recover(start + 100, async () => true)).rejects.toThrow();
	expect(validateAutonomousSnapshot(other.snapshot())).toBe(true);
});
it("rereads the whole chain after the external verifier returns", async () => {
	const { open, sql } = await fixture();
	await expect(
		open("bob").recover(start, async () => {
			sql("DELETE FROM aj_chunk WHERE seq=1");
			return true;
		}),
	).rejects.toThrow();
});
it("deadline is exclusive for verified ownership recovery", async () => {
	const { open } = await fixture();
	expect((await open("bob").recover(due, async () => true)).state.code).toBe(
		"UNCERTAIN",
	);
});
it.each([undefined, false])(
	"rolls back malformed vectors and exhausted budgets (%s)",
	async (valid) => {
		const { j, reserve, sql, head } = await fixture(
			"plan",
			valid === false ? { ...allocation, verified: false } : allocation,
		);
		const { group, events } = reserve();
		await expect(j.append(events[0])).rejects.toThrow();
		await expect(
			j.reserveGroup(events, valid === false ? group : group.slice(1)),
		).rejects.toThrow();
		expect(j.head()).toEqual(head);
		expect(sql("SELECT * FROM aj_budget")).toEqual([]);
		expect(sql("SELECT * FROM aj_unique WHERE kind='attempts'")).toEqual([]);
	},
);
it("keeps charged lost attempts and refuses recovery or replay of in-flight work", async () => {
	const { j, reserve, open, sql } = await fixture();
	const { group, events } = reserve();
	expect(await j.reserveGroup(events, group)).toEqual(group);
	expect(JSON.parse(sql("SELECT body FROM aj_budget")[0].body).units).toBe(96);
	expect(open().history(due + 60499)).toEqual(group);
	expect(j.history(due + 60500)).toEqual([]);
	await expect(j.reserveGroup(events, group)).rejects.toThrow();
	expect((await open("bob").recover()).state.code).toBe("UNCERTAIN");
	expect(validateAutonomousSnapshot(j.snapshot())).toBe(true);
});
it.each([1, 2])("STOP wins racing with reservation sync %i", async (phase) => {
	const { j, reserve, storage, open } = await fixture();
	const { group, events } = reserve();
	let n = 0;
	storage.sync = async () => {
		if (++n === phase) await open("observer").veto({ type: "STOP", now: due });
	};
	await expect(j.reserveGroup(events, group)).rejects.toThrow();
	expect(j.head().state.code).toBe("STOP");
	expect(() => j.guard()).toThrow();
	expect(j.history()).toEqual(group);
	expect(validateAutonomousSnapshot(j.snapshot())).toBe(true);
});
it.each([1, 2])(
	"lost sync %i grants no dispatch or restart capability",
	async (phase) => {
		const { j, reserve, storage, open } = await fixture();
		const { group, events } = reserve();
		let n = 0;
		storage.sync = async () => {
			if (++n === phase) throw Error("lost");
		};
		await expect(j.reserveGroup(events, group)).rejects.toThrow("lost");
		expect(() => j.guard()).toThrow();
		expect((await open("bob").recover()).state.code).toBe("UNCERTAIN");
		expect(j.history()).toEqual(group);
	},
);
it.each([
	"UPDATE aj_chunk SET body=body||char(0) WHERE seq=1",
	"DELETE FROM aj_unique WHERE kind='attempts'",
	"UPDATE aj_budget SET stamp='altered'",
	"DELETE FROM aj_ack WHERE seq=1",
	"UPDATE aj_log SET root='bad' WHERE seq=1",
	"DELETE FROM aj_chunk WHERE seq=1",
])("cold export and recovery reject tampering: %s", async (q) => {
	const { j, reserve, open, sql } = await fixture();
	const { events, group } = reserve();
	await j.reserveGroup(events, group);
	sql(q);
	expect(() => j.snapshot()).toThrow();
	await expect(open("bob").recover()).rejects.toThrow();
});

it.each([
	undefined,
	async () => false,
	async () => {
		throw Error("cold mismatch");
	},
])("cold integrity without independent proof fails closed", async (verify) => {
	const { open } = await fixture();
	expect((await open("bob").recover(start, verify)).state.code).toBe(
		"UNCERTAIN",
	);
});
it("veto while cold economics runs cannot become an ownership transfer", async () => {
	const { open, j } = await fixture();
	await expect(
		open("bob").recover(start, async () => {
			await j.veto({ type: "STOP", now: start });
			return true;
		}),
	).rejects.toThrow("CONFLICT");
	expect(j.head().state.code).toBe("STOP");
});
it("rechecks time after cold replay, not before it", async () => {
	const { open, set } = await fixture();
	expect(
		(
			await open("bob").recover(start, async () => {
				set(due);
				return true;
			})
		).state.code,
	).toBe("UNCERTAIN");
});

it("charges a simultaneous eight-request group atomically and journals each protected fill once", async () => {
	const { j, reserve, set, sql, open } = await fixture();
	const { events, group } = reserve();
	await j.reserveGroup(events, group);
	for (const a of group)
		await j.append(
			{
				type: "RESULT",
				owner,
				revision: 1,
				productId: a.productId,
				ok: true,
				now: due,
				sentAt: due,
				receivedAt: due,
			},
			{ raw: [] },
		);
	const {
		state: { token, closeAt },
	} = await j.append({
		type: "GRID_VERIFIED",
		owner,
		revision: 1,
		hash: digest("grid"),
		now: due,
	});
	const candidate = {
		type: "CANDIDATE",
		owner,
		token,
		now: due,
		deliveredAt: due,
		hash: digest("step"),
	};
	await expect(j.append(candidate, { step: "foreign" })).rejects.toThrow();
	await j.append(candidate, { step: "step" });
	const positions = Object.fromEntries(
		grid.products.map((id) => [
			id,
			{ side: "LONG", quantity: 1, enteredAt: closeAt, stop: 10 },
		]),
	);
	await j.append(
		{
			type: "PUBLISH",
			owner,
			positions,
			token,
			hash: digest("book"),
			decidedAt: due,
			merged: false,
			now: due,
		},
		{ book: "book" },
	);
	const last = due + grid.intervalMs;
	for (let t = due + 5000; t <= last; t += 5000) {
		set(t);
		if (t === due + 150000) await j.renew(j.head(), t + 300000);
		const before = j.guard();
		const events = [{ type: "RESERVE_L2", owner, slotAt: t, now: t }];
		if (t === last) {
			await expect(
				j.reserveGroup(events, step(before.state, events[0]).inFlight),
			).rejects.toThrow();
			expect(j.head()).toEqual(before);
			events.unshift({ type: "RESERVE", revision: 2, owner, now: t });
		}
		const group = events.reduce(step, before.state).inFlight;
		await j.reserveGroup(events, group);
		if (t === last) {
			expect(group).toHaveLength(8);
			expect(j.history()).toHaveLength(52);
		}
		for (const a of group.filter((a) => a.family === "L2")) {
			const fill = t === last ? { id: a.productId } : null;
			const sale = fill
				? { bookHash: digest(fill.id), fillHash: digest(fill) }
				: { fillHash: null };
			const event = {
				...a,
				type: "BOOK",
				owner,
				now: t,
				sentAt: t,
				receivedAt: t,
				bookAt: t,
				bid: fill ? 10 : 11,
				...sale,
			};
			const payload = fill ? { fill, book: fill.id } : { fill };
			if (fill)
				await expect(
					j.append(event, { ...payload, fill: {} }),
				).rejects.toThrow();
			await j.append(event, payload);
		}
	}
	expect(sql("SELECT count(*) n FROM aj_unique WHERE kind='sales'")[0].n).toBe(
		4,
	);
	expect(j.head().state.summary.sales).toBe(4);
	expect(validateAutonomousSnapshot(open().snapshot())).toBe(true);
	sql("DELETE FROM aj_unique WHERE kind='sales'");
	expect(() => j.snapshot()).toThrow();
}, 15000);
