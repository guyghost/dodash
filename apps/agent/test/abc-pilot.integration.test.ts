import {
	ABC_CONTINUOUS,
	ABC_PILOT,
	createPaperAbcWatch,
	paperAbcPilotRequests,
} from "@dodash/models";
import { expect, it } from "vitest";
import type { PaperAbcBook } from "../../../packages/backtest/scripts/abc-book.js";
import {
	createWatchJournal,
	readWatchEvidence,
} from "../scripts/abc-watch-storage.mjs";
import { syntheticReference } from "./abc-lab/indicators.js";
import { AbcJournal } from "./abc-lab/journal.js";
import { fixtureBatch } from "./abc-lab/probe.js";
import { runLocalPilotWake } from "./abc-pilot.js";
import { createSqliteStorage } from "./sqlite-storage.js";

const { products, firstClose, intervalMs, runId, version, mode } =
	ABC_CONTINUOUS;
const minute = 60_000;
// Simulate just the C2 observations, including the connector candle. No transport.
function responses(index: number) {
	const requests = paperAbcPilotRequests(index)!;
	return fixtureBatch(index).series.map(({ candles }, i) =>
		candles.map(({ start, open, high, low, close, volume }) => ({
			t: start,
			T: start + intervalMs - 1,
			s: requests[i]!.req.coin,
			i: requests[i]!.req.interval,
			o: String(open),
			h: String(high),
			l: String(low),
			c: String(close),
			v: String(volume),
			n: 1,
		})),
	);
}

function setup() {
	const { storage, db } = createSqliteStorage();
	const cold = () => new AbcJournal(storage);
	const genesis = {
		A: { arm: "A", revision: 0 },
		B: { arm: "B", revision: 0 },
		C: { arm: "C", revision: 0 },
	};
	cold().initialize(genesis);
	function read() {
		const snap = cold().read();
		if (snap === "CONFLICT") throw Error("CORRUPT_FIXTURE");
		return snap;
	}
	let prepared = 0;
	function wake(
		now: number,
		raw: readonly unknown[],
		stopBeforeCommit = false,
	) {
		return runLocalPilotWake(
			cold(),
			now,
			raw,
			() => {
				prepared++;
				if (stopBeforeCommit) cold().stop("halted", "STOPPED");
			},
			(batch, { control: { cursor } }) => {
				expect(batch).toEqual(fixtureBatch(cursor));
				return syntheticReference(cursor).indicators;
			},
		);
	}
	return { wake, cold, db, read, prepared: () => prepared };
}

it("P1.9 V3: decodes simulated snapshots, restores 3 independent paper books and resolves one deduplicated delay", async () => {
	const { wake, cold, db, read } = setup();
	const alerts = createWatchJournal(createSqliteStorage().db, runId);
	let now = firstClose + minute;
	const watch = createPaperAbcWatch({
		expectedRun: { runId, version, mode, approved: true, private: true },
		now: () => now,
		read: () => readWatchEvidence(db),
		journal: alerts,
	});
	await watch.send("ENABLE");
	for (let index = 0; index < 3; index++) {
		if (index === 2) {
			now = firstClose + 2 * intervalMs + 5 * minute;
			expect(await watch.send("TICK")).toMatchObject({
				code: "LATE",
				effect: "INCIDENT_OPENED",
				cursor: 2,
			});
			now += minute;
			expect(await watch.send("TICK")).toMatchObject({
				code: "LATE",
				effect: "NONE",
				cursor: 2,
			});
		} else now = firstClose + index * intervalMs + minute;
		expect(await wake(now, responses(index))).toBe("COMMIT_OK");
		const revision = index + 1;
		expect(cold().counts()).toEqual({
			batches: revision,
			decisions: 12 * revision,
			operations: [5, 10, 20][index],
		});
		const snapshot = read();
		expect(snapshot.last).toEqual(fixtureBatch(index));
		const { A, B, C } = snapshot.books as Record<"A" | "B" | "C", PaperAbcBook>;
		for (const book of [A, B, C]) {
			expect(book).toMatchObject({
				revision,
				closeAt: snapshot.last!.close,
				configHash: ABC_CONTINUOUS.arms[book.arm].configHash,
			});
			expect(Object.keys(book.pockets)).toEqual(products);
		}
		if (index === 0) {
			expect(A.pockets["ETH-USD"]!.pending?.side).toBe("SELL");
			expect(B.pockets["ETH-USD"]!.pending).toBeNull();
			expect(C.pockets["ETH-USD"]!.pending).toBeNull();
		} else if (index === 1) {
			expect(A.pockets["ETH-USD"]!.portfolio.positionQuantity).toBeLessThan(0);
			for (const book of [A, B, C])
				expect(
					book.pockets["SOL-USD"]!.portfolio.positionQuantity,
				).toBeGreaterThan(0);
		} else {
			expect(A.equity["ETH-USD"]).toBeLessThan(10000);
			for (const book of [B, C]) expect(book.equity["ETH-USD"]).toBe(10000);
			for (const book of [A, B, C])
				expect(book.pockets["SOL-USD"]!.realizedPnl).toBeLessThan(0);
		}
		expect(await watch.send("TICK")).toMatchObject({
			code: "ON_TIME",
			cursor: revision,
			incident: null,
		});
	}
	expect(alerts.events().map((event) => event.effect)).toEqual([
		"INCIDENT_OPENED",
		"RESOLVED",
	]);
});

it("P1.9 V3: rejects a revised connector before preparing or writing any product", async () => {
	const { wake, read, db, prepared } = setup();
	expect(await wake(firstClose + minute, responses(0))).toBe("COMMIT_OK");
	const before = read();
	const changes = db.prepare("SELECT total_changes() AS n");
	const count = changes.get();
	expect(
		await wake(firstClose + intervalMs + minute, responses(1).slice(0, 3)),
	).toBe("SOURCE_UNAVAILABLE");
	expect(changes.get()).toEqual(count);
	expect(read()).toEqual(before);
	const revised = responses(1);
	revised[3]![0]!.v = "999";
	expect(await wake(firstClose + intervalMs + minute, revised)).toBe(
		"INVALID_GRID",
	);
	expect(prepared()).toBe(1);
	expect(read()).toEqual({
		...before,
		control: { cursor: 1, state: "halted", stopped: true },
	});
	expect(await wake(firstClose + intervalMs + minute, [])).toBe("HALTED");
	expect(db.prepare("SELECT code FROM abc_control").get()).toEqual({
		code: "INVALID_GRID",
	});
	expect(db.prepare("SELECT COUNT(*) AS n FROM abc_batches").get()).toEqual({
		n: 1,
	});
});

it("P1.9 V3: durable STOP vetoes all twelve staged decisions and preserves pending orders without liquidation", async () => {
	const { wake, read, cold, prepared } = setup();
	expect(await wake(firstClose + minute, responses(0))).toBe("COMMIT_OK");
	const before = read();
	expect(await wake(firstClose + intervalMs + minute, responses(1), true)).toBe(
		"STOPPED",
	);
	expect(prepared()).toBe(2);
	expect(read()).toEqual({
		...before,
		control: { cursor: 1, state: "halted", stopped: true },
	});
	expect(cold().counts()).toEqual({ batches: 1, decisions: 12, operations: 5 });
});

it("P1.9 V3: lag limit wins even without replies and cannot liquidate or prepare", async () => {
	const { wake, prepared, read, cold } = setup();
	expect(await wake(firstClose + minute, responses(0))).toBe("COMMIT_OK");
	const before = read();
	expect(await wake(firstClose + intervalMs + 15 * minute, [])).toBe(
		"LAG_LIMIT",
	);
	expect(prepared()).toBe(1);
	expect(read().books).toEqual(before.books);
	expect(read().control.stopped).toBe(true);
	expect(cold().counts()).toEqual({ batches: 1, decisions: 12, operations: 5 });
});

it("P1.9 V3: the synthetic journal rejects a campaign transport identity", () => {
	const { storage, db } = createSqliteStorage();

	// Deliberately bypass the type boundary to exercise the runtime guard.
	const journal = new AbcJournal(
		storage,
		ABC_PILOT as unknown as typeof ABC_CONTINUOUS,
	);
	expect(() =>
		journal.initialize({
			A: { arm: "A", revision: 0 },
			B: { arm: "B", revision: 0 },
			C: { arm: "C", revision: 0 },
		}),
	).toThrow("CONFLICT");
	expect(db.prepare("SELECT COUNT(*) AS n FROM abc_books").get()).toEqual({
		n: 0,
	});
});

it("P1.9 V3: failed halt persistence is not a transient market outage", async () => {
	const { cold, read, db } = setup();
	const before = read();
	db.exec(
		"CREATE TRIGGER fail_stop BEFORE UPDATE ON abc_control BEGIN SELECT RAISE(ABORT, 'disk failure'); END",
	);
	const invalid = responses(0);
	invalid[0]![0]!.s = "XRP";
	expect(await runLocalPilotWake(cold(), firstClose + minute, invalid)).toBe(
		"STORAGE_UNAVAILABLE",
	);
	expect(read()).toEqual(before);
	expect(cold().counts()).toEqual({ batches: 0, decisions: 0, operations: 0 });
});
