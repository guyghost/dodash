import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { autonomousEgressWeight, STOP_DAY as grid } from "@dodash/models";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createAutonomousTransport } from "../../scripts/paper-stop-autonomous-transport.mjs";
import { openLinkLab } from "./link-lab.mjs";
import { createNetworkCollector } from "./network-collector.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";

export const mixedAt = grid.firstDueAt + grid.intervalMs;
export function attempts(slotAt, family, revision) {
	return grid.products.map((productId) => ({
		family,
		productId,
		slotAt,
		generation: 1,
		revision,
		parentHash: "f".repeat(64),
		reservedAt: slotAt,
	}));
}
// Deliberately separate test journal, not the economic runtime. Commit a
// single complete owner vector and reread it before the TLS client can send.
export function ownerPort(db, collector, now) {
	db.exec(
		"CREATE TABLE vectors(slot INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT",
	);
	const write = db.prepare("INSERT INTO vectors VALUES(?,?)");
	const read = db.prepare("SELECT body FROM vectors WHERE slot=?");
	const delivered = [];
	const transport = createAutonomousTransport({
		startAt: grid.startAt,
		now,
		allocation: collector.allocation,
		collector,
		otherConnections: 2,
		reserve(group) {
			const slot = group[0].slotAt;
			write.run(slot, JSON.stringify(group));
			return JSON.parse(read.get(slot).body);
		},
		check: (a) =>
			JSON.parse(read.get(a.slotAt).body).some(
				(row) => digest(a) === digest(row),
			),
		deliver: (a, r) => {
			delivered.push([a.slotAt, a.family, a.productId, digest(r)]);
		},
		halt: () => {},
	});
	function audit() {
		const groups = db
			.prepare("SELECT body FROM vectors ORDER BY slot")
			.all()
			.map((row) => JSON.parse(row.body));
		const entries = groups.flat();
		return {
			groups: groups.length,
			reserved: entries.length,
			units: entries.reduce((u, a) => u + autonomousEgressWeight(a), 0),
			delivered: delivered.length,
			results: digest([...delivered].sort()),
		};
	}
	return { transport, delivered, audit };
}
async function scenario(linked, first) {
	const slot = first ? grid.firstDueAt : mixedAt;
	const lab = linked ? await openLinkLab({ slot, fault: "HOLD_SOL" }) : null;
	let at = slot,
		owner,
		db,
		collector;
	const now = lab?.now ?? (() => at);
	const hold = Promise.withResolvers();
	try {
		if (lab) collector = lab.collector;
		else {
			db = new DatabaseSync(":memory:");
			collector = createNetworkCollector({
				...syntheticNetwork(),
				now,
				collectorNow: now,
				checkOwner: () => true,
				db,
				request: autonomousRequest(grid.startAt, now, () => ({
					quantity: 2,
					stop: 120,
				})),
				async link(command, accept) {
					const receipt = await accept(command);
					if (
						command.attempt.family === "CANDLE" &&
						command.attempt.productId === "SOL-USD"
					)
						await hold.promise;
					return receipt;
				},
			});
		}
		owner = new DatabaseSync(
			lab ? join(dirname(lab.file), "owner.sqlite") : ":memory:",
		);
		const { transport, delivered, audit } = ownerPort(owner, collector, now);
		async function until(count) {
			const limit = performance.now() + 4000;
			while (delivered.length < count) {
				assert.equal(transport.reason(), null);
				assert(performance.now() < limit, "INCOMPLETE");
				await delay(2);
			}
			assert.equal(delivered.length, count);
		}
		const group = first
			? attempts(slot, "CANDLE", 1)
			: [...attempts(slot, "CANDLE", 2), ...attempts(slot, "L2", 1)];
		const start = performance.now();
		transport.dispatch(group);
		await until(group.length - 1);
		if (lab) {
			const limit = performance.now() + 2000;
			while ((await lab.status()).sent !== group.length) {
				assert(performance.now() < limit, "INCOMPLETE");
				await delay(2);
			}
		}
		const groupMs = performance.now() - start;
		if (!first) {
			at += 5000;
			await lab?.advance(at);
			transport.dispatch([attempts(at, "L2", 2)[2]]);
			await until(group.length);
			assert.deepEqual(delivered.at(-1).slice(0, 3), [at, "L2", "SOL-USD"]);
		}
		if (lab) await lab.release();
		else hold.resolve();
		await transport.drain();
		assert.equal(transport.reason(), null);
		assert.deepEqual(delivered.at(-1).slice(0, 3), [slot, "CANDLE", "SOL-USD"]);
		transport.close();
		await transport.drain();
		const proof = audit();
		assert.equal(proof.reserved, proof.delivered);
		let store;
		if (lab) {
			const closed = await collector.close();
			assert(closed.confirmed && closed.remoteCode === "STOP");
			const state = await lab.status();
			assert.deepEqual(state.commands, {
				RESERVE: proof.groups,
				READ: proof.reserved,
				STOP: 1,
			});
			assert.equal(state.sent, proof.reserved);
			store = state.store;
		} else store = collector.inspect();
		assert.deepEqual(store, {
			reserved: proof.reserved,
			claimed: proof.reserved,
			units: proof.units,
			stopped: true,
			code: "STOP",
		});
		return { proof, groupMs };
	} finally {
		hold.resolve();
		try {
			owner?.close();
			db?.close();
		} finally {
			await lab?.close();
		}
	}
}
export async function runLinkRehearsal() {
	const results = [];
	for (const first of [true, false]) {
		const reference = await scenario(false, first);
		const { proof, groupMs } = await scenario(true, first);
		assert.deepEqual(proof, reference.proof);
		results.push({ ...proof, groupMs });
	}
	return results;
}
if (import.meta.main) console.log(JSON.stringify(await runLinkRehearsal()));
