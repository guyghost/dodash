import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_EXPERIMENT,
	createPaperStopBridge,
	nextPaperStopBridgeSlot,
	ABC_EXPERIMENT_LOCAL_ID as runId,
} from "@dodash/models";
import { ExperimentStorage } from "../test/abc-experiment/storage.ts";

// No clock, transport or trading capability by default. Publications may invalidate
// a read in flight; its result must never be attached to the next revision.
export function createPaperStopFeed(productId) {
	const actor = createPaperStopBridge(productId).start();
	const state = () => actor.getSnapshot().context.bridge;
	const next = () => nextPaperStopBridgeSlot(state());
	let pending = null;
	function publish(event) {
		if (event.type !== "PUBLISH") throw Error("INVALID_PUBLICATION");
		const before = state();
		actor.send(event);
		const current = state();
		if (current.revision !== before.revision || current.status === "failed") {
			pending?.abort();
			pending = null;
		}
		return current.revision !== before.revision ? current.summary : null;
	}
	async function sample(slotAt, read) {
		if (
			pending ||
			slotAt === null ||
			slotAt !== next() ||
			state().status !== "open"
		)
			return "SKIPPED";
		const controller = new AbortController();
		pending = controller;
		const identity = {
			runId,
			arm: "C",
			productId,
			revision: state().revision,
			slotAt,
		};
		try {
			let response;
			try {
				const { signal } = controller;
				const cancelled = new Promise((resolve) => {
					signal.addEventListener("abort", () => resolve(null), { once: true });
				});
				response = await Promise.race([
					read({ productId, slotAt, signal }),
					cancelled,
				]);
			} catch {
				response = null;
			}
			if (controller.signal.aborted || pending !== controller)
				return "DISCARDED";
			actor.send(
				response
					? {
							type: "BOOK",
							...identity,
							raw: response.raw,
							sentAt: response.sentAt,
							receivedAt: response.receivedAt,
						}
					: { type: "MISS", ...identity },
			);
			return state().code;
		} finally {
			if (pending === controller) pending = null;
		}
	}
	function stop() {
		pending?.abort();
		pending = null;
		actor.send({ type: "HALT" });
		actor.stop();
	}
	// The injected reader supplies a frame for the requested slot (or a miss).
	// No timer here: never advance to a future revision on a quote alone.
	async function observeRevision(event, read) {
		const revision = state().revision;
		const summary = publish(event);
		if (revision === state().revision) return null;
		while (state().revision === event.revision && next() !== null) {
			const code = await sample(next(), read);
			if (code === "SKIPPED" || code === "DISCARDED") break;
		}
		return summary;
	}
	return { publish, sample, observeRevision, state, next, stop };
}

// An archive only proves trades and protections, not the instant at which they
// became observable. Never synthesize a quote or publication time from a close.
function project({ cursor, batches }, publications) {
	if (!cursor || cursor !== batches.length) throw Error("INVALID_HISTORY");
	const products = ABC_EXPERIMENT.products;
	const feeds = new Map(products.map((id) => [id, createPaperStopFeed(id)]));
	const closed = [],
		changes = [],
		open = [];
	try {
		for (const [i, { batch, rows }] of batches.entries()) {
			const revision = i + 1;
			for (const row of rows.C) {
				const feed = feeds.get(row.productId);
				const before = feed.state().position;
				const close = batch.series
					.find((s) => s.productId === row.productId)
					.candles.at(-1).close;
				const event = {
					type: "PUBLISH",
					runId,
					arm: "C",
					revision,
					row,
					close,
					publishedAt: null,
				};
				publications?.push(event);
				const summary = feed.publish(event);
				const current = feed.state();
				if (current.status === "failed" || current.revision !== revision)
					throw Error("INVALID_PUBLICATION");
				if (summary) closed.push(summary);
				const p = current.position;
				if (p && p.stop !== before?.stop)
					changes.push({
						productId: row.productId,
						revision,
						closeAt: row.closeAt,
						entryId: p.entryId,
						kind: before ? "STOP_CHANGED" : "OPENED",
						stop: p.stop,
					});
			}
		}
		for (const [productId, feed] of feeds) {
			const { position: p, revision } = feed.state();
			if (revision !== cursor) throw Error("INCOMPLETE_HISTORY");
			if (p)
				open.push({
					productId,
					entryId: p.entryId,
					enteredAt: p.enteredAt,
					side: p.side,
					entryPrice: p.entryPrice,
					quantity: p.quantity,
					stop: p.stop,
				});
		}
		return {
			scope: "LOCAL_SIMULATION",
			runId,
			arm: "C",
			cursor,
			coverage: "NO_PUBLICATION_TIMES",
			changes,
			closed,
			open,
			paperNet: closed.reduce((net, t) => net + t.paperNet, 0),
		};
	} finally {
		for (const feed of feeds.values()) feed.stop();
	}
}

export function readStopPublications(file) {
	const publications = [];
	const control = readHistory(file, publications);
	return control ? { control, publications } : null;
}
export function readPaperStopHistory(file) {
	return readHistory(file);
}
function readHistory(file, publications) {
	try {
		if (!file.endsWith(".sqlite") || !lstatSync(file).isFile()) return null;
		const db = new DatabaseSync(file, { readOnly: true });
		try {
			if (
				!db
					.prepare(
						"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='experiment_control'",
					)
					.get()
			)
				return null;
			const history = new ExperimentStorage(db).history(ABC_EXPERIMENT.count);
			return history ? project(history, publications) : null;
		} finally {
			db.close();
		}
	} catch {
		return null;
	}
}
if (import.meta.main) {
	const args = process.argv.slice(2);
	const report =
		args.length === 2 && args[0] === "report"
			? readPaperStopHistory(args[1])
			: null;
	console.log(JSON.stringify(report ?? { status: "INVALID_HISTORY" }));
	if (!report) process.exitCode = 1;
}
