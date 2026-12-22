import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	nextPaperStopFeedSlot,
	STOP_DELIVERY as plan,
	resolvePaperStopFeed,
} from "@dodash/models";
import { deliverStopBatch } from "./delivery.mjs";
import {
	createDeliveryJournal,
	openDeliveryJournal,
} from "./delivery-storage.mjs";
import { computeDeliveryStep, deliveryBatches } from "./economy.mjs";
import { observeFeedSlot, restoreFeed } from "./feed.mjs";
import { replayStopFeedArchive } from "./feed-archive.mjs";
import { summarizeFeed } from "./feed-metrics.mjs";
import { createFeedJournal, openFeedJournal } from "./feed-storage.mjs";
import { verifiedRelayConfig } from "./workerd-delivery.mjs";

const require = createRequire(import.meta.url);
const { Miniflare } = require(
	require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
);
const reference =
	"083d0c05f6284732cc71d39c7d63e2fff8c8d79f2f540ce1f3f31d0c333701aa";
const plain = (v) => JSON.parse(JSON.stringify(v));

// Defined relative to the published stop only. The reader has no access to the exit.
function injectedBook(scenario, relay, slotAt, requests) {
	const offset = slotAt - relay.publishedAt;
	const gap =
		scenario === "NO_CONTACT" || offset === 0
			? 0.25
			: offset === 5000
				? -0.5
				: -0.1;
	const bid = relay.position.stop + gap;
	const level = (price, size) => ({
		px: price.toFixed(4),
		sz: String(size),
		n: 1,
	});
	let now = slotAt + 10;
	return {
		now: () => now,
		request: async (_url, { body }) => {
			assert.deepEqual(JSON.parse(body), { type: "l2Book", coin: "SOL" });
			requests.push(slotAt);
			now = slotAt + 150;
			return Response.json({
				coin: "SOL",
				time: slotAt + 50,
				levels: [[level(bid, 2), level(bid - 0.02, 6)], [level(bid + 0.01, 8)]],
			});
		},
	};
}
async function scenarioRun(scenario, steps) {
	const root = mkdtempSync(join(tmpdir(), "paper-feed-"));
	const book = join(root, "book.sqlite"),
		events = join(root, "feed.sqlite");
	const requests = [],
		publications = [];
	let mf, journal, readings, transport;
	async function start(resume) {
		journal = resume
			? openDeliveryJournal(book)
			: createDeliveryJournal(book, plan.firstClose);
		readings = resume ? openFeedJournal(events) : createFeedJournal(events);
		const { config } = verifiedRelayConfig();
		mf = new Miniflare({
			resourcePersistencePath: join(root, "objects"),
			workers: [{ config }],
		});
		const ns = await mf.getDurableObjectNamespace("STOP_CLOUD");
		const stub = (id) => ns.get(ns.idFromName(id));
		transport = {
			snapshot: async (id) => plain(await stub(id).snapshot()),
			append: async (id, seq, event) => {
				const receipt = plain(await stub(id).append(seq, event));
				if (event.type === "PUBLISH") publications.push([event.revision, id]);
				return receipt;
			},
		};
	}
	async function close() {
		journal?.close();
		readings?.close();
		await mf?.dispose();
		journal = readings = mf = null;
	}
	try {
		await start(false);
		for (const step of steps) {
			const committed = journal.commit(step);
			if (committed.status !== "pending") continue;
			if (committed.revision === 13) {
				// Simulate a lost publication response after all observation writes.
				await assert.rejects(
					deliverStopBatch(
						journal,
						{
							...transport,
							append: async (id, seq, event) => {
								const receipt = await transport.append(id, seq, event);
								if (id === "SOL-USD") throw Error("ACK_LOST");
								return receipt;
							},
						},
						readings,
					),
					/ACK_LOST/,
				);
				assert.equal(journal.snapshot().state.confirmed, 2);
				assert.deepEqual(await deliverStopBatch(journal, transport, readings), {
					revision: 13,
					appended: 1,
					reconciled: 1,
				});
			} else await deliverStopBatch(journal, transport, readings);
			let feeds = await restoreFeed(journal, readings, transport);
			for (let feed of feeds) {
				let slotAt = nextPaperStopFeedSlot(feed);
				while (slotAt !== null) {
					assert.equal(feed.productId, "SOL-USD");
					assert.equal(committed.revision, 12);
					feed = await observeFeedSlot(
						journal,
						readings,
						transport,
						feed,
						injectedBook(scenario, feed.cloud.relay, slotAt, requests),
					);
					assert.equal(feed.status, "ready");
					if (requests.length === 2) {
						const prior = feed;
						await close();
						await start(true);
						feeds = await restoreFeed(journal, readings, transport);
						feed = feeds.find((f) => f.productId === prior.productId);
						assert.deepEqual(feed, prior);
					}
					slotAt = nextPaperStopFeedSlot(feed);
				}
			}
		}
		const persisted = journal.snapshot();
		assert.equal(persisted.state.status, "ended");
		assert.equal(persisted.state.head, reference);
		assert.deepEqual(persisted.steps, steps);
		assert.deepEqual(
			publications,
			[10, 11, 12, 13].flatMap((n) => plan.products.map((id) => [n, id])),
		);
		const feeds = await restoreFeed(journal, readings, transport);
		for (const f of feeds)
			assert.equal(resolvePaperStopFeed(f, { type: "END" }).status, "ended");
		const sol = feeds.find((f) => f.productId === "SOL-USD");
		const [closed] = sol.cloud.closed;
		const rows = readings.snapshot();
		assert.deepEqual(
			rows.filter((r) => r.event.type === "RESERVE").map((r) => r.event.slotAt),
			requests,
		);
		assert.deepEqual(
			rows.filter((r) => r.event.type === "BOOK").map((r) => r.event.slotAt),
			requests,
		);
		assert.equal(new Set(requests).size, requests.length);
		assert.equal(closed.attempts, requests.length);
		assert.equal(sol.seq, 4 + rows.length);
		const metrics = summarizeFeed(persisted.steps, closed);
		const crossed = scenario === "REBOUND";
		assert.equal(requests.length, crossed ? 3 : 60);
		assert.equal(metrics.paired.count, Number(crossed));
		assert.equal(metrics.paired.contactGapMs, crossed ? 10000 : null);
		return {
			scenario,
			head: persisted.state.head,
			publications: publications.length,
			restarts: 1,
			reconciledAfterLostAck: 1,
			attempts: requests.length,
			shared: closed.sharedAttempts,
			solSeq: sol.seq,
			metrics,
		};
	} finally {
		await close();
		rmSync(root, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	assert.equal(process.versions.node.split(".")[0], "22");
	const { sha256 } = verifiedRelayConfig();
	const steps = [];
	for (const batch of deliveryBatches())
		steps.push(await computeDeliveryStep(steps.at(-1)?.book ?? null, batch));
	const synthetic = [];
	for (const scenario of ["REBOUND", "NO_CONTACT"])
		synthetic.push(await scenarioRun(scenario, steps));
	console.log(
		JSON.stringify(
			{
				scope: "LOCAL_WORKERD_OFFLINE",
				node: process.version,
				bundleSha256: sha256,
				synthetic,
				archive: await replayStopFeedArchive(),
			},
			null,
			2,
		),
	);
}
