import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialPaperStopCloud,
	resolvePaperStopCloud,
	STOP_DELIVERY,
} from "@dodash/models";

import { replayFeedPrefix } from "./feed-prefix.mjs";

// Only the rehearsal writer may produce events in these four isolated journals.
// Derive the entire expected snapshot, never trust a cursor or a successful RPC alone.
function prefix(steps, index) {
	const productId = STOP_DELIVERY.products[index];
	let after = {
			seq: 0,
			state: initialPaperStopCloud(`LOCAL-STOP-${productId}`, productId),
		},
		before;
	for (const step of steps) {
		if (!step.publications.length) continue;
		const publication = step.publications[index];
		before = after;
		const state = resolvePaperStopCloud(before.state, publication);
		if (
			!["watching", "flat"].includes(state.status) ||
			state.relay.revision !== step.book.revision
		)
			throw Error("INVALID_PROJECTION");
		after = { seq: before.seq + 1, state };
	}
	return {
		productId,
		before,
		after,
		publication: steps.at(-1).publications[index],
	};
}
function divergent(journal) {
	journal.fail();
	throw Error("REMOTE_DIVERGENCE");
}
function current(journal, expected) {
	const { state } = journal.snapshot();
	if (!same(state, expected)) throw Error("LOCAL_CONFLICT");
}
// Transport exceptions deliberately leave a pending outbox. Only an explicit
// new call may reconcile a response lost after the remote transaction.
export async function deliverStopBatch(journal, transport, readings) {
	const { state: initial, steps } = journal.snapshot();
	if (initial.status !== "pending") throw Error("NOT_PENDING");
	let batch;
	try {
		batch = readings
			? replayFeedPrefix(steps, readings.snapshot(), true)
			: STOP_DELIVERY.products.map((_, i) => prefix(steps, i));
	} catch (error) {
		journal.fail();
		throw error;
	}
	let state = initial,
		appended = 0,
		reconciled = 0;
	// Check even the already acknowledged products before writing any suffix.
	for (const [i, p] of batch.entries()) {
		const seen = await transport.snapshot(p.productId);
		current(journal, state);
		const valid =
			i < state.confirmed
				? same(seen, p.after)
				: same(seen, p.before) ||
					(i === state.confirmed && same(seen, p.after));
		if (!valid) divergent(journal);
	}
	for (const p of batch.slice(state.confirmed)) {
		const { productId, before, after, publication } = p;
		const seen = await transport.snapshot(productId);
		current(journal, state);
		if (same(seen, before)) {
			const receipt = await transport.append(
				productId,
				after.seq,
				structuredClone(publication),
			);
			current(journal, state);
			if (!same(receipt, after)) divergent(journal);
			appended++;
		} else if (same(seen, after)) reconciled++;
		else divergent(journal);
		const digest = createHash("sha256")
			.update(JSON.stringify(publication))
			.digest("hex");
		state = journal.ack({
			type: "ACK",
			revision: state.revision,
			productId,
			digest,
			// Economic ACKs count publications, RPC sequences also count reads.
			seq: state.revision - STOP_DELIVERY.firstDelivery + 1,
		});
		if (!["pending", "ready", "ended"].includes(state.status))
			throw Error("ACK_REFUSED");
	}
	if (
		!["ready", "ended"].includes(state.status) ||
		state.confirmed !== batch.length
	)
		throw Error("INCOMPLETE");
	return { revision: state.revision, appended, reconciled };
}
