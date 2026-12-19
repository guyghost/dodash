import { expect, it } from "vitest";
import { createSqliteStorage } from "../sqlite-storage.js";
import { syntheticReference } from "./indicators.js";
import { AbcJournal } from "./journal.js";
import { runAbcProbe } from "./probe.js";

it("C2 V4: restores three economic batches against SWI, detects a missing trigger and persists STOP", async () => {
	const worker = createSqliteStorage().storage;
	const oracle = createSqliteStorage().storage;
	const proofs = [];
	for (let i = 0; i < 5; i++) {
		const actual = await runAbcProbe(new AbcJournal(worker));
		const reference = await runAbcProbe(
			new AbcJournal(oracle),
			syntheticReference,
		);
		expect(actual).toStrictEqual(reference);
		expect(actual.operations).toBe([5, 10, 20, 20, 20][i]);
		expect(actual).toMatchObject({
			index: Math.min(i, 3),
			batches: Math.min(i + 1, 3),
			decisions: 12 * Math.min(i + 1, 3),
			state: i < 3 ? "waiting" : "halted",
		});
		if (i < 3) expect(actual.stale).toBe("LAG_LIMIT");
		proofs.push(actual);
	}
	expect(proofs[2]!.operations).toBeGreaterThan(0);
	expect(proofs[2]!.books).toBe(proofs[4]!.books);
	expect(proofs[3]!.operations).toBe(proofs[4]!.operations);
	if (process.env.ABC_LAB_PROOFS === "1")
		console.info("ABC_LAB_PROOFS", JSON.stringify(proofs));
}, 60000);
