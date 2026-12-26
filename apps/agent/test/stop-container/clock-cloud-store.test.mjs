import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { clockSimulation } from "../../scripts/paper-stop-market-clock-injected.mjs";
import { runInjectedMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { T } from "../../scripts/paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "../../scripts/paper-stop-market-window-engine.mjs";
import { windowCandles } from "../../scripts/paper-stop-market-window-fixture.mjs";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import { frameDigest, genesis, makeFrame } from "./clock-cloud-wire.mjs";

const session = "P2.1x-injected-v1";
const bootId = "0d896b9a-3dbc-4118-a3fc-47d3a6605e68";
const runtime = { bootId, node: "22.23.3", platform: "darwin", arch: "arm64" };
const frames = [];
let seal, sale;
beforeAll(async () => {
	const dir = mkdtempSync(join(tmpdir(), "clock-cloud-local-"));
	try {
		await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), dir);
		const trace = await runInjectedMarketClock(
			dir,
			clockSimulation(),
			undefined,
			(kind, data) => {
				frames.push(
					makeFrame(
						session,
						bootId,
						frames.length + 1,
						frames.at(-1)?.digest ?? genesis,
						kind,
						data,
					),
				);
			},
		);
		expect(trace.state.code).toBe("PASS");
		expect(frames.length).toBe(249);
		sale = frames.findIndex((f) => f.data.event?.fill);
		expect(sale).toBeGreaterThan(240);
		seal = makeFrame(session, bootId, 250, frames.at(-1).digest, "SEAL", {
			trace: JSON.parse(readFileSync(join(dir, "clock-trace.json"), "utf8")),
			acks: frames.map(() => 0),
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 240000);
function fixture() {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const storage = {
		sql: {
			exec(q, ...args) {
				const stmt = db.prepare(q);
				if (stmt.columns().length) return { toArray: () => stmt.all(...args) };
				if (!db.isTransaction && !q.startsWith("CREATE"))
					throw Error("NOT_ATOMIC");
				return { rowsWritten: stmt.run(...args).changes };
			},
		},
		transactionSync(fn) {
			db.exec("BEGIN");
			try {
				fn();
				db.exec("COMMIT");
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
		sync: vi.fn(async () => {
			expect(db.isTransaction).toBe(false);
		}),
	};
	const reopen = () => createClockCloudStore(storage),
		store = reopen();
	async function start(n = 0) {
		await store.reserve(session);
		await store.ready(runtime);
		for (const frame of frames.slice(0, n)) await store.accept(frame);
	}
	return { db, storage, store, reopen, start };
}
it.each(["source", "mode", "digest", "generation", "quote", "size"])(
	"refuses substituted %s before acknowledging a frame",
	async (field) => {
		const { start, store, reopen } = fixture();
		const i = field === "generation" ? 2 : field === "quote" ? 3 : 0;
		await start(i);
		const f = change(frames[i], (x) => {
			if (field === "source") x.data.source.responses[0][0].v = "0";
			if (field === "mode") x.session = "P2.1x-v1";
			if (field === "generation") x.data.event.generation++;
			if (field === "quote") x.data.event.raw.levels[1][0].sz = "22";
			if (field === "size") x.data.source = "x".repeat(2097152);
		});
		if (field === "digest") f.digest = genesis;
		await expect(store.accept(f)).rejects.toThrow("INVALID_FRAME");
		expect(reopen().read().seq).toBe(i);
	},
);
it.each([
	"UPDATE clock_cloud_part SET body='{}' WHERE version=3 AND part=0",
	"DELETE FROM clock_cloud_head",
	"UPDATE clock_cloud_part SET body=body||char(0) WHERE version=3 AND part=0",
	"UPDATE clock_cloud_log SET root='wrong' WHERE version=3",
])("prevents acknowledgement when corrupted at sync: %s", async (statement) => {
	const { start, store, reopen, db, storage } = fixture();
	await start();
	storage.sync.mockImplementationOnce(async () => db.exec(statement));
	await expect(store.accept(frames[0])).rejects.toThrow("INVALID_JOURNAL");
	expect(() => reopen().exportProof()).toThrow("INVALID_JOURNAL");
});
it("refuses to ACK if the frame metadata changes during the SYNCED barrier", async () => {
	const { start, store, storage, db, reopen } = fixture();
	await start();
	storage.sync
		.mockResolvedValueOnce(undefined)
		.mockImplementationOnce(async () =>
			db.exec("UPDATE clock_cloud_log SET kind='STOP' WHERE version=3"),
		);
	await expect(store.accept(frames[0])).rejects.toThrow("INVALID_JOURNAL");
	expect(() => reopen().read()).toThrow("INVALID_JOURNAL");
});
it("allows cold recovery to revoke an unconfirmed frame without a late ACK", async () => {
	const { store, start, reopen, storage } = fixture();
	await start();
	const gate = Promise.withResolvers();
	storage.sync.mockImplementationOnce(() => gate.promise);
	const promise = store.accept(frames[0]);
	expect((await reopen().recover()).code).toBe("UNCERTAIN");
	gate.resolve();
	await expect(promise).rejects.toThrow("INVALID_JOURNAL");
	expect(reopen().read()).toMatchObject({
		status: "halted",
		code: "UNCERTAIN",
		seq: 1,
		ack: null,
	});
});
it("refuses a false wall runtime and free-form failures", async () => {
	const { store, reopen } = fixture();
	await store.reserve("P2.1x-v1");
	await expect(store.ready(runtime)).rejects.toThrow("INVALID_FRAME");
	await expect(store.fail("unknown")).rejects.toThrow("INVALID_SEQUENCE");
	expect(reopen().read().status).toBe("reserved");
});
it("rejects a rehashed seal with an impossible acknowledgement and cannot promote an incomplete run", async () => {
	const { store, start, reopen } = fixture();
	await start(249);
	const altered = change(seal, (f) => {
		f.data.acks[1] = 10000;
	});
	await expect(store.seal(altered)).rejects.toThrow("INVALID_FRAME");
	await expect(store.stopped()).rejects.toThrow("INVALID_SEQUENCE");
	expect((await store.fail("INVALID_FRAME")).status).toBe("failed");
	expect(reopen().read().code).toBe("INVALID_FRAME");
}, 30000);
function change(frame, fn) {
	const copy = structuredClone(frame);
	fn(copy);
	copy.digest = frameDigest(copy);
	return copy;
}
it("accepts 249 fresh frames, seals only after replay and verifies the cold proof and one sale after destruction", async () => {
	const { db, start, store, reopen } = fixture();
	await start(249);
	expect(db.prepare("SELECT seq FROM clock_cloud_sale").all()).toEqual([
		{ seq: sale + 1 },
	]);
	expect((await store.seal(seal)).status).toBe("sealed");
	const state = await store.stopped();
	expect(state).toMatchObject({
		status: "ended",
		code: "MATCH",
		seq: 250,
		ack: null,
	});
	expect(reopen().exportProof()).toEqual({
		session,
		runtime,
		frames,
		seal,
		state,
	});
	expect(await reopen().recover()).toEqual(state);
	db.exec("UPDATE clock_cloud_sale SET body='{}'");
	expect(() => reopen().read()).toThrow("INVALID_JOURNAL");
}, 60000);
it("splits the prefix, waits for sync then persists SYNCED and rejects a second admission without disturbing the owner", async () => {
	const { db, start, store, reopen, storage } = fixture();
	await start();
	await expect(reopen().reserve(session)).rejects.toThrow("INVALID_SEQUENCE");
	const gate = Promise.withResolvers();
	storage.sync.mockImplementationOnce(() => gate.promise);
	const promise = store.accept(frames[0]);
	expect(reopen().read()).toMatchObject({
		status: "pending",
		seq: 1,
		ack: null,
	});
	expect(
		db.prepare("SELECT parts FROM clock_cloud_log WHERE version=3").get().parts,
	).toBeGreaterThan(1);
	await expect(store.accept(frames[0])).rejects.toThrow("INVALID_SEQUENCE");
	gate.resolve();
	expect(await promise).toEqual({
		session,
		bootId,
		seq: 1,
		digest: frames[0].digest,
	});
	expect((await store.accept(frames[1])).seq).toBe(2);
	await expect(store.accept(frames[1])).rejects.toThrow("INVALID_FRAME");
	expect((await reopen().recover()).code).toBe("UNCERTAIN");
});
it("rolls back the full frame and sale on a ledger insert fault", async () => {
	const { db, start, store, reopen } = fixture();
	await start(sale);
	db.exec(
		"CREATE TRIGGER reject_sale BEFORE INSERT ON clock_cloud_sale BEGIN SELECT RAISE(ABORT,'REFUSED');END",
	);
	await expect(store.accept(frames[sale])).rejects.toThrow("INVALID_JOURNAL");
	expect(reopen().read()).toMatchObject({ seq: sale, saleSeq: null });
	expect(db.prepare("SELECT * FROM clock_cloud_sale").all()).toEqual([]);
}, 30000);
it("preserves the unacknowledged committed sale on sync failure and cannot resume", async () => {
	const { storage, start, store, reopen } = fixture();
	await start(sale);
	storage.sync.mockRejectedValueOnce(Error("lost"));
	await expect(store.accept(frames[sale])).rejects.toThrow("INVALID_JOURNAL");
	expect(reopen().read()).toMatchObject({
		status: "pending",
		seq: sale + 1,
		saleSeq: sale + 1,
		ack: null,
	});
	await expect(reopen().accept(frames[sale])).rejects.toThrow(
		"INVALID_SEQUENCE",
	);
	expect((await reopen().recover()).code).toBe("UNCERTAIN");
	expect(reopen().exportProof().frames.at(-1)).toEqual(frames[sale]);
}, 30000);
