import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { STOP_DELIVERY as plan } from "@dodash/models";
import { deliverStopBatch } from "./delivery.mjs";
import {
	createDeliveryJournal,
	openDeliveryJournal,
} from "./delivery-storage.mjs";
import { computeDeliveryStep, deliveryBatches } from "./economy.mjs";
import { bundle } from "./workerd-relay.mjs";

const require = createRequire(import.meta.url);
const { Miniflare } = require(
	require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
);
const expected =
	"c613931b1e81825244b966a6e53930896cf33438989a0a8b6355a99e72f2f32e";
const directory = process.env.STOP_DELIVERY_BUNDLE
	? pathToFileURL(`${process.env.STOP_DELIVERY_BUNDLE}/`)
	: undefined;
export function verifiedRelayConfig() {
	const { config, sha256 } = bundle(directory);
	assert.equal(sha256, expected);
	return { config, sha256 };
}
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const file = (root) => join(root, "delivery.sqlite");
const plain = (value) => JSON.parse(JSON.stringify(value));

// A fresh Node process and workerd instance for each phase. Only the two
// SQLite stores survive. Never pass the in-memory book between processes.
async function phase(root, index) {
	const { config } = verifiedRelayConfig();
	const batches = deliveryBatches();
	const computed = [],
		writes = [],
		receipts = [];
	const mf = new Miniflare({
		resourcePersistencePath: join(root, "objects"),
		workers: [{ config }],
	});
	let journal;
	try {
		const ns = await mf.getDurableObjectNamespace("STOP_CLOUD");
		const stub = (id) => ns.get(ns.idFromName(id));
		const transport = {
			snapshot: async (id) => plain(await stub(id).snapshot()),
			append: async (id, seq, event) => {
				const result = plain(await stub(id).append(seq, event));
				writes.push([event.revision, id]);
				if (index === 1 && event.revision === 12 && id === "SOL-USD")
					throw Error("ACK_LOST");
				return result;
			},
		};
		journal =
			index === 0
				? createDeliveryJournal(file(root), plan.firstClose)
				: openDeliveryJournal(file(root));
		const first = journal.snapshot();
		assert.deepEqual(
			[first.state.status, first.state.revision, first.state.confirmed],
			[
				["ready", 0, 0],
				["pending", 11, 0],
				["pending", 12, 2],
			][index],
		);
		if (index === 1)
			assert.ok(first.steps.at(-1).book.pockets["SOL-USD"].pending);
		if (index === 2)
			assert.ok(first.steps.at(-1).book.pockets["SOL-USD"].protection);
		const deliver = async () =>
			receipts.push(await deliverStopBatch(journal, transport));
		if (first.state.status === "pending") await deliver();
		for (let i = first.state.revision; i < batches.length; i++) {
			const { steps, state } = journal.snapshot();
			assert.equal(state.status, "ready");
			const step = await computeDeliveryStep(
				steps.at(-1)?.book ?? null,
				batches[i],
			);
			computed.push(step.book.revision);
			const committed = journal.commit(step);
			if (index === 0 && committed.revision === 11) break; // local outbox committed, nothing sent yet
			if (index === 1 && committed.revision === 12) {
				await assert.rejects(deliver, /ACK_LOST/);
				break;
			}
			if (committed.status === "pending") await deliver();
		}
		const { state, steps } = journal.snapshot();
		assert.deepEqual(
			[state.status, state.revision, state.confirmed],
			[
				["pending", 11, 0],
				["pending", 12, 2],
				["ended", 13, 4],
			][index],
		);
		const remote = {};
		for (const product of plan.products) {
			const snap = await transport.snapshot(product);
			remote[product] = snap.seq;
			assert.equal(
				snap.seq,
				index === 0 ? 1 : index === 1 ? (product === "XRP-USD" ? 2 : 3) : 4,
			);
		}
		if (index === 2) {
			// A different local prefix must not overwrite an advanced remote product.
			const other = createDeliveryJournal(
				join(root, "divergent.sqlite"),
				plan.firstClose,
			);
			try {
				for (const step of steps.slice(0, plan.firstDelivery))
					other.commit(step);
				const before = writes.length;
				await assert.rejects(
					deliverStopBatch(other, transport),
					/REMOTE_DIVERGENCE/,
				);
				assert.equal(other.snapshot().state.status, "failed");
				assert.equal(writes.length, before);
			} finally {
				other.close();
			}
		}
		return {
			computed,
			writes,
			receipts,
			remote,
			revision: state.revision,
			confirmed: state.confirmed,
			status: state.status,
		};
	} finally {
		journal?.close();
		await mf.dispose();
	}
}
function runPhase(root, index) {
	return new Promise((resolve, reject) => {
		const child = fork(new URL(import.meta.url), [], { execArgv: [] });
		let result;
		child.once("error", reject);
		child.once("message", (value) => {
			result = value;
		});
		child.once("exit", (code) => {
			if (code === 0 && result) resolve(result);
			else reject(Error(`PHASE_${index}_FAILED`));
		});
		child.send({ root, index });
	});
}
async function verifyDelivery() {
	assert.equal(process.versions.node.split(".")[0], "22");
	verifiedRelayConfig();
	const root = mkdtempSync(join(tmpdir(), "paper-delivery-"));
	try {
		const phases = [];
		for (let i = 0; i < 3; i++) phases.push(await runPhase(root, i));
		const journal = openDeliveryJournal(file(root));
		let persisted;
		try {
			persisted = journal.snapshot();
		} finally {
			journal.close();
		}
		const { state, steps } = persisted;
		assert.equal(state.status, "ended");
		assert.deepEqual(
			phases.flatMap((p) => p.computed),
			steps.map((s) => s.book.revision),
		);
		assert.deepEqual(
			phases.flatMap((p) => p.writes),
			steps.flatMap((s) =>
				s.publications.map((p) => [p.revision, p.productId]),
			),
		);
		assert.equal(
			phases.flatMap((p) => p.receipts).reduce((n, r) => n + r.reconciled, 0),
			1,
		);
		let previous = null,
			head = null;
		const results = [];
		for (const [i, batch] of deliveryBatches().entries()) {
			const step = await computeDeliveryStep(previous, batch);
			assert.deepEqual(step, steps[i]);
			previous = step.book;
			head = digest([head, step]);
			results.push({
				revision: previous.revision,
				bookSha256: digest(previous),
				operations: step.operations.map((o) => [o.product, o.kind]),
				protected: step.publications
					.filter((p) => p.position)
					.map((p) => p.productId),
			});
		}
		assert.equal(state.head, head);
		assert.equal(steps.length, plan.count);
		assert.equal(
			steps[11].operations.filter(
				(o) => o.product === "SOL-USD" && o.kind === "SETTLEMENT",
			).length,
			1,
		);
		return {
			scope: "LOCAL_NODE_WORKERD_DELIVERY",
			node: process.version,
			bundleSha256: expected,
			head,
			phases,
			results,
			divergenceRejected: true,
		};
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	if (process.send)
		process.once("message", async ({ root, index }) => {
			try {
				process.send(await phase(root, index));
			} finally {
				process.disconnect();
			}
		});
	else console.log(JSON.stringify(await verifyDelivery(), null, 2));
}
