import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";

it("V3: reopens both branches in fresh processes, with just one SOL sale and no second debit", () => {
	const root = mkdtempSync(join(tmpdir(), "reconcile-bench-"));
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, "new");
	const path = join(dir, "settlement.sqlite");
	const run = (name, ...args) =>
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, `reconcile-${name}.mjs`), ...args],
			{ encoding: "utf8", stdio: "pipe", timeout: 220000 },
		);
	const { scenarios, base } = JSON.parse(run("bench", dir));
	expect(scenarios.map((s) => s.directMatch)).toEqual([true, true]);
	expect(() => run("bench", dir)).toThrow(/EEXIST/);
	expect(() => run("resume", path, "crossing")).toThrow(/INVALID_SEQUENCE/);
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const ledger = db.prepare("SELECT id,exit FROM reconcile_exit").all();
		expect(ledger.map((r) => r.id)).toEqual(["crossing"]);
		const { broker, exit } = JSON.parse(ledger[0].exit);
		const gross = base.sol.positionQuantity * 165;
		expect(broker.fee).toBeCloseTo(gross * 0.0006, 12);
		const rows = db
			.prepare("SELECT snapshot FROM reconcile_journal ORDER BY id,seq")
			.all();
		expect(rows).toHaveLength(4);
		const books = rows.map((r) => JSON.parse(r.snapshot).book);
		for (const i of [0, 1]) {
			const control = books[i],
				corrected = books[i + 2];
			expect(corrected.revision).toBe(13 + i);
			for (const id of ["BTC-USD", "ETH-USD", "XRP-USD"])
				expect(corrected.pockets[id]).toEqual(control.pockets[id]);
			const sol = corrected.pockets["SOL-USD"];
			expect(sol.portfolio.cash).toBeCloseTo(
				base.sol.cash + gross - broker.fee,
				9,
			);
			expect(sol.fees).toBe(base.sol.fees + broker.fee);
			expect(sol.lastTradeAt).toBe(exit.slotAt + 30);
			expect(sol.portfolio.positionQuantity).toBe(0);
			expect(sol.protection).toBeNull();
		}
		for (const id of ["ETH-USD", "XRP-USD"])
			expect(books[3].pockets[id].pending).toMatchObject({
				side: "BUY",
				type: "LIMIT",
			});
	} finally {
		db.close();
	}
}, 230000);
