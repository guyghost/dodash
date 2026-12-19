import {
	ABC_HOLDOUT,
	BREAKOUT_HOLDOUT,
	type PaperHoldoutControl,
	type PaperHoldoutStudy,
	paperAbcFixture,
	paperAbcParallelMachine,
	runPaperHoldoutSchedule,
} from "@dodash/models";
import { createActor } from "xstate";
import { openJournal, type Storage } from "./journal.js";

function check(ok: boolean, code: string) {
	if (!ok) throw Error(code);
}
async function calendar(study: PaperHoldoutStudy, end: number) {
	let attempts = 0,
		reads = 0,
		written = false;
	const blank: PaperHoldoutControl = { state: "WAITING", sha256: null };
	async function tick(now: number, control = blank) {
		return runPaperHoldoutSchedule(
			{ event: "TICK", study, control },
			{
				now: () => now,
				inspect: async () => {
					reads++;
					return written
						? { type: "ARCHIVE_VALID", sha256: "a".repeat(64) }
						: { type: "ARCHIVE_ABSENT" };
				},
				capture: async () => {
					if (++attempts === 1) return "SOURCE_UNAVAILABLE";
					written = true;
					return "CAPTURE_WRITTEN";
				},
			},
		);
	}
	check(
		(await tick(end - 1)).code === "WAITING" && reads === 0 && attempts === 0,
		"EARLY",
	);
	check(
		(await tick(end + 16 * 3600000)).code === "EXPIRED" && attempts === 0,
		"LATE",
	);
	const unavailable = await tick(end);
	check(unavailable.code === "SOURCE_UNAVAILABLE", "RETRY");
	const good = await tick(end + 300000, unavailable.control);
	check(
		good.code === "COMPLETE" && good.control.sha256 === "a".repeat(64),
		"VERIFY",
	);
	check(
		(await tick(end + 600000, good.control)).code === "COMPLETE" &&
			attempts === 2,
		"DUPLICATE",
	);
	return { study, attempts, archives: 1 };
}
export function calendars() {
	return Promise.all([
		calendar("BREAKOUT", BREAKOUT_HOLDOUT.endAt),
		calendar("ABC", ABC_HOLDOUT.endAt),
	]);
}

export function verifySqlite(db: Storage) {
	const { preflight, batch, next } = paperAbcFixture();
	const store = openJournal(db, preflight);
	const prior = store.read();
	const actor = createActor(paperAbcParallelMachine).start();
	try {
		actor.send({ type: "BEGIN_LOCAL_SIMULATION" });
		actor.send({ type: "PREFLIGHT_OK", preflight, cursor: prior.cursor });
		check(actor.getSnapshot().matches("waiting"), "PREFLIGHT");
		for (const sample of [batch, next]) {
			if (sample.snapshot.close <= prior.cursor.close) continue;
			actor.send({ type: "BATCH_RECEIVED", snapshot: sample.snapshot });
			for (const receipt of sample.receipts) {
				actor.send({ type: "BATCH_READY" });
				check(actor.getSnapshot().matches("applying"), "BARRIER");
				actor.send({ type: "ARM_STAGED", receipt });
			}
			actor.send({ type: "BATCH_READY" });
			const pending = actor.getSnapshot().context.batch;
			if (!pending || !actor.getSnapshot().matches("committing"))
				throw Error("NOT_READY");
			// Simulate a crash after the final SQL write but before transaction commit.
			const crash = new Error("INTERRUPTED");
			const interrupted = openJournal(
				{
					sql: db.sql,
					transactionSync: (fn) =>
						db.transactionSync(() => {
							fn();
							throw crash;
						}),
				},
				preflight,
			);
			try {
				interrupted.commit(pending);
				throw Error("NOT_INTERRUPTED");
			} catch (error) {
				if (error !== crash) throw error;
			}
			check(
				JSON.stringify(store.read().cursor) ===
					JSON.stringify(pending.previous),
				"ROLLBACK",
			);
			store.commit(pending);
			actor.send({ type: "COMMIT_UNKNOWN" });
			const recovered = openJournal(db, preflight).read();
			actor.send({
				type: "RECOVER",
				proof: "PRESENT",
				cursor: recovered.cursor,
			});
			check(actor.getSnapshot().matches("waiting"), "RECOVERY");
		}
		actor.send({ type: "BATCH_RECEIVED", snapshot: next.snapshot });
		check(actor.getSnapshot().matches("waiting"), "DUPLICATE");
		const { rows, cursor } = store.read();
		check(
			rows.length === 2 &&
				rows[0]?.batch === JSON.stringify(batch) &&
				rows[1]?.batch === JSON.stringify(next) &&
				cursor.revisions.A === 2,
			"JOURNAL",
		);
		return {
			previousBatches: prior.rows.length,
			batches: rows.length,
			decisions: rows.length * 12,
			arms: 3,
		};
	} finally {
		actor.stop();
	}
}
