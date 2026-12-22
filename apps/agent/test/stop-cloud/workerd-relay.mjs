import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	initialPaperStopCloud,
	nextPaperStopCloudSlot,
	resolvePaperStopCloud,
} from "@dodash/models";
import { cloudFixture } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { Miniflare } = require(
	require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
);
const dir = new URL(
	"./.cloudflare/output/v1/workers/default/",
	import.meta.url,
);
const name = "dodash-paper-stop-cloud";
function bundle() {
	const config = JSON.parse(
		readFileSync(new URL("worker.config.json", dir), "utf8"),
	);
	assert.deepEqual(config, {
		name,
		compatibilityDate: "2026-08-18",
		compatibilityFlags: ["nodejs_compat"],
		workersDev: false,
		previewUrls: false,
		env: {
			STOP_CLOUD: {
				type: "durable-object",
				worker: name,
				exportName: "StopCloud",
			},
		},
		exports: { StopCloud: { type: "durable-object", storage: "sqlite" } },
		manifest: {
			type: "complete",
			mainModule: "worker.js",
			modules: { "worker.js": { type: "esm" } },
		},
	});
	const contents = readFileSync(new URL("bundle/worker.js", dir), "utf8");
	delete config.manifest.type;
	config.manifest.modules["worker.js"].contents = contents;
	return {
		config,
		sha256: createHash("sha256").update(contents).digest("hex"),
	};
}
function identity(productId) {
	return { productId, sessionId: `LOCAL-STOP-${productId}` };
}
// Miniflare exposes RPC return values through a proxy. Compare the entire JSON journal snapshot.
const snapshot = (value) => JSON.parse(JSON.stringify(value));
function track(first, stub) {
	const id = identity(first.productId);
	let seq = 0,
		state = initialPaperStopCloud(id.sessionId, id.productId);
	return {
		first,
		get state() {
			return state;
		},
		get seq() {
			return seq;
		},
		async verify() {
			assert.deepEqual(snapshot(await stub().snapshot()), { seq, state });
		},
		async send(event) {
			const full = { ...id, ...event };
			const expected = resolvePaperStopCloud(state, full);
			const actual =
				event.type === "RECOVER"
					? await stub().recover(event.now)
					: await stub().append(seq + 1, full);
			assert.deepEqual(snapshot(actual), { seq: seq + 1, state: expected });
			seq++;
			state = expected;
			assert.notEqual(state.status, "failed", state.code);
			return state;
		},
		async reserve(slotAt) {
			assert.equal(nextPaperStopCloudSlot(state), slotAt);
			const request = { revision: state.relay.revision, slotAt };
			await this.send({ type: "RESERVE", ...request });
			assert.equal(state.status, "pending");
			await this.verify();
			return request;
		},
		summary() {
			return {
				events: seq,
				status: state.status,
				code: state.code,
				attempts: state.attempts,
				sharedAttempts: state.sharedAttempts,
				fast: state.relay.fast,
				slow: state.relay.slow,
			};
		},
	};
}
function update(first, i) {
	return {
		...first,
		closeAt: first.closeAt + i * 300000,
		publishedAt: first.publishedAt + i * 300000,
		revision: first.revision + i,
		position: first.position
			? { ...first.position, stop: first.position.stop * (1 + i / 1000) }
			: null,
	};
}
function book(request, position, breach) {
	const { slotAt } = request;
	const level = (f) => [
		{
			px: (position.stop * f).toFixed(10),
			sz: (position.quantity * 2).toFixed(10),
			n: 1,
		},
	];
	return {
		...request,
		type: "BOOK",
		sentAt: slotAt + 10,
		receivedAt: slotAt + 100,
		raw: {
			coin: "SOL",
			time: slotAt + 50,
			levels: [level(breach ? 0.999 : 1.01), level(1.02)],
		},
	};
}
export async function verifyRelay({ active, flat }) {
	const { config, sha256 } = bundle();
	const root = mkdtempSync(join(tmpdir(), "stop-cloud-"));
	let mf, ns;
	const get = (productId) => () => ns.get(ns.idFromName(productId));
	const create = (first) => track(first, get(first.productId));
	const sol = create(active),
		btc = create(flat),
		lost = create({ ...active, ...identity("ETH-USD") }),
		stopped = create({ ...active, ...identity("XRP-USD") });
	const all = [sol, btc, lost, stopped];
	async function restart() {
		await mf?.dispose();
		mf = new Miniflare({
			resourcePersistencePath: root,

			workers: [{ config: structuredClone(config) }],
		});
		ns = await mf.getDurableObjectNamespace("STOP_CLOUD");
	}
	try {
		await restart();
		for (const method of ["GET", "POST"])
			assert.equal(
				(await mf.dispatchFetch("http://localhost/", { method })).status,
				403,
			);
		assert.deepEqual(await mf.listDurableObjectIds("StopCloud"), []);
		for (const c of all) await c.send(c.first);
		const t = active.closeAt;
		const pending = await lost.reserve(t + 90000);
		await stopped.reserve(t + 90000);
		await stopped.send({ type: "STOP", now: t + 90001 });
		assert.equal(stopped.state.code, "STOPPED");
		await assert.rejects(
			async () => get("SOL-USD")().append(1, active),
			/CONFLICT/,
		);
		for (let offset = 90000; offset < 1200000; offset += 5000) {
			const at = t + offset;
			if (offset === 400000) {
				await restart();
				for (const c of all) await c.verify();
				await assert.rejects(
					async () =>
						get("ETH-USD")().append(3, {
							...identity("ETH-USD"),
							type: "UNAVAILABLE",
							...pending,
						}),
					/RECOVERY_REQUIRED/,
				);
				await lost.send({ type: "RECOVER", now: at });
				assert.equal(lost.state.code, "LOST");
				await sol.send({ type: "RECOVER", now: at + 10000 });
				offset += 5000;
				continue;
			}
			if (offset > 90000 && (offset - 90000) % 300000 === 0) {
				const i = (offset - 90000) / 300000;
				for (const c of [sol, btc]) await c.send(update(c.first, i));
			}
			if (nextPaperStopCloudSlot(sol.state) === null) continue;
			const request = await sol.reserve(at);
			await sol.send(book(request, active.position, offset >= 1000000));
		}
		for (const c of [sol, btc]) await c.send({ type: "END", now: t + 1200000 });
		await restart();
		for (const c of all) {
			await c.verify();
			await assert.rejects(
				async () => get(c.first.productId)().append(c.seq + 1, c.first),
				/TERMINAL/,
			);
		}
		assert.equal(btc.state.attempts, 0);
		assert.equal(sol.state.attempts, 182);
		assert.equal(sol.state.sharedAttempts, 61);
		for (const [key, misses, offset] of [
			["fast", 2, 1000000],
			["slow", 1, 1005000],
		]) {
			const tr = sol.state.relay[key];
			assert.equal(tr.misses, misses);
			assert.equal(tr.contact.requestAt, t + offset);
			assert.equal(tr.contact.revision, 15);
		}
		// Alter only this disposable Miniflare database, after all normal checks.
		const key = ns.idFromName("SOL-USD").toString();
		await mf.dispose();
		mf = null;
		const files = readdirSync(root, { recursive: true }).filter((f) =>
			f.endsWith(`/${key}.sqlite`),
		);
		assert.equal(files.length, 1);
		const db = new DatabaseSync(join(root, files[0]));
		try {
			assert.equal(
				db.prepare("SELECT session FROM stop_control").get().session,
				active.sessionId,
			);
			const { events, attempts } = db
				.prepare(
					"SELECT count(*) AS events, count(DISTINCT reservation) AS attempts FROM stop_events",
				)
				.get();
			assert.equal(events, sol.seq);
			assert.equal(attempts, sol.state.attempts);
			assert.equal(
				db.prepare("UPDATE stop_events SET head='broken' WHERE seq=2").run()
					.changes,
				1,
			);
		} finally {
			db.close();
		}
		await restart();
		await assert.rejects(
			async () => get("SOL-USD")().snapshot(),
			/INVALID_JOURNAL/,
		);
		await btc.verify();
		return {
			scope: "LOCAL_WORKERD_SYNTHETIC",
			node: process.version,
			sha256,
			publicHttp: false,
			restarts: 3,
			corruptedPrefixRejected: true,
			first: active,
			active: sol.summary(),
			flat: btc.summary(),
			lost: lost.summary(),
			stopped: stopped.summary(),
		};
	} finally {
		await mf?.dispose();
		rmSync(root, { recursive: true, force: true });
	}
}
if (import.meta.main)
	console.log(JSON.stringify(await verifyRelay(await cloudFixture()), null, 2));
