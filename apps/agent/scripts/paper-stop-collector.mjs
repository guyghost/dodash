import { pathToFileURL } from "node:url";
import { createCollectorEngine } from "./paper-stop-collector-engine.mjs";
import { createCollectorMarket } from "./paper-stop-collector-market.mjs";
import {
	collectorReport,
	runStopCollector,
} from "./paper-stop-collector-runner.mjs";

export async function runCollectorCommand(args) {
	const [mode, file] = args;
	if (
		args.length !== 2 ||
		!file ||
		file.startsWith("-") ||
		!["report", "--public-once"].includes(mode)
	)
		throw Error("INVALID_COMMAND");
	if (mode === "report") return collectorReport(file);
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		return await runStopCollector(file, {
			market: createCollectorMarket,
			engine: createCollectorEngine,
			signal: controller.signal,
			publicOnce: true,
		});
	} finally {
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
	}
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		const report = await runCollectorCommand(process.argv.slice(2));
		console.log(JSON.stringify(report, null, 2));
		if (report.status !== "ended") process.exitCode = 2;
	} catch (error) {
		console.error(
			["INVALID_COMMAND", "OUTSIDE_WINDOW", "REFUSED"].includes(error.message)
				? error.message
				: "COLLECTOR_ERROR",
		);
		process.exitCode = 1;
	}
}
