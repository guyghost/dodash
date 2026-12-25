import assert from "node:assert/strict";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { depthObservations, depthTrials } from "./depth-fixture.mjs";
import { depthStep } from "./depth-step.mjs";
import { openDepthStore } from "./depth-store.mjs";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { readSettlementSource } from "./settlement-source.mjs";

const digest = (value) => snapshotDigest(JSON.stringify(value));
const sum = (values) => Object.values(values).reduce((a, b) => a + b, 0);
async function price(store, raw15, id, settleDepthEvents) {
	const events = depthObservations(raw15, id);
	for (const [seq, event] of events.entries())
		assert.equal(store.append(id, seq, event), "APPLIED");
	const result = await settleDepthEvents(raw15, events);
	assert.equal(
		store.append(id, events.length, result.event, result.book),
		"APPLIED",
	);
}
async function recover(store, raw15, id, settleDepthEvents) {
	const record = store.read(id);
	const { state, events, payloads, seq } = record;
	const prefix = events.slice(0, -1);
	assert.deepEqual(prefix, depthObservations(raw15, id));
	assert.ok(payloads.slice(0, -1).every((p) => p === null));
	const proof = await settleDepthEvents(raw15, prefix);
	assert.deepEqual(
		[events.at(-1), payloads.at(-1), state],
		[proof.event, proof.book, proof.state],
	);
	assert.equal(store.append(id, seq - 1, proof.event, proof.book), "DUPLICATE");
	return record;
}
async function advance(store, raw15, id, record) {
	const { seq, events, payloads, state } = record;
	const settled = payloads.at(-1);
	if (state.status === "halted") return [];
	assert.equal(state.status, "ready");
	assert.equal(store.append(id, seq, { type: "ADVANCE" }), "APPLIED");
	const proof = state.fills.length ? { raw15, events } : null;
	const first = await depthStep(events[0].book, settled, proof, id);
	assert.equal(
		store.append(
			id,
			seq + 1,
			{ type: "STEP_VERIFIED", book: first.book },
			first,
		),
		"APPLIED",
	);
	const next = await depthStep(first.book, first.book, null, id);
	assert.equal(
		store.append(id, seq + 2, { type: "NEXT_VERIFIED", book: next.book }, next),
		"APPLIED",
	);
	return [first, next];
}
function summary(record, verified) {
	const { events, payloads, state } = record;
	const settlement = events.findIndex((e) => e.type === "SETTLED");
	const settled = payloads[settlement];
	const results = payloads.slice(settlement + 1).filter(Boolean);
	assert.deepEqual(results, verified);
	assert.equal(state.status, results.length ? "ended" : "halted");
	const fills = events[settlement].fills.toSorted((a, b) =>
		a.productId.localeCompare(b.productId),
	);
	return {
		status: state.status,
		code: state.code,
		observations: events.filter((e) => e.type === "BOOK").length,
		fills,
		settledEquity: sum(settled.equity),
		settledExposure: sum(settled.exposure),
		finalHash: digest(results.at(-1)?.book ?? settled),
		steps: results.map(({ book, operations }) => ({
			revision: book.revision,
			equity: sum(book.equity),
			exposure: sum(book.exposure),
			operations: operations.map((o) => [o.product, o.kind]),
		})),
	};
}
export async function depthSegment(source, file, phase) {
	assert.ok(["direct", "settle", "resume"].includes(phase));
	const { raw15 } = readSettlementSource(source);
	await loadShadowEngine();
	const { settleDepthEvents } = await import(
		"../../../../packages/backtest/src/depth-settlement.ts"
	);
	const store = openDepthStore(file, phase !== "resume");
	const result = {};
	try {
		if (phase !== "resume")
			for (const id of depthTrials)
				await price(store, raw15, id, settleDepthEvents);
		if (phase !== "settle") {
			const records = new Map();
			// No admissions before the full settlement journal has been checked.
			for (const id of depthTrials)
				records.set(id, await recover(store, raw15, id, settleDepthEvents));
			for (const [id, record] of records) {
				const steps = await advance(store, raw15, id, record);
				result[id] = summary(store.read(id), steps);
			}
		}
	} finally {
		store.close();
	}
	return result;
}
