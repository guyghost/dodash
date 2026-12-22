import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	truncateSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STOP_DELIVERY as grid } from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	createDeliveryJournal,
	openDeliveryJournal,
} from "./delivery-storage.mjs";
import { deliveryBatches } from "./economy.mjs";

// Storage-only fixture: isolate the durable boundary from the 13-step engine run.
vi.mock("./economy.mjs", async () => {
	const { STOP_DELIVERY: g } = await import("@dodash/models");
	return {
		deliveryBatches: () =>
			Array.from({ length: g.count }, (_, i) => ({
				close: g.firstClose + i * g.intervalMs,
				series: g.products.map((productId) => ({
					productId,
					candles: i
						? [{ n: i - 1 }, { n: i }]
						: Array.from({ length: 201 }, (_, n) => ({ n: n - 200 })),
				})),
			})),
		validateDeliveryStep(step) {
			if (step.decisions.length !== 4) throw Error("INVALID_STEP");
			return step;
		},
	};
});
const hash = (x) =>
	createHash("sha256").update(JSON.stringify(x)).digest("hex");
const batches = deliveryBatches();
function step(revision) {
	const { close: closeAt } = batches[revision - 1];
	const candles = Object.fromEntries(
		grid.products.map((id) => [
			id,
			Array.from({ length: 200 }, (_, i) => ({ n: revision + i - 200 })),
		]),
	);
	const publications =
		revision < 10
			? []
			: grid.products.map((productId) => ({
					type: "PUBLISH",
					productId,
					sessionId: `LOCAL-STOP-${productId}`,
					closeAt,
					publishedAt: closeAt + 90000,
					revision,
					position: null,
				}));
	return {
		book: {
			arm: "C",
			configHash: grid.configHash,
			revision,
			closeAt,
			candles,
			pockets: {
				"SOL-USD": {
					pending: revision === 11 ? { clientOrderId: "order-11" } : null,
				},
			},
		},
		decisions: grid.products.map((productId) => ({
			productId,
			closeAt,
			settlements:
				revision === 12 && productId === "SOL-USD"
					? [
							{
								parentClose: closeAt - grid.intervalMs,
								clientOrderId: "order-11",
							},
						]
					: [],
		})),
		operations: [{ product: "SOL-USD", id: `order:${revision}` }],
		omissions: [],
		publications,
	};
}
function ack(p) {
	return {
		type: "ACK",
		revision: p.revision,
		productId: p.productId,
		digest: hash(p),
		seq: p.revision - 9,
	};
}
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "delivery-storage-"));
	const file = join(dir, "journal.sqlite");
	const writers = [];
	onTestFinished(() => {
		for (const w of writers) w.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function writer() {
		const w = writers.length
			? openDeliveryJournal(file)
			: createDeliveryJournal(file, grid.firstClose);
		writers.push(w);
		return w;
	}
	return { file, writer };
}
function sql(file, text) {
	const db = new DatabaseSync(file);
	try {
		db.exec(text);
	} finally {
		db.close();
	}
}

describe("P2.1b V2 — SQLite delivery journal", () => {
	it("refuses missing, wrong-grid, foreign and existing files without overwriting", () => {
		const { file } = fixture();
		expect(() => openDeliveryJournal(file)).toThrow();
		expect(() =>
			createDeliveryJournal(file, grid.firstClose + grid.intervalMs),
		).toThrow();
		expect(existsSync(file)).toBe(false);
		sql(file, "CREATE TABLE other(id INTEGER)");
		const bytes = readFileSync(file);
		expect(() => createDeliveryJournal(file, grid.firstClose)).toThrow();
		expect(() => openDeliveryJournal(file)).toThrow();
		expect(readFileSync(file)).toEqual(bytes);
	});
	it("restores a pending intent and partial ACK, matches full linked steps and never double-confirms", () => {
		const { writer } = fixture();
		let w = writer(),
			head = null;
		const all = [];
		for (let revision = 1; revision <= 13; revision++) {
			const s = step(revision);
			if (revision === 12) {
				const orphan = step(revision);
				orphan.decisions[2].settlements = [];
				expect(() => w.commit(orphan)).toThrow("INVALID_SETTLEMENT");
				const mismatch = step(revision);
				mismatch.decisions[2].settlements[0].clientOrderId = "wrong";
				expect(() => w.commit(mismatch)).toThrow("INVALID_SETTLEMENT");
			}
			all.push(s);
			head = hash([head, s]);
			const state = w.commit(s);
			expect(state).toMatchObject({
				revision,
				head,
				status: revision < 10 ? "ready" : "pending",
			});
			for (const [index, p] of s.publications.entries()) {
				const confirmed = w.ack(ack(p));
				expect(confirmed.confirmed).toBe(index + 1);
				expect(w.ack(ack(p))).toEqual(confirmed);
				if (revision === 11 && index === 1) {
					expect(() => w.commit(step(12))).toThrow("NOT_READY");
					w.close();
					w = writer();
					const snapshot = w.snapshot();
					expect(snapshot.state).toEqual(confirmed);
					expect(snapshot.steps.at(-1).book.pockets["SOL-USD"].pending).toEqual(
						{ clientOrderId: "order-11" },
					);
					snapshot.steps.length = 0;
					snapshot.state.confirmed = 99;
					expect(w.snapshot().steps).toHaveLength(11);
					expect(w.snapshot().state.confirmed).toBe(2);
				}
			}
		}
		w.close();
		w = writer();
		const { state, steps } = w.snapshot();
		expect(steps).toEqual(all);
		expect(state).toMatchObject({
			status: "ended",
			confirmed: 4,
			revision: 13,
			head,
		});
		expect(w.ack(ack(all[9].publications[0]))).toEqual(state);
	});
	it("rejects stale handles before economic commit or after a concurrent STOP", () => {
		const { writer } = fixture();
		const a = writer(),
			b = writer();
		a.commit(step(1));
		expect(() => b.commit(step(1))).toThrow("CONFLICT");
		const c = writer();
		expect(c.stop().status).toBe("halted");
		expect(() => a.commit(step(2))).toThrow("CONFLICT");
		const d = writer();
		expect(d.snapshot().state).toMatchObject({ status: "halted", revision: 1 });
		expect(() => d.commit(step(2))).toThrow();
		expect(d.fail().status).toBe("halted");
	});
	it("rejects a late ACK after a concurrent STOP during partial delivery", () => {
		const { writer } = fixture();
		const a = writer();
		for (let i = 1; i <= 10; i++) a.commit(step(i));
		const [btc, eth] = step(10).publications;
		a.ack(ack(btc));
		const b = writer();
		expect(b.stop()).toMatchObject({ status: "halted", confirmed: 1 });
		expect(() => a.ack(ack(eth))).toThrow("CONFLICT");
		expect(writer().ack(ack(eth))).toMatchObject({
			status: "halted",
			confirmed: 1,
		});
	});
	it("holds a divergent ACK or explicit FAIL durably without advancing", () => {
		const { writer } = fixture();
		const w = writer();
		for (let i = 1; i <= 10; i++) w.commit(step(i));
		const p = step(10).publications[0];
		expect(w.ack({ ...ack(p), digest: "0".repeat(64) })).toMatchObject({
			status: "failed",
			confirmed: 0,
		});
		expect(writer().ack(ack(p)).status).toBe("failed");
		const other = fixture();
		other.writer().fail();
		expect(other.writer().snapshot().state.status).toBe("failed");
	});
	it("rejects economic and cross-step inconsistencies before publishing any part of a step", () => {
		const { writer } = fixture();
		const w = writer();
		w.commit(step(1));
		const before = w.snapshot();
		const wrongBar = step(2);
		wrongBar.book.candles["BTC-USD"][0].n++;
		const wrongGrid = step(2);
		wrongGrid.book.closeAt++;
		for (const bad of [
			step(3),
			wrongGrid,
			wrongBar,
			{ ...step(2), decisions: [] },
			{ ...step(2), operations: step(1).operations },
			{ ...step(2), publications: step(10).publications },
		]) {
			expect(() => w.commit(bad)).toThrow();
			expect(w.snapshot()).toEqual(before);
		}
		expect(writer().snapshot()).toEqual(before);
	});
	it("rolls back both SQL and actor after the conditional update but before COMMIT", () => {
		const { writer } = fixture();
		const w = writer();
		const before = w.snapshot();
		const exec = DatabaseSync.prototype.exec;
		const fault = vi
			.spyOn(DatabaseSync.prototype, "exec")
			.mockImplementation(function (text) {
				if (text === "COMMIT") throw Error("INJECTED");
				return exec.call(this, text);
			});
		try {
			expect(() => w.commit(step(1))).toThrow("INJECTED");
		} finally {
			fault.mockRestore();
		}
		expect(w.snapshot()).toEqual(before);
		expect(writer().snapshot()).toEqual(before);
		expect(w.commit(step(1)).revision).toBe(1);
	});
	it.each([
		"DELETE FROM delivery_events WHERE seq=2",
		"DELETE FROM delivery_events WHERE seq=3",
		`UPDATE delivery_events SET step=json_set(step,'$.book.pockets."SOL-USD".pending',123) WHERE seq=2`,
		`UPDATE delivery_events SET event='{}' WHERE seq=2`,
		`UPDATE delivery_events SET seal='broken' WHERE seq=2`,
		`UPDATE delivery_control SET state='{}'`,
		`UPDATE delivery_control SET seal='broken'`,
		`DROP TABLE delivery_events`,
	])("refuses divergent evidence: %s", (text) => {
		const { file, writer } = fixture();
		const w = writer();
		w.commit(step(1));
		w.commit(step(2));
		w.close();
		sql(file, text);
		expect(() => openDeliveryJournal(file)).toThrow();
	});
	it("rejects even a truncated final page", () => {
		const { file, writer } = fixture();
		writer().close();
		truncateSync(file, readFileSync(file).length - 1);
		expect(() => openDeliveryJournal(file)).toThrow();
	});
});
