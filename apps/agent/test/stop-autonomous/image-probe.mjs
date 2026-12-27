// Exercise the detached modules with Node's fetch globals disabled on both
// sides. This driver (including the independent reference arms) stays outside.
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import {
	checkEngineEconomy,
	checkEngineMidnight,
	checkEngineParity,
} from "./engine-parity.mjs";

assert.equal(globalThis.fetch, undefined);
const { createEngineServer } = await import(pathToFileURL(process.argv[2]));
function transport(port) {
	return (url, { method, headers, signal, body }) =>
		new Promise((resolve, reject) => {
			assert.equal(url, "http://engine/v1");
			const req = request(
				{ host: "127.0.0.1", port, path: "/v1", method, headers, signal },
				(res) =>
					resolve({
						status: res.statusCode,
						headers: new Map(Object.entries(res.headers)),
						body: Readable.toWeb(res),
					}),
			);
			req.once("error", reject);
			req.end(body);
		});
}
async function withServer(run) {
	const server = createEngineServer().listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		await run(transport(server.address().port));
	} finally {
		server.close();
		server.closeAllConnections();
	}
}
const frames = [];
for (const test of [
	checkEngineParity,
	checkEngineEconomy,
	checkEngineMidnight,
]) {
	await withServer(async (send) => {
		const result = await test((url, init) => {
			if (frames.length < 2) frames.push(JSON.parse(init.body));
			return send(url, init);
		});
		console.log(JSON.stringify(result));
	});
}

// Even a self-consistent digest cannot authorize a different owner, stale
// generation, changed profile or parent. Invalid frames permanently fence the port.
const { digest, simulationPlan } = await import(
	"../../scripts/paper-stop-autonomous-proof.mjs"
);
function substituted(frame, change) {
	const copy = { ...frame, ...change };
	delete copy.digest;
	return JSON.stringify({ ...copy, digest: digest(copy) });
}
async function post(send, body) {
	const response = await send("http://engine/v1", {
		method: "POST",
		body,
		headers: { "content-type": "application/json" },
	});
	for await (const _part of response.body) {
		/* consume */
	}
	return response.status;
}
const [initial, publish] = frames;
for (const patch of [
	{ profile: "ROUNDED" },
	{ generation: 0 },
	{ seq: 2 },
	{ parentHash: "1".repeat(64) },
	{ book: {} },
]) {
	await withServer(async (send) => {
		assert.equal(await post(send, substituted(initial, patch)), 400);
		assert.equal(await post(send, JSON.stringify(initial)), 409);
	});
}
await withServer(async (send) => {
	assert.equal(await post(send, JSON.stringify(initial)), 200);
	assert.equal(
		await post(send, substituted(publish, { owner: "replaced" })),
		400,
	);
	assert.equal(await post(send, JSON.stringify(publish)), 409);
});

// A real simulated owner must see the same generations as the private client,
// including the first connector. STOP is independent of the private HTTP port.
const { createEngineClient } = await import("./engine.mjs");
const { rehearsal } = await import("./fixture.mjs");
const { createJournalStorage } = await import("./journal-node.mjs");
const { autonomousRequest } = await import(
	"../../scripts/paper-stop-autonomous-fixture.mjs"
);
await withServer(async (send) => {
	const plan = simulationPlan("DAY");
	const storage = createJournalStorage();
	let destroyed = 0;
	const engine = createEngineClient({
		run: plan.run,
		owner: "sim-owner",
		manifestHash: digest(plan),
		generation: 1,
		request: send,
		destroy: async () => {
			destroyed++;
		},
	});
	try {
		const { journal, runtime, advance } = await rehearsal(
			storage,
			engine,
			(now) => autonomousRequest(plan.startAt, now),
		);
		for (const revision of [1, 2]) {
			await advance(plan.startAt + revision * plan.intervalMs + plan.delayMs);
			await runtime.tick();
			await runtime.drain();
			const { state } = journal.head();
			assert.equal(state.code, "PUBLISHED");
			assert.equal(state.revision, revision);
			assert.ok(engine.matches(state));
		}
		await runtime.control.stop();
		assert.equal(destroyed, 1);
		const { state } = journal.head();
		assert.ok(!engine.matches(state));
		console.log(
			JSON.stringify({ journal: state.code, revision: state.revision }),
		);
	} finally {
		await engine.close();
		storage.close();
	}
});
