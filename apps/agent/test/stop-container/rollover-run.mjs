import assert from "node:assert/strict";
import { ABC_PROTOCOL, createStopRolloverActor } from "@dodash/models";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import {
	advanceRollover,
	rolloverInputs,
	verifyRollover,
} from "./rollover-step.mjs";
import { openStopRollover } from "./rollover-store.mjs";
import { settlementIds } from "./settlement-engine.mjs";
import { openStopSettlement } from "./settlement-store.mjs";

function sources(path) {
	const db = openStopSettlement(path, { readOnly: true });
	try {
		return settlementIds.map((id) => {
			const record = db.read(id);
			assert.equal(record?.id, id, "INVALID_SOURCE");
			return record;
		});
	} finally {
		db.close();
	}
}
async function branch(source, store, end, expected) {
	const { id, state, snapshot } = source;
	const actor = createStopRolloverActor().start();
	const current = () => actor.getSnapshot().context.control;
	function send(event, status) {
		actor.send(event);
		assert.equal(current().status, status, current().code);
	}
	try {
		send(
			{
				type: "SOURCE_VERIFIED",
				id,
				source: state,
				hash: snapshotDigest(snapshot),
			},
			id === "shallow" ? "halted" : "ready",
		);
		const saved = store.readAll(id);
		if (id === "shallow") {
			assert.equal(saved.length, 0);
			return current();
		}
		let previous = JSON.parse(snapshot);
		function request() {
			const step = {
				parent: current().hash,
				revision: current().revision + 1,
				closeAt: current().closeAt + ABC_PROTOCOL.intervalMs,
			};
			send({ type: "STEP_REQUESTED", ...step }, "advancing");
			return step;
		}
		function commit(record, step, write) {
			const { hash, revision } = record;
			assert.equal(record.id, id);
			assert.equal(record.parent, step.parent);
			assert.equal(revision, step.revision);
			const { next, pockets } = verifyRollover(previous, record);
			send({ type: "STEP_VERIFIED", ...step, hash, pockets }, "saving");
			if (write) assert.equal(store.append(record), "APPLIED");
			send(
				{ type: "SAVED", revision, hash },
				revision === (id === "both" ? 445 : 17) ? "ended" : "ready",
			);
			previous = next;
		}
		for (const row of saved) commit(row, request(), false);
		if (expected) {
			assert.deepEqual(current(), expected, "INVALID_JOURNAL");
			send(
				{
					type: "RESTORE",
					id,
					revision: expected.revision,
					hash: expected.hash,
				},
				"ready",
			);
		} else assert.equal(saved.length, 0, "INVALID_JOURNAL");
		assert.ok(end > previous.revision && end <= (id === "both" ? 445 : 17));
		for await (const inputs of rolloverInputs(previous, end)) {
			const step = request();
			const record = await advanceRollover(
				source,
				previous,
				inputs,
				step.parent,
			);
			commit(record, step, true);
		}
		assert.equal(current().revision, end);
		return current();
	} catch (error) {
		actor.send({ type: "FAIL" });
		throw error;
	} finally {
		actor.stop();
	}
}
export async function rolloverSegment(path, file, end, expected = null) {
	assert.ok(Number.isInteger(end) && end >= 17 && end <= 445);
	const rows = sources(path),
		store = openStopRollover(file),
		results = {};
	try {
		for (const row of rows) {
			if (expected && row.id !== "both") continue;
			results[row.id] = await branch(
				row,
				store,
				row.id === "both" ? end : 17,
				expected,
			);
		}
		return results;
	} finally {
		store.close();
	}
}
