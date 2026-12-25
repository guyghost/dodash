import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { STOP_RESTORE_SNAPSHOTS } from "@dodash/models";
import { computeRestoreStep } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";
import { openInterlock } from "./interlock-store.mjs";

const clock = () => process.hrtime.bigint();
const productId = "SOL-USD";
function verify(step, revision) {
	const ref = STOP_RESTORE_SNAPSHOTS[revision];
	assert.equal(
		createHash("sha256").update(step.snapshot).digest("hex"),
		ref.snapshotHash,
	);
	assert.equal(Buffer.byteLength(step.snapshot), ref.snapshotBytes);
	assert.equal(step.snapshotHash, ref.snapshotHash);
	assert.equal(
		step.parent,
		revision === 12 ? null : STOP_RESTORE_SNAPSHOTS[12].snapshotHash,
	);
	const { book } = JSON.parse(step.snapshot);
	assert.equal(book.revision, revision);
	return {
		productId,
		revision,
		closeAt: book.closeAt,
		position: step.positions[productId],
	};
}

// IPC orders STARTED before DONE. Never report the delivery barrier as compute time.
function incremental(snapshot, onStarted) {
	return new Promise((resolve, reject) => {
		const child = fork(new URL("./interlock-child.mjs", import.meta.url), [], {
			execArgv: [],
			timeout: 110000,
		});
		let start, done;
		child.once("error", reject);
		child.on("message", (message) => {
			try {
				if (message.type === "STARTED" && start === undefined) {
					start = BigInt(message.start);
					onStarted();
				} else if (message.type === "DONE" && start !== undefined && !done) {
					done = { start, end: BigInt(message.end), result: message.result };
				} else throw Error("INVALID_MESSAGE");
			} catch (error) {
				child.kill();
				reject(error);
			}
		});
		child.once("close", (code) => {
			if (code === 0 && done && done.end > start) resolve(done);
			else reject(Error("CHILD_FAILED"));
		});
		child.send(snapshot);
	});
}

function sample(slotAt, bid) {
	const level = (px) => ({ px: String(px), sz: "10", n: 1 });
	return {
		type: "BOOK",
		productId,
		revision: 12,
		generation: 1,
		slotAt,
		sentAt: slotAt + 1,
		receivedAt: slotAt + 30,
		raw: {
			coin: "SOL",
			time: slotAt + 5,
			levels: [[level(bid)], [level(bid + 1)]],
		},
	};
}

// Close and reopen for each operation: no in-memory state can mask a lost write.
function operation(path, id, fn) {
	const store = openInterlock(path, id);
	try {
		return fn(store);
	} finally {
		store.close();
	}
}
export async function runInterlockBench(directory) {
	assert.equal(process.versions.node.split(".")[0], "22", "NODE_22_REQUIRED");
	await mkdir(directory, { mode: 0o700 });
	const path = join(directory, "projection.sqlite");
	const origin = Date.UTC(2026, 11, 23, 12, 1);
	const base = await computeRestoreStep(
		12,
		null,
		syntheticCollectorResponses(12, origin),
	);
	const first = verify(base, 12);
	assert.equal(first.position.side, "LONG");
	const slotAt = first.closeAt + 300000;
	const runs = ["crossing", "control"].map((id) => {
		const call = (fn) => operation(path, id, fn);
		const published = call((db) =>
			db.append(0, { type: "PUBLISH", ...first, publishedAt: slotAt - 1 }),
		);
		assert.equal(published.state.status, "watching");
		const { state, seq } = call((db) =>
			db.append(1, { type: "BEGIN", now: slotAt }),
		);
		assert.equal(state.status, "computing");
		return { id, call, seq, token: state.token };
	});
	const marks = [];
	const { start, end, result } = await incremental(base.snapshot, () => {
		for (const { id, call, seq } of runs) {
			const crossed = id === "crossing";
			const bid = Math.floor(first.position.stop) + (crossed ? 0 : 1);
			const frame = sample(slotAt, bid);
			const before = clock();
			const write = call((db) => db.append(seq, frame));
			const after = clock();
			assert.equal(write.state.status, crossed ? "closed" : "computing");
			assert.equal(write.state.relay.fast.samples, 1);
			assert.equal(call((db) => db.append(seq, frame)).code, "DUPLICATE");
			marks.push({ before, after, bid });
		}
	});
	const second = verify(result, 13);
	assert.equal(second.position, null);
	assert.equal(second.closeAt, slotAt);
	const ms = (t) => Number(t - start) / 1e6;
	const scenarios = runs.map(({ id, call, seq, token }, i) => {
		const { before, after, bid } = marks[i];
		const event = {
			type: "RESULT",
			...second,
			token,
			publishedAt: slotAt + 3000,
		};
		const delivery = clock();
		assert.equal(call((db) => db.append(seq, event)).code, "CONFLICT");
		const head = call((db) => db.read());
		const applied = call((db) => db.append(head.seq, event));
		const final = call((db) => db.read());
		const crossed = id === "crossing";
		assert.equal(applied.code, crossed ? "IGNORED" : "APPLIED");
		assert.equal(final.state.status, crossed ? "closed" : "flat");
		assert.equal(final.state.position, null);
		if (crossed) {
			assert.deepEqual(final, head);
			assert.equal(final.state.exit.quantity, first.position.quantity);
			assert.equal(final.state.exit.vwap, bid);
		} else assert.equal(final.state.exit, null);
		return {
			id,
			bid,
			bookStartMs: ms(before),
			bookCommittedByMs: ms(after),
			withinCompute: before >= start && after <= end,
			deliveryMs: ms(delivery),
			result: applied.code,
			seq: final.seq,
			status: final.state.status,
			exit: final.state.exit,
		};
	});
	return {
		protocol: "P2.1l",
		node: process.version,
		snapshots: [base.snapshotHash, result.snapshotHash],
		computeMs: ms(end),
		scenarios,
	};
}
if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (
		process.argv.length !== 3 ||
		!process.argv[2] ||
		process.argv[2].startsWith("-")
	)
		throw Error("INVALID_COMMAND");
	console.log(
		JSON.stringify(await runInterlockBench(process.argv[2]), null, 2),
	);
}
