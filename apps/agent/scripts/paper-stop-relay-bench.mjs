import assert from "node:assert/strict";
import { resolvePaperStopShadow } from "@dodash/models";
import { createContinuityFeed } from "./paper-stop-continuity.mjs";
import { benchmarkShadowBook } from "./paper-stop-incremental.mjs";

// Deliberately keep the synthetic best bid between old and new stops, except
// for a single breach of the old stop in the second scenario.
async function runCase(start, scenario) {
	const feed = createContinuityFeed(start.productId);
	const boundary = start.closeAt + 300000;
	const replacementAt = boundary + 90000;
	const oldStop = start.position.stop;
	const newStop = oldStop * 1.002;
	let reads = 0,
		carryReads = 0;
	const read = ({ slotAt }) => {
		reads++;
		if (slotAt >= boundary && slotAt < replacementAt) carryReads++;
		const breach = scenario === "PRIOR_CONTACT" && slotAt === boundary + 30000;
		const level = (factor) => [
			{
				px: (oldStop * factor).toFixed(10),
				sz: (start.position.quantity * 2).toFixed(10),
				n: 1,
			},
		];
		return {
			sentAt: slotAt + 10,
			receivedAt: slotAt + 100,
			raw: {
				coin: "SOL",
				time: slotAt + 50,
				levels: [level(breach ? 0.999 : 1.001), level(1.003)],
			},
		};
	};
	try {
		feed.publish(start);
		for (
			let slot = start.publishedAt;
			slot < replacementAt && feed.next() !== null;
			slot += 5000
		) {
			assert.equal(feed.next(), slot);
			await feed.sample(slot, read);
		}
		const before = feed.state();
		assert.equal(before.status, "watching");
		const revoke = scenario === "REVOKE";
		feed.publish({
			...start,
			revision: 13,
			closeAt: boundary,
			publishedAt: replacementAt,
			position: revoke ? null : { ...start.position, stop: newStop },
		});
		if (scenario === "REPLACE") {
			assert.equal(feed.next(), replacementAt);
			await feed.sample(replacementAt, read);
		}
		const { fast, slow, status } = feed.state();
		assert.equal(status, revoke ? "flat" : "watching");
		assert.equal(feed.next(), null);
		assert.equal(carryReads, scenario === "PRIOR_CONTACT" ? 7 : 18);
		for (const t of [fast, slow]) {
			assert.equal(t.misses, 0);
			if (revoke) assert.equal(t.contact, null);
			else {
				const prior = scenario === "PRIOR_CONTACT";
				assert.equal(t.contact.revision, prior ? 12 : 13);
				assert.equal(t.contact.stop, prior ? oldStop : newStop);
				assert.equal(
					t.contact.requestAt,
					prior ? boundary + 30000 : replacementAt,
				);
			}
		}
		return {
			scenario,
			reads,
			carryReads,
			before: { fast: before.fast.samples, slow: before.slow.samples },
			status,
			fast,
			slow,
		};
	} finally {
		feed.stop();
	}
}
export async function simulateStopHandover(rows) {
	const closeAt = rows[0].closeAt,
		publishedAt = closeAt + 90000;
	const plan = resolvePaperStopShadow({
		now: closeAt + 60000,
		publishedAt,
		rows,
	});
	assert.equal(plan.status, "OBSERVE");
	assert.equal(plan.positions.length, 1);
	const { productId, ...position } = plan.positions[0];
	assert.equal(productId, "SOL-USD");
	assert.equal(position.side, "LONG");
	const start = {
		type: "PUBLISH",
		revision: 12,
		closeAt,
		publishedAt,
		productId,
		position,
	};
	const cases = [];
	for (const scenario of ["REPLACE", "PRIOR_CONTACT", "REVOKE"])
		cases.push(await runCase(start, scenario));
	return {
		start,
		boundary: closeAt + 300000,
		replacementAt: closeAt + 390000,
		cases,
	};
}
if (import.meta.main) {
	if (process.argv.length !== 2) throw Error("NO_ARGUMENTS_ALLOWED");
	const { rows, timing } = await benchmarkShadowBook();
	const relay = await simulateStopHandover(rows);
	console.log(
		JSON.stringify(
			{ scope: "SYNTHETIC_ONLY", node: process.version, timing, relay },
			null,
			2,
		),
	);
}
