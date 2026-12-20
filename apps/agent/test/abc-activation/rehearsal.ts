import type { DatabaseSync } from "node:sqlite";
import {
	ABC_PILOT,
	ABC_REHEARSAL_ID,
	type ActivationDossier,
	type ActivationSeal,
	createPaperAbcActivation,
	createPaperAbcWatch,
	pilotCandidate,
	type WatchEvidence,
} from "@dodash/models";
import { createWatchJournal } from "../../scripts/abc-watch-storage.mjs";
import {
	createActivationTables,
	readRehearsalControl,
	runActivationTick,
} from "./economy.js";
import { ActivationStorage } from "./storage.js";

/** Local-only: preloaded replies, no URL, scheduler, credentials or broker. */
export function createActivationRehearsal(
	db: DatabaseSync,
	now: () => number,
	read: () => ActivationDossier,
	restore?: ActivationSeal,
) {
	const storage = new ActivationStorage(db);
	createActivationTables(db);
	let replies: readonly unknown[] = [];
	const controller = createPaperAbcActivation(
		{
			now,
			read,
			initialize: storage.initialize.bind(storage),
			readControl: restore
				? (seal) => readRehearsalControl(db, seal)
				: storage.readControl.bind(storage),
			stop: () => storage.stop(),
			tick: (seal) => runActivationTick(db, now, replies, { seal }),
		},
		restore,
	);
	return {
		snapshot: controller.snapshot,
		send: controller.send,
		async tick(injected: readonly unknown[]) {
			if (controller.snapshot().state !== "waiting")
				return controller.send({ type: "TICK" });
			replies = structuredClone(injected);
			try {
				return await controller.send({ type: "TICK" });
			} finally {
				replies = [];
			}
		},
	};
}

// A single metadata-only snapshot on an independent, read-only connection.
export function readActivationWatch(
	db: DatabaseSync,
	seal: ActivationSeal,
): WatchEvidence {
	const rows = db
		.prepare(`SELECT c.cursor,c.state,c.stopped,b.arm,b.revision,last.revision AS last_revision,last.close_ms
 FROM activation_control c JOIN activation_once u ON u.id=c.id CROSS JOIN activation_books b
 LEFT JOIN (SELECT revision,close_ms FROM activation_batches ORDER BY revision DESC LIMIT 1) last ON 1
 WHERE c.id=1 AND c.run_id=? AND c.manifest=? AND c.dossier=? AND c.verified_at=? AND c.expires_at=? ORDER BY b.arm LIMIT 4`)
		.all(
			ABC_REHEARSAL_ID,
			pilotCandidate,
			seal.key,
			seal.verifiedAt,
			seal.expiresAt,
		);
	if (
		rows.length !== 3 ||
		!rows.every(
			(r, i) => r.arm === ["A", "B", "C"][i] && typeof r.revision === "number",
		)
	)
		return null;
	const { cursor, state, stopped, last_revision, close_ms } = rows[0]!;
	if (
		typeof cursor !== "number" ||
		(state !== "waiting" &&
			state !== "ended" &&
			state !== "failed" &&
			state !== "halted") ||
		(stopped !== 0 && stopped !== 1) ||
		last_revision !== (cursor === 0 ? null : cursor) ||
		(close_ms !== null && typeof close_ms !== "number")
	)
		return null;
	return {
		runId: ABC_REHEARSAL_ID,
		version: ABC_PILOT.version,
		control: { cursor, state, stopped: stopped === 1 },
		lastClose: close_ms,
		revisions: {
			A: Number(rows[0]!.revision),
			B: Number(rows[1]!.revision),
			C: Number(rows[2]!.revision),
		},
	};
}
export function createActivationWatch(
	reader: DatabaseSync,
	alerts: DatabaseSync,
	seal: ActivationSeal,
	now: () => number,
) {
	const expected = { ...seal };
	const journal = createWatchJournal(alerts, ABC_REHEARSAL_ID);
	const watch = createPaperAbcWatch({
		expectedRun: {
			runId: ABC_REHEARSAL_ID,
			version: ABC_PILOT.version,
			mode: ABC_PILOT.mode,
			private: true,
			approved: true,
		},
		now,
		read: () => readActivationWatch(reader, expected),
		journal,
	});
	return { ...watch, events: journal.events };
}
