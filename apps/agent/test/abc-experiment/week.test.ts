import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	createPaperAbcExperiment,
	type ExperimentReport,
	ABC_EXPERIMENT as grid,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import { createExperimentReference, experimentReplies } from "./fixture.js";
import { readExperimentReport } from "./report.js";
import { localExperimentEffects } from "./runtime.js";
import { ExperimentStorage } from "./storage.js";

it.runIf(process.env.ABC_EXPERIMENT_WEEK === "1")(
	"V2/V3: seven durable UTC prefixes survive cold restart, dropped acknowledgements and open risk at the end",
	async () => {
		const reference = await createExperimentReference();
		const dir = mkdtempSync(join(tmpdir(), "abc-week-")),
			file = join(dir, "local.sqlite");
		let db = new DatabaseSync(file),
			now = grid.startAt - 1;
		const network = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValue(Error("NETWORK_FORBIDDEN"));
		try {
			let storage = new ExperimentStorage(db);
			const open = () => {
				const io = localExperimentEffects(
					storage,
					() => now,
					experimentReplies,
					reference,
				);
				return createPaperAbcExperiment({
					...io,
					commit: (...args) => {
						const code = io.commit(...args);
						return code === "COMMIT_OK" && args[0].control.cursor === 289
							? "COMMIT_UNKNOWN"
							: code;
					},
				});
			};
			let actor = open();
			expect((await actor.send({ type: "PREPARE" })).code).toBe("READY");
			expect((await actor.send({ type: "SIMULATE" })).code).toBe("INIT_OK");
			expect(readExperimentReport(storage, 1).status).toBe("INCOMPLETE");
			const reports: Extract<ExperimentReport, { status: "REPORT_READY" }>[] =
				[];
			const totals = { A: 0, B: 0, C: 0 };
			for (let cursor = 0; cursor < grid.count; cursor++) {
				now = grid.firstClose + cursor * grid.intervalMs + 60000;
				const result = await actor.send({ type: "TICK" });
				expect(result.code, `cursor ${cursor}`).toBe(
					cursor === 289 ? "RECOVERED" : "COMMIT_OK",
				);
				expect(result.cursor).toBe(cursor + 1);
				if (result.cursor % 288) continue;
				const day = result.cursor / 288,
					report = readExperimentReport(storage, day);
				if (report.status !== "REPORT_READY")
					throw Error(`J${day}: ${report.status}`);
				reports.push(report);
				expect(report.closeAt).toBe(grid.startAt + day * 86400000);
				expect(report.arms.A.open).toBeGreaterThan(0);
				for (const arm of ["A", "B", "C"] as const) {
					const r = report.arms[arm];
					expect(r.pending).toBeGreaterThan(0);
					totals[arm] += r.dailyNet;
					expect(totals[arm]).toBeCloseTo(r.cumulativeNet, 8);
					expect(r.realized + r.unrealized).toBeCloseTo(r.cumulativeNet, 7);
					expect(r.fees).toBeGreaterThan(0);
				}
				if (day === 1) {
					db.close();
					db = new DatabaseSync(file);
					storage = new ExperimentStorage(db);
					actor = open();
					expect(await actor.send({ type: "RECOVER" })).toMatchObject({
						cursor: 288,
						state: "waiting",
					});
				}
			}
			expect(actor.snapshot().state).toBe("ended");
			expect((await actor.send({ type: "STOP" })).code).toBe("ENDED");
			for (const report of reports)
				expect(readExperimentReport(storage, report.day)).toEqual(report);
			expect(reports).toHaveLength(7);
			const history = storage.history(grid.count)!;
			expect(
				history.batches.reduce(
					(n, b) => n + b.rows.A.length + b.rows.B.length + b.rows.C.length,
					0,
				),
			).toBe(24192);
			expect(
				db.prepare("SELECT COUNT(*) AS n FROM experiment_operations").get()?.n,
			).toBe(259);
			db.exec("UPDATE experiment_books SET revision=2015 WHERE arm='C'");
			expect(readExperimentReport(storage, 1).status).toBe("INVALID");
			expect(network).not.toHaveBeenCalled();
		} finally {
			network.mockRestore();
			db.close();
			rmSync(dir, { recursive: true, force: true });
		}
	},
	180000,
);
