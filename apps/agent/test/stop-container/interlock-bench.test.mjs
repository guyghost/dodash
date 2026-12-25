import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

const cli = join(import.meta.dirname, "interlock-bench.mjs");
function execute(...args) {
	return spawnSync(process.execPath, [cli, ...args], {
		encoding: "utf8",
		timeout: 150000,
	});
}

it("V3: refuses an ambiguous command or an existing directory before computing", () => {
	expect(execute("a", "b").stderr).toContain("INVALID_COMMAND");
	expect(execute(import.meta.dirname).stderr).toContain("EEXIST");
});

it("V3: C runs separately; durable crossing wins once and the untouched control accepts revision 13", () => {
	const dir = mkdtempSync(join(tmpdir(), "interlock-"));
	try {
		const target = join(dir, "run");
		const result = execute(target);
		expect(result.status, result.stderr).toBe(0);
		const { scenarios, computeMs } = JSON.parse(result.stdout);
		expect(computeMs).toBeGreaterThan(0);
		const db = new DatabaseSync(join(target, "projection.sqlite"), {
			readOnly: true,
		});
		try {
			expect(db.prepare("PRAGMA integrity_check").get().integrity_check).toBe(
				"ok",
			);
			const exits = db
				.prepare("SELECT runId,seq,exit FROM interlock_exit")
				.all();
			expect(exits).toHaveLength(1);
			expect(exits[0]).toMatchObject({ runId: "crossing", seq: 3 });
			expect(JSON.parse(exits[0].exit)).toEqual(scenarios[0].exit);
			expect(scenarios[0].exit).toMatchObject({
				productId: "SOL-USD",
				revision: 12,
				vwap: 165,
			});
			expect(scenarios[1].exit).toBeNull();
			for (const row of scenarios) {
				const events = db
					.prepare(
						"SELECT event FROM interlock_journal WHERE runId=? ORDER BY seq",
					)
					.all(row.id)
					.map((x) => JSON.parse(x.event).type);
				expect(events).toEqual(
					row.id === "crossing"
						? ["PUBLISH", "BEGIN", "BOOK"]
						: ["PUBLISH", "BEGIN", "BOOK", "RESULT"],
				);
				expect(row.deliveryMs).toBeGreaterThanOrEqual(computeMs);
				expect(row.withinCompute).toBe(
					row.bookStartMs >= 0 && row.bookCommittedByMs <= computeMs,
				);
			}
		} finally {
			db.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 160000);
