import {
	ABC_CONTINUOUS,
	ABC_ENDURANCE,
	createPaperAbcWatch,
	type WatchEvidence,
} from "@dodash/models";
import { expect, it } from "vitest";
import type { PaperAbcBook } from "../../../packages/backtest/scripts/abc-book.js";
import {
	createWatchJournal,
	readWatchEvidence,
} from "../scripts/abc-watch-storage.mjs";
import { createEnduranceStorage } from "./abc-endurance/guard-fixture.js";
import { manifestFor, runEndurance } from "./abc-endurance/run.js";
import { syntheticReference } from "./abc-lab/indicators.js";
import { AbcJournal } from "./abc-lab/journal.js";
import { createSqliteStorage } from "./sqlite-storage.js";

const { runId, version, firstClose, intervalMs, products, arms } =
	ABC_CONTINUOUS;
const expectedRun = {
	runId,
	version,
	mode: "PAPER_ONLY",
	approved: true,
	private: true,
} as const;
const minute = 60_000;

it("P1.7g V2/V3: detects a missing wake without touching A/B/C and resolves only after the next common commit", async () => {
	const { storage, db } = createEnduranceStorage();
	const alerts = createSqliteStorage().db;
	const manifest = manifestFor(
		"watch-integration",
		firstClose + ABC_ENDURANCE.maxDurationMs,
		true,
	);
	let now = firstClose + minute;

	// Supply only the checked-in C2 SWI observations; the guard, portfolio actor,
	// all twelve decisions and the journal transaction run for real on every wake.
	async function publish(cursor: number) {
		const result = await runEndurance(
			storage,
			manifest,
			() => now,
			(_, previous) => syntheticReference(previous.control.cursor),
		);
		expect(result).toMatchObject({
			code: "COMMITTED",
			cursor,
			attempt: cursor,
			proofHash: manifest.hashes[cursor - 1],
		});
		const journal = new AbcJournal(storage);
		const snapshot = journal.read();
		if (snapshot === "CONFLICT") throw Error("INVALID_PAPER_JOURNAL");
		expect(journal.counts()).toEqual({
			batches: cursor,
			decisions: cursor * 12,
			operations: [5, 10, 20][cursor - 1],
		});
		const books = snapshot.books as Record<"A" | "B" | "C", PaperAbcBook>;
		for (const arm of ["A", "B", "C"] as const) {
			const book = books[arm];
			expect(book).toMatchObject({
				arm,
				revision: cursor,
				configHash: arms[arm].configHash,
				closeAt: firstClose + (cursor - 1) * intervalMs,
			});
			expect(Object.keys(book.pockets)).toEqual(products);
			for (const productId of products)
				expect(book.pockets[productId]).toMatchObject({
					arm,
					productId,
					revision: cursor,
				});
		}
		return books;
	}

	const changes = db.prepare("SELECT total_changes() AS n");
	let observed: WatchEvidence | undefined;
	const supervisor = () =>
		createPaperAbcWatch({
			expectedRun,
			now: () => now,
			journal: createWatchJournal(alerts, runId),
			read: () => {
				observed = readWatchEvidence(db);
				return observed;
			},
		});
	let watch = supervisor();
	async function tick(cursor: number) {
		observed = undefined;
		const before = changes.get();
		db.exec("PRAGMA query_only=ON");
		try {
			const result = await watch.send("TICK");
			expect(changes.get()).toEqual(before);
			expect(observed).toEqual({
				runId,
				version,
				control: { cursor, state: "waiting", stopped: false },
				revisions: { A: cursor, B: cursor, C: cursor },
				lastClose: firstClose + (cursor - 1) * intervalMs,
			});
			if (result.code === "BUSY") throw Error("UNEXPECTED_BUSY");
			expect(result.cursor).toBe(cursor);
			return result;
		} finally {
			db.exec("PRAGMA query_only=OFF");
		}
	}

	const pending = await publish(1);
	expect(pending.A.pockets["ETH-USD"]!.pending?.side).toBe("SELL");
	for (const book of [pending.B, pending.C])
		expect(book.pockets["ETH-USD"]!.pending).toBeNull();
	await watch.send("ENABLE");
	expect(await tick(1)).toMatchObject({
		state: "healthy",
		code: "ON_TIME",
		incident: null,
	});
	now += intervalMs;
	const open = await publish(2);
	expect(open.A.pockets["ETH-USD"]!.portfolio.positionQuantity).toBeLessThan(0);
	for (const book of [open.B, open.C])
		expect(book.pockets["ETH-USD"]!.portfolio.positionQuantity).toBe(0);
	for (const book of Object.values(open))
		expect(book.pockets["SOL-USD"]!.portfolio.positionQuantity).toBeGreaterThan(
			0,
		);
	expect(await tick(2)).toMatchObject({ state: "healthy", code: "ON_TIME" });

	// Omit the third economic wake. Only the independent observer's clock advances.
	const thirdClose = firstClose + 2 * intervalMs;
	now = thirdClose + 5 * minute;
	const warning = await tick(2);
	expect(warning).toMatchObject({
		state: "warning",
		code: "LATE",
		effect: "INCIDENT_OPENED",
		incident: { family: "DELAY", cursor: 2 },
	});
	// A cold observer must restore the incident from the separate alert journal.
	watch = supervisor();
	expect(await watch.send("ENABLE")).toMatchObject({
		state: "warning",
		cursor: 2,
		incident: warning.incident,
	});
	now += minute;
	expect(await tick(2)).toMatchObject({
		state: "warning",
		effect: "NONE",
		incident: warning.incident,
	});
	const closed = await publish(3);
	for (const book of Object.values(closed)) {
		expect(book.pockets["SOL-USD"]!.portfolio.positionQuantity).toBe(0);
		expect(book.pockets["SOL-USD"]!.realizedPnl).toBeLessThan(0);
	}
	expect(closed.A.equity["ETH-USD"]).toBeLessThan(10000);
	expect(closed.B.equity["ETH-USD"]).toBe(10000);
	expect(closed.C.equity["ETH-USD"]).toBe(10000);
	now += minute;
	const recovered = await tick(3);
	expect(recovered).toMatchObject({
		state: "healthy",
		code: "ON_TIME",
		effect: "RESOLVED",
		incident: null,
	});
	expect(createWatchJournal(alerts, runId).events()).toEqual([
		warning,
		recovered,
	]);
}, 15_000);
