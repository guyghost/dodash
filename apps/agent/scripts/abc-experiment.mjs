// Operator-only offline rehearsal. No fetch, credentials, scheduler or live target.
import { createHash } from "node:crypto";
import {
	closeSync,
	linkSync,
	lstatSync,
	mkdtempSync,
	openSync,
	rmSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_EXPERIMENT,
	ABC_EXPERIMENT_LOCAL_ID,
	preparePaperAbcDispatch,
} from "@dodash/models";
import { readExperimentReport } from "../test/abc-experiment/report.ts";
import { ExperimentStorage } from "../test/abc-experiment/storage.ts";

const label = { scope: "LOCAL_SIMULATION", runId: ABC_EXPERIMENT_LOCAL_ID };
function prepare() {
	const { candidate, ...plan } = preparePaperAbcDispatch(
		ABC_EXPERIMENT,
		Date.now(),
	);
	return {
		scope: "OFFLINE_PREFLIGHT",
		...plan,
		candidateSha256: createHash("sha256").update(candidate).digest("hex"),
		firstDueUTC: new Date(plan.firstDueAt).toISOString(),
		lastDueUTC: new Date(plan.lastDueAt).toISOString(),
	};
}
async function loadSimulation() {
	// Resolve .js TypeScript imports only inside the local replay sources.
	const roots = [
		"../test/abc-experiment/",
		"../test/abc-endurance/",
		"../../../packages/backtest/",
	].map((p) => new URL(p, import.meta.url).href);
	const hook = registerHooks({
		resolve(specifier, context, next) {
			if (
				context.parentURL?.endsWith(".ts") &&
				roots.some((root) => context.parentURL.startsWith(root)) &&
				specifier.startsWith(".") &&
				specifier.endsWith(".js")
			)
				return next(`${specifier.slice(0, -3)}.ts`, context);
			return next(specifier, context);
		},
	});
	try {
		return await import("../test/abc-experiment/simulation.ts");
	} finally {
		hook.deregister();
	}
}
function exists(file) {
	return ["", "-journal", "-wal", "-shm"].some(
		(suffix) =>
			lstatSync(file + suffix, { throwIfNoEntry: false }) !== undefined,
	);
}
async function simulate(file) {
	if (exists(file)) return { status: "DESTINATION_EXISTS" };
	const { simulateExperimentWeek } = await loadSimulation();
	const dir = mkdtempSync(join(dirname(file), ".abc-week-"));
	try {
		const source = join(dir, "week.sqlite");
		closeSync(openSync(source, "wx", 0o600));
		const db = new DatabaseSync(source);
		let summary;
		try {
			summary = await simulateExperimentWeek(new ExperimentStorage(db));
		} finally {
			db.close();
		}
		// Publish only the closed, complete file. A concurrent creator wins, never overwrite it.
		if (exists(file)) return { status: "DESTINATION_EXISTS" };
		linkSync(source, file);
		return { status: "SIMULATED", ...summary };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
function report(file, day) {
	if (!lstatSync(file, { throwIfNoEntry: false })?.isFile())
		return { status: "INVALID" };
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		if (
			!db
				.prepare(
					"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='experiment_control'",
				)
				.get()
		)
			return { status: "INVALID" };
		const storage = new ExperimentStorage(db);
		return readExperimentReport(storage, day);
	} finally {
		db.close();
	}
}
async function main(args) {
	const [command, path, day] = args;
	if (command === "prepare" && args.length === 1) return [2, prepare()];
	if (path?.endsWith(".sqlite") && !path.startsWith("-")) {
		const file = resolve(path);
		if (command === "simulate" && args.length === 2) {
			const result = await simulate(file);
			return [result.status === "SIMULATED" ? 0 : 1, { ...label, ...result }];
		}
		if (command === "report" && args.length === 3 && /^[1-7]$/.test(day)) {
			const result = report(file, Number(day));
			return [
				result.status === "REPORT_READY"
					? 0
					: result.status === "INCOMPLETE"
						? 2
						: 1,
				{ ...label, ...result },
			];
		}
	}
	return [1, { ...label, status: "INVALID_ARGUMENTS" }];
}
if (import.meta.main) {
	const [code, result] = await main(process.argv.slice(2)).catch(() => [
		1,
		{ ...label, status: "INVALID" },
	]);
	console.log(JSON.stringify(result, null, 2));
	process.exitCode = code;
}
