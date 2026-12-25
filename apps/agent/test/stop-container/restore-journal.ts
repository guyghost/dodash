import {
	createPaperStopRestore,
	type PaperStopRestoreEvent as Event,
	initialPaperStopRestore,
	resolvePaperStopRestore,
	STOP_RESTORE_SNAPSHOTS,
	type PaperStopRestoreState as State,
} from "@dodash/models";
import { bounded } from "./container-runtime.js";
import type { RestoreTrace } from "./restore-transfer.js";

const log = (data: unknown) => console.log(JSON.stringify(data));
export async function verify(
	snapshot: unknown,
	revision: 12 | 13,
	trace: RestoreTrace,
) {
	trace.mark("SIZE");
	const expected = STOP_RESTORE_SNAPSHOTS[revision];
	if (typeof snapshot !== "string" || snapshot.length > 1048576)
		throw Error("INVALID_SNAPSHOT");
	const bytes = new TextEncoder().encode(snapshot);
	if (bytes.length !== expected.snapshotBytes) throw Error("INVALID_SIZE");
	trace.mark("HASH", { bytes: bytes.length });
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	if (
		Array.from(new Uint8Array(digest), (n) =>
			n.toString(16).padStart(2, "0"),
		).join("") !== expected.snapshotHash
	)
		throw Error("INVALID_HASH");
	return snapshot;
}
export function journal(storage: DurableObjectStorage, trace: RestoreTrace) {
	trace.mark("REPLAY");
	const { sql } = storage;
	sql.exec(
		"CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY,event TEXT NOT NULL,control TEXT NOT NULL) STRICT",
	);
	sql.exec(
		"CREATE TABLE IF NOT EXISTS checkpoint(revision INTEGER PRIMARY KEY CHECK(revision IN (12,13)),snapshot TEXT NOT NULL) STRICT",
	);
	let initialAt: number | null = null;
	let stopped: State | null = null;
	let state = initialPaperStopRestore(),
		seq = 0;
	for (const row of sql
		.exec<{ seq: number; event: string; control: string }>(
			"SELECT seq,event,control FROM journal ORDER BY seq LIMIT 9",
		)
		.toArray()) {
		if (row.seq !== ++seq || seq > 8) throw Error("INVALID_SEQUENCE");
		const event: Event = JSON.parse(row.event);
		if (seq === 1 && event.type === "RESERVE_12") initialAt = event.now;
		state = resolvePaperStopRestore(state, event);
		if (event.type === "STOPPED_12" && state.status === "offline")
			stopped = state;
		if (JSON.stringify(state) !== row.control) throw Error("INVALID_JOURNAL");
	}
	const actor = createPaperStopRestore(state).start();
	function current(): State {
		const row = sql
			.exec<{ control: string }>(
				"SELECT control FROM journal ORDER BY seq DESC LIMIT 1",
			)
			.toArray()[0];
		if ((row?.control ?? null) !== (seq ? JSON.stringify(state) : null))
			throw Error("CONFLICT");
		return row ? JSON.parse(row.control) : initialPaperStopRestore();
	}
	async function append(
		type: Event["type"],
		proof?: unknown,
		snapshot?: string,
	) {
		const event: Event = { type, now: Date.now(), proof };
		trace.mark("SQL");
		storage.transactionSync(() => {
			current();
			actor.send(event);
			const next = actor.getSnapshot().context.control;
			if (next === state || actor.getSnapshot().status === "error")
				throw Error("INVALID_SEQUENCE");
			if (
				snapshot !== undefined &&
				(next.status === "saved" || next.status === "restored")
			)
				sql.exec("INSERT INTO checkpoint VALUES(?,?)", next.revision, snapshot);
			// Persist only the validated proof, never the untrusted envelope.
			const saved =
				next.status === "saved"
					? next.first
					: next.status === "restored"
						? next.second
						: undefined;
			sql.exec(
				"INSERT INTO journal VALUES(?,?,?)",
				seq + 1,
				JSON.stringify({ ...event, proof: saved }),
				JSON.stringify(next),
			);
		});
		seq++;
		state = actor.getSnapshot().context.control;
		if (state.code === "INVALID_PROOF") {
			trace.mark("PROOF");
			trace.fault();
		}
		trace.mark("SYNC");
		await bounded(8000, () => storage.sync());
		if (state.status === "failed") throw Error("FAILED");
	}
	function protection(revision: 12 | 13) {
		const latest = current();
		if (latest.revision !== revision) throw Error("INVALID_REVISION");
		log({
			event: "PROTECTION",
			revision,
			positions: (revision === 12 ? latest.first : latest.second)?.positions,
		});
	}
	return {
		stopped,
		initialAt,
		append,
		current,
		protection,
		close: () => actor.stop(),
		async load(revision: 12 | 13 = 12) {
			trace.mark("RELOAD");
			return verify(
				sql
					.exec<{ snapshot: string }>(
						"SELECT snapshot FROM checkpoint WHERE revision=?",
						revision,
					)
					.one().snapshot,
				revision,
				trace,
			);
		},
	};
}
