import { DatabaseSync } from "node:sqlite";
import { STOP_DAY } from "@dodash/models";
import { autonomySource } from "./paper-stop-autonomy-source.mjs";
import { openAutonomyJournal } from "./paper-stop-autonomy-storage.mjs";
import { autonomyTransport } from "./paper-stop-autonomy-transport.mjs";
import { openDayJournal } from "./paper-stop-day-storage.mjs";

// Terminal pair from evidence-paper-stop-autonomy-2026-12-22.json, not just
// any two self-consistent journals with the same aggregate volumes.
const dayHead =
	"47ef2bb1a24ed8e857dfe5218704be3b24e3de58d53cab3e7a43d8629edc89a3";
const transportTip =
	"c1fc734697a2aef531ede38ef1a40c26cf64e7937471cfdbe1ef83ff29ac6ba1";

function readSteps(file, head) {
	const journal = openDayJournal(file, true);
	try {
		const snapshot = journal.snapshot();
		if (
			snapshot.head !== head ||
			snapshot.state.status !== "ended" ||
			snapshot.steps.length !== STOP_DAY.count
		)
			throw Error("INVALID_DAY");
		return snapshot.steps;
	} finally {
		journal.close();
	}
}
function nominalEvents(plan, missing) {
	const events = plan.flatMap((attempt, index) => [
		{ type: "RESERVE", index, now: attempt.sendAt },
		autonomyTransport(attempt, index, missing),
	]);
	// P2.1g drains replies before new sends at equality, then by plan index.
	events.sort(
		(a, b) =>
			a.now - b.now ||
			(a.type === b.type ? a.index - b.index : a.type === "RESULT" ? -1 : 1),
	);
	events.unshift({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
	events.push({ type: "FINISH", now: events.at(-1).now });
	return events;
}
function readResults(file, journal, plan, missing) {
	const { head, seq, state } = journal.snapshot();
	if (
		head !== transportTip ||
		seq !== 2 * plan.length + 2 ||
		state.status !== "ended" ||
		state.cursor !== plan.length ||
		state.inFlight.length
	)
		throw Error("INVALID_TRANSPORT");
	const expected = nominalEvents(plan, missing);
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		// The journal verifies the chain but deliberately exposes no raw events.
		// Pin the SQL view to that same tip and recheck the first handle's file
		// identity/data_version before releasing this read transaction.
		db.exec("PRAGMA trusted_schema=OFF; BEGIN");
		const tip = db
			.prepare("SELECT seq,head,state FROM autonomy_control WHERE id=1")
			.get();
		if (
			tip?.head !== head ||
			tip.seq !== seq ||
			tip.state !== JSON.stringify(state)
		)
			throw Error("INVALID_TRANSPORT");
		const results = [];
		let count = 0;
		for (const row of db
			.prepare("SELECT seq,event,head FROM autonomy_log ORDER BY seq")
			.iterate()) {
			if (
				row.seq !== count + 1 ||
				row.event !== JSON.stringify(expected[count]) ||
				(row.seq === seq && row.head !== head)
			)
				throw Error("INVALID_TRACE");
			const { type, index, now, outcome } = JSON.parse(row.event);
			if (type === "RESULT") results.push({ index, now, outcome });
			count++;
		}
		if (
			count !== seq ||
			results.length !== plan.length ||
			journal.snapshot().head !== head
		)
			throw Error("INVALID_TRACE");
		return results;
	} finally {
		db.close();
	}
}
export async function publicationSource(dayFile, transportFile) {
	const { head, plan, missing, cancelled } = await autonomySource(dayFile);
	if (head !== dayHead || plan.length !== 2600 || plan[missing]?.kind !== "L2")
		throw Error("INVALID_WITNESS");
	const steps = readSteps(dayFile, head);
	const journal = openAutonomyJournal(transportFile, plan, head, true);
	try {
		const results = readResults(transportFile, journal, plan, missing);
		return { steps, plan, results, head, tip: transportTip, cancelled };
	} finally {
		journal.close();
	}
}
