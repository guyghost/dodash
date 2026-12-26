import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STOP_DAY, resolvePaperStopAutonomous as step } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import {
	openAutonomousStore,
	stopAutonomous,
	validateAutonomousSnapshot,
} from "./paper-stop-autonomous-store.mjs";
import { digest, terminal } from "./paper-stop-autonomous-store-proof.mjs";
import { inspectAutonomous } from "./paper-stop-autonomous-watch.mjs";

const owner = "sim-1",
	day = 86400000;
function fixture(mode = "DAY") {
	const dir = mkdtempSync(join(tmpdir(), "autonomous-")),
		file = join(dir, "journal.db");
	const handles = [];
	function open(options) {
		const s = openAutonomousStore(file, options);
		handles.push(s);
		return s;
	}
	onTestFinished(() => {
		for (const s of handles) s.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const store = open({ create: true, owner });
	const startAt = mode === "DAY" ? STOP_DAY.startAt : Date.UTC(2027, 2, 11),
		due = startAt + 360000,
		now = due - 100;
	const start = {
		type: "SIMULATE",
		mode,
		run: `SIM-PAPER-C-${mode}`,
		owner,
		hash: digest("plan"),
		now,
		startAt,
		watchUntil: now + 300000,
		leaseUntil: startAt + day + 350000,
	};
	commit(store, start, "plan");
	function sql(q) {
		const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
		try {
			return db.prepare(q).all();
		} finally {
			db.close();
		}
	}
	return { file, dir, store, open, due, now, sql, startAt };
}
function commit(store, event, payload = null, ack = true) {
	const state = step(store.head().state, event);
	const t =
		event.type === "RECOVER"
			? store.recover(event, state, payload)
			: store.append(event, state, payload);
	if (ack && !terminal(state)) store.ack(t.seq, event.now);
	return t;
}
function publish(store, now, active = []) {
	const { revision: r, closeAt } = store.head().state,
		revision = r + 1;
	commit(store, { type: "RESERVE", owner, revision, now });
	for (const productId of STOP_DAY.products)
		commit(store, {
			type: "RESULT",
			owner,
			productId,
			revision,
			sentAt: now,
			receivedAt: now,
			now,
			ok: true,
		});
	const {
		state: { token },
	} = commit(store, {
		type: "GRID_VERIFIED",
		owner,
		revision,
		hash: digest(["grid", revision]),
		now,
	});
	commit(store, {
		type: "CANDIDATE",
		owner,
		token,
		hash: digest(["candidate", revision]),
		deliveredAt: now,
		now,
	});
	const positions = Object.fromEntries(
		STOP_DAY.products.map((id) => [
			id,
			active.includes(id)
				? { side: "LONG", quantity: 1, enteredAt: closeAt, stop: 10 }
				: null,
		]),
	);
	return commit(store, {
		type: "PUBLISH",
		owner,
		token,
		hash: digest(["book", revision]),
		positions,
		decidedAt: now,
		merged: false,
		now,
	});
}
function reserve(store, slotAt) {
	return commit(store, { type: "RESERVE_L2", slotAt, owner, now: slotAt });
}
function book(store, a, hit = false) {
	const fill = hit ? { productId: a.productId, quantity: 1, fee: 0.006 } : null;
	const payload = { raw: { time: a.slotAt }, fill };
	const event = {
		...a,
		type: "BOOK",
		owner,
		now: a.slotAt,
		sentAt: a.slotAt,
		receivedAt: a.slotAt,
		bookAt: a.slotAt,
		bid: hit ? 10 : 11,
		fillHash: hit ? digest(fill) : null,
	};
	if (hit) {
		payload.book = { generation: a.generation + 1 };
		event.bookHash = digest(payload.book);
	}
	return commit(store, event, payload);
}
it("pins ownership, allows only one competing verified recovery, rejects stale writers or reuse", () => {
	const { store, open, file, now } = fixture();
	const rival = open({ owner: "sim-2" }),
		loser = open({ owner: "sim-3" });
	expect(() => rival.guard()).toThrow("CONFLICT");
	expect(() => open({ owner, create: true })).toThrow("INVALID_JOURNAL");
	symlinkSync(file, `${file}.link`);
	expect(() =>
		openAutonomousStore(`${file}.link`, { readOnly: true }),
	).toThrow();
	const recover = {
		type: "RECOVER",
		now: now + 1,
		verified: true,
		owner: "sim-2",
	};
	expect(commit(rival, recover).state.code).toBe("RECOVERED");
	expect(() => store.guard()).toThrow("CONFLICT");
	expect(() => commit(loser, { ...recover, owner: "sim-3" })).toThrow(
		"CONFLICT",
	);
	expect(() => commit(open({ owner }), { ...recover, owner })).toThrow();
	expect(rival.guard().seq).toBe(2);
	const copy = rival.doubleSnapshot();
	expect(validateAutonomousSnapshot(copy)).toBe(true);
	expect(rival.since(1)).toEqual(copy.rows.slice(1));
	expect(() => rival.since(3)).toThrow();
	copy.rows[0].event.owner = "forged";
	expect(() => validateAutonomousSnapshot(copy)).toThrow();
});
it.each(["missing ACK", "reserved", "expired"])(
	"halts recovery with %s and never refunds a reservation",
	(fault) => {
		const { store, open, due } = fixture();
		if (fault !== "expired")
			commit(
				store,
				{ type: "RESERVE", owner, revision: 1, now: due },
				null,
				fault !== "missing ACK",
			);
		if (fault === "missing ACK") {
			expect(() => store.guard()).toThrow("UNCERTAIN");
			expect(() => store.ack(2, due - 1)).toThrow();
		}
		store.close();
		const next = open({ owner: "sim-2" });
		const e = {
			type: "RECOVER",
			owner: "sim-2",
			now: due,
			verified: fault !== "missing ACK",
		};
		if (!e.verified)
			expect(() => commit(next, { ...e, verified: true })).toThrow("UNCERTAIN");
		expect(commit(next, e).state.code).toBe("UNCERTAIN");
		expect(next.doubleSnapshot().head.state.summary.candles).toBe(
			fault === "expired" ? 0 : 4,
		);
		expect(() => next.guard()).toThrow();
	},
);
it("separates durable rows from ACKs, forbids fabricated state or late success and retains the 429 veto", () => {
	const { store, file, due } = fixture();
	const event = { type: "RESERVE", owner, revision: 1, now: due };
	expect(() => store.append(event, store.head().state)).toThrow();
	const head = commit(store, event, null, false);
	expect(inspectAutonomous(file, due)).toBe("UNAVAILABLE");
	expect(store.snapshot().acks).toHaveLength(1);
	expect(() => store.ack(1, due)).toThrow();
	const terminal = commit(store, { type: "RATE_LIMIT", now: due });
	expect(terminal.owner).toBe("");
	expect(() => store.ack(head.seq, due)).toThrow("RATE_LIMIT");
	expect(stopAutonomous(file, due)).toEqual(terminal);
	expect(() => store.guard()).toThrow("RATE_LIMIT");
	expect(validateAutonomousSnapshot(store.doubleSnapshot())).toBe(true);
});
it("keeps a unique settled entry and exposure when a second position lacks depth", () => {
	const { store, due, sql } = fixture();
	const ids = STOP_DAY.products.slice(0, 2);
	const {
		state: { nextAt },
	} = publish(store, due, ids);
	const {
		state: { inFlight },
	} = reserve(store, nextAt);
	expect(book(store, inFlight[0], true).state.code).toBe("SOLD");
	const a = inFlight[1];
	const result = commit(
		store,
		{
			...a,
			type: "BOOK",
			owner,
			now: nextAt,
			sentAt: nextAt,
			receivedAt: nextAt,
			bookAt: nextAt,
			bid: 9,
			fillHash: null,
		},
		{ raw: {}, fill: null },
	);
	expect(result.state.code).toBe("INSUFFICIENT_DEPTH");
	const snapshot = store.doubleSnapshot();
	expect(snapshot.head.state.summary.sales).toBe(1);
	expect(snapshot.head.state.positions[ids[0]]).toBeNull();
	expect(snapshot.head.state.positions[ids[1]].quantity).toBe(1);
	expect(sql("SELECT product FROM autonomous_sale")).toEqual([
		{ product: ids[0] },
	]);
	sql("DELETE FROM autonomous_sale");
	expect(() => store.snapshot()).toThrow();
});
it("reserves simultaneous families atomically and persists both receipts only after re-reading both rows", () => {
	const { store, due, sql } = fixture();
	publish(store, due, STOP_DAY.products.slice(0, 1));
	for (let t = due + 5000; t < due + 300000; t += 5000) {
		if (t === due + 240000)
			commit(store, { type: "WATCH", now: t, watchUntil: t + 300000 });
		book(store, reserve(store, t).state.inFlight[0]);
	}
	const now = due + 300000,
		prior = store.head();
	let state = prior.state;
	const batch = [
		{ type: "RESERVE", revision: 2, owner, now },
		{ type: "RESERVE_L2", slotAt: now, owner, now },
	].map((event) => {
		state = step(state, event);
		return { event, state };
	});
	expect(() => store.reserveGroup([batch[0], batch[0]], now)).toThrow();
	expect(store.head()).toEqual(prior);
	const next = store.reserveGroup(batch, now);
	expect(next.seq).toBe(prior.seq + 2);
	expect(store.guard().state.inFlight).toHaveLength(5);
	const snapshot = store.doubleSnapshot();
	expect(snapshot.acks).toHaveLength(next.seq);
	expect(
		sql(`SELECT seq FROM autonomous_attempt WHERE slot=${now}`),
	).toHaveLength(5);
	expect(validateAutonomousSnapshot(snapshot)).toBe(true);
});
it.each([
	"DELETE FROM autonomous_log WHERE seq=1",
	`UPDATE autonomous_log SET payload='{}' WHERE seq=1`,
	"UPDATE autonomous_log SET payload=payload||char(0) WHERE seq=1",
	"UPDATE autonomous_ack SET time=time+1 WHERE seq=1",
	"DELETE FROM autonomous_attempt WHERE rowid=1",
	"DELETE FROM autonomous_owner",
	`UPDATE autonomous_head SET owner='new-owner'`,
	`CREATE TABLE substitute(x TEXT)`,
])("rejects corrupted prefix, ACK, metadata or ledger: %s", (q) => {
	const { store, open, due, sql } = fixture();
	commit(store, { type: "RESERVE", owner, now: due, revision: 1 });
	sql(q);
	expect(() => store.guard()).toThrow();
	expect(() => store.doubleSnapshot()).toThrow();
	expect(() => open({ owner: "other" })).toThrow("INVALID_JOURNAL");
});
function flatDay({ store, startAt }) {
	for (let i = 1; i <= 288; i++) {
		const now = startAt + i * 300000 + 60000;
		while (store.head().state.watchUntil - 60000 <= now) {
			const previous = store.head().state;
			const watchAt = previous.watchUntil - 60000;
			commit(store, {
				type: "WATCH",
				now: watchAt,
				watchUntil: watchAt + 300000,
			});
		}
		publish(store, now);
	}
}
it("requires a double read and two matching checkpoints bound to the exact FINISH receipt", () => {
	const session = fixture(),
		{ store } = session;
	flatDay(session);
	const now = store.head().state.lastAt;
	const head = commit(store, { type: "FINISH", owner, now });
	const event = {
		type: "RECONCILED",
		owner,
		verified: true,
		hash: head.state.bookHash,
		now,
	};
	const proof = {
		seq: head.seq,
		head: head.root,
		bookHash: head.state.bookHash,
		ackAt: now,
	};
	const payload = {
		early: proof,
		cold: proof,
		ackRoot: store.snapshot().ackRoot,
		closed: true,
	};
	expect(() => commit(store, event, payload)).toThrow("UNCERTAIN");
	store.doubleSnapshot();
	expect(() =>
		commit(store, event, { ...payload, ackRoot: digest("other") }),
	).toThrow();
	expect(() =>
		commit(store, event, { ...payload, cold: { ...proof, seq: head.seq - 1 } }),
	).toThrow();
	expect(() => commit(store, event, { ...payload, closed: false })).toThrow();
	expect(commit(store, event, payload).state.code).toBe("COMPLETE");
	const snapshot = store.doubleSnapshot();
	expect(validateAutonomousSnapshot(snapshot)).toBe(true);
	expect(snapshot.acks).toHaveLength(head.seq);
}, 120000);

it("pins the exact prior segment archive and root before continuous renewal", () => {
	const session = fixture("CONTINUOUS"),
		{ store } = session;
	flatDay(session);
	const snapshot = store.doubleSnapshot(),
		{ head } = snapshot;
	const event = {
		type: "RENEW",
		owner,
		now: head.state.lastAt + 1,
		leaseUntil: head.state.leaseUntil + day,
		reconciled: true,
		budget: true,
		hash: head.state.bookHash,
	};
	const payload = {
		seq: head.seq,
		root: head.root,
		bookHash: head.state.bookHash,
		archiveHash: digest(snapshot),
	};
	expect(() =>
		commit(store, event, { ...payload, archiveHash: digest("fake") }),
	).toThrow();
	expect(() =>
		commit(store, event, { ...payload, root: digest("fake") }),
	).toThrow();
	expect(commit(store, event, payload).state.segment).toBe(2);
	const next = store.doubleSnapshot();
	expect(validateAutonomousSnapshot(next)).toBe(true);
	expect(next.head.state.bookHash).toBe(head.state.bookHash);
}, 120000);

it("crosses UTC day after thousands of durable commits and refuses continuous renewal without reconciliation", () => {
	const session = fixture("CONTINUOUS"),
		{ store, file, open } = session;
	flatDay(session);
	const { state } = store.guard();
	expect(state.summary.decisions).toBe(1152);
	const result = commit(store, {
		type: "RENEW",
		owner,
		now: state.lastAt + 1,
		leaseUntil: state.leaseUntil + day,
		reconciled: false,
		budget: true,
		hash: state.bookHash,
	});
	expect(result.state.code).toBe("MISMATCH");
	const bytes = readFileSync(file);
	const reader = open({ readOnly: true });
	const snap = reader.doubleSnapshot();
	expect(snap.rows.length).toBeGreaterThan(2500);
	expect(readFileSync(file).equals(bytes)).toBe(true);
}, 120000);
