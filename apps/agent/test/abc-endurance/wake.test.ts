import { expect, it } from "vitest";
import { syntheticReference } from "../abc-lab/indicators.js";
import { AbcJournal } from "../abc-lab/journal.js";
import { createSqliteStorage } from "../sqlite-storage.js";
import oracle from "./oracle.json" with { type: "json" };
import { hashCanonical } from "./proof.js";
import { runEnduranceWake, type WakeOptions } from "./wake.js";

it.skipIf(process.env.ABC_ENDURANCE_TAU !== "1")(
	"P1.7f V1/V2: 144 cold Tau wakes, cut before 48, reconcile 96, STOP and verify refusal",
	async () => {
		const { storage } = createSqliteStorage();
		const cold = () => new AbcJournal(storage);
		let snapshots = 0,
			recomputed = 0,
			operations = 0,
			peakBytes = 0;
		let lastHash = "";
		for (let n = 1; n <= 144; n++) {
			const expected = hashCanonical(oracle.proofs[n - 1]);
			const step = (interrupt48 = false) =>
				runEnduranceWake(cold(), {
					action: "STEP",
					interrupt48,
					beforeCommit: (hash) => hash === expected,
				});
			if (n === 48) {
				const before = cold().read();
				const result = await step(true);
				expect(result).toMatchObject({
					code: "INTERRUPTED",
					cursor: 47,
					snapshots: 4,
					operations: 0,
				});
				expect(cold().read()).toEqual(before);
				recomputed += result.snapshots;
			}
			const result = await step();
			expect(result, `revision ${n}`).toMatchObject({
				code: n === 96 ? "RECONCILED" : "COMMITTED",
				cursor: n,
				proofHash: expected,
				snapshots: n === 1 ? 8 : 4,
			});
			snapshots += result.snapshots;
			operations += result.operations;
			peakBytes = Math.max(peakBytes, result.snapshotBytes);
			lastHash = result.proofHash;
			if (n % 12 === 0 || n === 1)
				console.info("ABC_ENDURANCE_TAU", {
					cursor: n,
					snapshots,
					recomputed,
					operations,
					peakBytes,
				});
		}
		expect(snapshots).toBe(580);
		expect(recomputed).toBe(4);
		for (const action of ["STOP", "VERIFY_STOP"] as const) {
			const stopped = await runEnduranceWake(cold(), {
				action,
				interrupt48: false,
				beforeCommit: () => false,
			});
			expect(stopped).toMatchObject({
				cursor: 144,
				code: action === "STOP" ? "STOPPED" : "VERIFIED_STOP",
				snapshots: 0,
				operations: 0,
				proofHash: lastHash,
			});
		}
		expect(cold().counts()).toEqual({
			batches: 144,
			decisions: 1728,
			operations,
		});
		expect(cold().read()).toMatchObject({
			control: { state: "halted", stopped: true, cursor: 144 },
		});
	},
	45 * 60_000,
);

const quick: WakeOptions = {
	action: "STEP",
	interrupt48: false,
	beforeCommit: () => true,
	compute: (_, previous) => syntheticReference(previous.control.cursor),
};
it("P1.7f V1: first three oracle proofs and economic controls survive cold storage", async () => {
	const { storage } = createSqliteStorage();
	for (let i = 0; i < 3; i++) {
		const result = await runEnduranceWake(new AbcJournal(storage), quick);
		expect(result).toMatchObject({
			code: "COMMITTED",
			proofHash: hashCanonical(oracle.proofs[i]),
			cursor: i + 1,
			operations: [5, 5, 10][i],
		});
	}
	expect(new AbcJournal(storage).counts()).toEqual({
		batches: 3,
		decisions: 36,
		operations: 20,
	});
});

it.each([1e-12, NaN])(
	"P1.7f V1: indicator deviation %s cannot publish even a single decision",
	async (delta) => {
		const { storage } = createSqliteStorage();
		const journal = new AbcJournal(storage);
		let admitted = false;
		const result = await runEnduranceWake(journal, {
			...quick,
			beforeCommit: () => {
				admitted = true;
				return true;
			},
			compute: () => {
				const inputs = syntheticReference(0);
				const btc = inputs.indicators["BTC-USD"]!;
				const current = btc.at(-1)!;
				inputs.indicators["BTC-USD"] = [
					...btc.slice(0, -1),
					{ ...current, atr: current.atr + delta },
				];
				return inputs;
			},
		});
		expect(admitted).toBe(false);
		expect(result).toMatchObject({
			code: "MISMATCH",
			proofHash: "",
			cursor: 0,
		});
		expect(journal.counts()).toEqual({
			batches: 0,
			decisions: 0,
			operations: 0,
		});
		expect(new AbcJournal(storage).read()).toMatchObject({
			control: { state: "halted", stopped: true },
		});
	},
);

it("P1.7f V2: STOP during computation wins over a verified preparation", async () => {
	const { storage } = createSqliteStorage();
	const journal = new AbcJournal(storage);
	const result = await runEnduranceWake(journal, {
		...quick,
		compute: () => {
			new AbcJournal(storage).stop("halted", "STOPPED");
			return syntheticReference(0);
		},
	});
	expect(result).toMatchObject({ code: "STOPPED", cursor: 0, proofHash: "" });
	expect(journal.counts()).toEqual({ batches: 0, decisions: 0, operations: 0 });
	expect(new AbcJournal(storage).read()).toMatchObject({
		control: { state: "halted", stopped: true },
	});
});

it("P1.7f V2: final budget gate receives the verified hash but can still block the transaction", async () => {
	const { storage } = createSqliteStorage();
	const journal = new AbcJournal(storage);
	const checked: string[] = [];
	const result = await runEnduranceWake(journal, {
		...quick,
		beforeCommit: (hash) => {
			checked.push(hash);
			return false;
		},
	});
	expect(checked).toEqual([hashCanonical(oracle.proofs[0])]);
	expect(result).toMatchObject({
		code: "BUDGET_LIMIT",
		cursor: 0,
		proofHash: "",
	});
	expect(journal.counts()).toEqual({ batches: 0, decisions: 0, operations: 0 });
});

it("P1.7f V2: cold recovery rejects incomplete durable proof before computation", async () => {
	const { db, storage } = createSqliteStorage();
	const journal = new AbcJournal(storage);
	expect((await runEnduranceWake(journal, quick)).code).toBe("COMMITTED");
	db.exec("DELETE FROM abc_operations WHERE revision=1");
	let computed = false;
	const result = await runEnduranceWake(new AbcJournal(storage), {
		...quick,
		compute: () => {
			computed = true;
			return syntheticReference(1);
		},
	});
	expect(result.code).toBe("CONFLICT");
	expect(computed).toBe(false);
	expect(journal.counts().decisions).toBe(12);
});

it.each(["proofHash", "equity"])(
	"P1.7f V2: validates restored %s against the pinned proof before any new calculation",
	async (field) => {
		const { storage } = createSqliteStorage();
		const first = await runEnduranceWake(new AbcJournal(storage), quick);
		const journal = new AbcJournal(storage);
		const restored = journal.read();
		if (restored === "CONFLICT") throw Error("FIXTURE");
		for (const book of Object.values(restored.books))
			expect(book).toMatchObject({ proofHash: first.proofHash });
		// Even an internally consistent read is not enough without the SWI oracle.
		restored.books.B = {
			...(restored.books.B as object),
			[field]: "different",
		};
		journal.read = () => restored;
		const result = await runEnduranceWake(journal, quick);
		expect(result).toMatchObject({
			code: "CONFLICT",
			cursor: 1,
			snapshots: 0,
			proofHash: "",
		});
		expect(journal.counts()).toMatchObject({ batches: 1, decisions: 12 });
	},
);

it("P1.7f V2: missing storage never falls back to an empty book", async () => {
	const { storage } = createSqliteStorage();
	const journal = new AbcJournal(storage);
	journal.read = () => {
		throw Error("IO");
	};
	const result = await runEnduranceWake(journal, quick);
	expect(result).toMatchObject({
		code: "STORAGE_UNAVAILABLE",
		snapshots: 0,
		proofHash: "",
	});
	expect(journal.counts()).toEqual({ batches: 0, decisions: 0, operations: 0 });
});
