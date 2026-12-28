// Offline native probe only, run with fetch disabled in a private, empty cwd.
// A Unix socket stands in for the one container port; no TCP or live source.
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { request } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { planAutonomousEarly, STOP_DAY } from "@dodash/models";
import {
	autonomousBook,
	autonomousCandles,
} from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { autonomousBatch } from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	createAccounts,
	digest,
	projectPositions,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createEarlyEngines, earlyEnginePort } from "./early-engine.mjs";
import {
	earlyEndpoint,
	earlyHead,
	earlyIdentity,
	earlyLanes,
} from "./early-engine-wire.mjs";
import { earlySimulation } from "./early-journal.mjs";

assert.equal(globalThis.fetch, undefined);
const { createEarlyEngineServer } = await import(
	pathToFileURL(process.argv[2])
);
const socketPath = "./early.sock";
function send(path, { body, method, headers, signal }) {
	return new Promise((resolve, reject) => {
		const req = request(
			{ socketPath, path, method, headers, signal, agent: false },
			(res) =>
				resolve({
					status: res.statusCode,
					headers: new Map(Object.entries(res.headers)),
					body: Readable.toWeb(res),
				}),
		);
		req.once("error", reject);
		// Stream the frame so a synchronous 400 cannot race a single large
		// domain-socket write; finish with a separate chunk terminator.
		if (body) req.write(body, () => req.end());
		else req.end();
	});
}
async function probe(options, test) {
	const server = createEarlyEngineServer().listen(socketPath);
	await once(server, "listening");
	const children = [],
		forks = channel("child_process");
	const capture = ({ process }) => children.push(process);
	const container = {
		get running() {
			return server.listening;
		},
		getTcpPort(number) {
			assert.equal(number, 8080);
			return {
				fetch(url, init) {
					assert.equal(url, earlyEndpoint);
					return send(new URL(url).pathname, init);
				},
			};
		},
		async destroy() {
			const closed = once(server, "close");
			server.close();
			server.closeAllConnections();
			await closed;
		},
	};
	const group = createEarlyEngines({
		...options,
		...earlyEnginePort(container),
	});
	forks.subscribe(capture);
	try {
		await test(group, children);
	} finally {
		forks.unsubscribe(capture);
		await group.close();
		assert.equal(server.listening, false);
	}
}
function batch(startAt, revision) {
	return autonomousBatch(
		startAt,
		revision,
		autonomousCandles(startAt, revision),
		revision === 1 ? null : autonomousCandles(startAt, revision - 1),
	);
}
const plan = planAutonomousEarly(Date.UTC(2027, 0, 2, 22), []);
const binding = {
	...plan,
	manifestHash: digest("offline-only"),
	owner: "private-test",
	generation: 1,
};
async function production({ producer }, children) {
	const count = process.argv[3] === "--full-grid" ? STOP_DAY.count : 1;
	const accounts = createAccounts();
	let book,
		decisions = 0;
	for (let revision = 1; revision <= count; revision++) {
		const input = batch(plan.startAt, revision);
		const step = await producer.candidate(input);
		decisions += step.decisions.length;
		book = await producer.publish(step);
		accounts.publication(step, book, false);
		assert.equal(book.revision, revision);
		assert.equal(book.closeAt, plan.startAt + revision * STOP_DAY.intervalMs);
		if (revision === count) break;
		for (const [productId, p] of Object.entries(projectPositions(book))) {
			if (!p) continue;
			const slotAt = book.closeAt + STOP_DAY.wakeDelayMs + 5000;
			const raw = autonomousBook({ ...p, productId }, slotAt, true);
			const quote = {
				productId,
				slotAt,
				sentAt: slotAt,
				receivedAt: slotAt,
				raw,
			};
			const result = await producer.book(quote);
			accounts.sale({ ...result, raw }, quote);
			book = result.book;
		}
	}
	if (count === STOP_DAY.count) {
		assert.equal(book.closeAt, plan.endAt);
		assert.equal(decisions, 1152);
		assert.ok(accounts.summary(book).stops > 0);
		await assert.rejects(
			producer.candidate(batch(plan.startAt, count + 1)),
			/INVALID_STEP/,
		);
	}
	assert.equal(children.length, 1);
}
await probe(binding, production);

const { event } = earlySimulation();
const synthetic = {
	run: event.run,
	owner: event.owner,
	manifestHash: event.hash,
	generation: 1,
};
// Even rehashed first frames cannot change the manifest, calendar or genesis.
const initial = earlyHead(earlyIdentity(synthetic), "producer").reserve(
	"CANDIDATE",
	batch(event.startAt, 1),
);
for (const patch of [
	{ seq: 2 },
	{ epoch: 2 },
	{ owner: "other" },
	{ parentHash: digest("other") },
	{ startAt: event.startAt + 1 },
	{ manifestHash: binding.manifestHash },
	{ protocol: "DAY" },
	{ lane: "other" },
]) {
	await probe(synthetic, async (_group, children) => {
		const { digest: _, ...frame } = initial;
		const changed = { ...frame, ...patch };
		for (const [input, status] of [
			[{ ...changed, digest: digest(changed) }, 400],
			// A stopped port refuses before reading, so don't race its socket close
			// with a second 201-candle upload.
			[{}, 409],
		]) {
			const res = await send("/early/v1", {
				method: "POST",
				body: JSON.stringify(input),
				headers: { "content-type": "application/json" },
			});
			assert.equal(res.status, status);
			assert.ok((await res.body.getReader().read()).done);
		}
		assert.equal(children.length, 0);
	});
}
await probe(synthetic, async (group, children) => {
	for (const [path, method] of [
		["/v1", "POST"],
		["/early/v1", "GET"],
	]) {
		const res = await send(path, { method });
		assert.equal(res.status, 403);
		assert.ok((await res.body.getReader().read()).done);
	}
	const input = batch(event.startAt, 1);
	const all = earlyLanes.map((name) => group[name]);
	const steps = await Promise.all(all.map((engine) => engine.candidate(input)));
	assert.equal(new Set(children.map((c) => c.pid)).size, 3);
	assert.equal(new Set(steps.map(digest)).size, 1);
	const first = await group.producer.publish(steps[0]);
	assert.equal(group.first.parent(), null);
	assert.equal(group.second.parent(), null);
	for (const i of [2, 1])
		assert.equal(digest(await all[i].publish(steps[i])), digest(first));
	const lost = once(children[2], "disconnect");
	children[2].kill("SIGKILL");
	await lost;
	await assert.rejects(
		group.producer.candidate(batch(event.startAt, 2)),
		/UNCERTAIN/,
	);
	await assert.rejects(group.first.candidate(batch(event.startAt, 2)), /STOP/);
	assert.equal(children.length, 3);
});
console.log("OFFLINE NOT_AUTHORIZED PASS");
