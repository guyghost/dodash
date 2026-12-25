import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { advancePortfolioStep } from "./portfolio-step.mjs";

it("V3: two genuine fills, five isolated trials and only one complete publication", () => {
	const root = mkdtempSync(join(tmpdir(), "stop-portfolio-"));
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	const base = join(root, "base"),
		dir = join(root, "out"),
		dbPath = join(base, "settlement.sqlite");
	const run = (name, ...args) =>
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, `${name}-bench.mjs`), ...args],
			{ encoding: "utf8", stdio: "pipe", timeout: 225000 },
		);
	run("reconcile", base);
	const original = readFileSync(dbPath);
	const report = JSON.parse(run("portfolio", dbPath, dir));
	expect(readFileSync(dbPath).equals(original)).toBe(true);
	expect(report.fills.map((x) => x.product)).toEqual(["ETH-USD", "XRP-USD"]);
	expect(report.timing.deliveryMs).toBeGreaterThanOrEqual(
		report.timing.computeMs,
	);
	const next = JSON.parse(readFileSync(join(dir, "16.json"))).book;
	for (const { product, quantity } of report.fills)
		expect(next.pockets[product].portfolio.positionQuantity).toBe(quantity);
	const db = new DatabaseSync(join(dir, "portfolio.sqlite"), {
		readOnly: true,
	});
	try {
		expect(db.prepare("SELECT count(*) n FROM portfolio_journal").get().n).toBe(
			25,
		);
		expect(
			db
				.prepare("SELECT id,productId FROM portfolio_exit ORDER BY id,seq")
				.all()
				.map((row) => [row.id, row.productId]),
		).toEqual([
			["both", "ETH-USD"],
			["both", "XRP-USD"],
			["eth", "ETH-USD"],
			["shallow", "XRP-USD"],
			["xrp", "XRP-USD"],
		]);
		for (const row of db.prepare("SELECT id,state FROM portfolio_head").all()) {
			const state = JSON.parse(row.state);
			expect(state.book.hash).toBe(report.hashes[row.id === "control" ? 2 : 1]);
			if (row.id === "shallow") {
				expect(state.locals["ETH-USD"].position.quantity).toBe(
					next.pockets["ETH-USD"].portfolio.positionQuantity,
				);
				expect(state.locals["XRP-USD"].position).toBeNull();
			}
		}
	} finally {
		db.close();
	}
	expect(() => run("portfolio", dbPath, dir)).toThrow(/EEXIST/);
	const corrupt = new DatabaseSync(dbPath);
	try {
		corrupt.exec(
			"UPDATE reconcile_journal SET snapshot=snapshot||' ' WHERE id='crossing' AND seq=2",
		);
	} finally {
		corrupt.close();
	}
	const other = join(root, "bad");
	expect(() => run("portfolio", dbPath, other)).toThrow(/INVALID_SNAPSHOT/);
	expect(existsSync(other)).toBe(false);
}, 270000);
it("V3: refuses unproven parents and steps outside 15–16", async () => {
	await expect(advancePortfolioStep("{}", 16)).rejects.toThrow(
		"INVALID_SNAPSHOT",
	);
	await expect(advancePortfolioStep("{}", 17)).rejects.toThrow("INVALID_STEP");
});
