import { marketClockReport } from "./paper-stop-market-clock-report.mjs";
import {
	runMarketClock,
	verifyClockRun,
} from "./paper-stop-market-clock-runner.mjs";

const controller = new AbortController();
const stop = () => controller.abort();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
	const [command, dir] = process.argv.slice(2);
	if (
		typeof globalThis.fetch !== "undefined" ||
		process.argv.length !== 4 ||
		!dir ||
		!["--wall-once", "report"].includes(command)
	)
		throw Error("INVALID_SEQUENCE");
	const trace = await (command === "report" ? verifyClockRun : runMarketClock)(
		dir,
		controller.signal,
	);
	const report = marketClockReport(trace);
	console.log(JSON.stringify(report, null, 2));
	if (report.code !== "PASS" || controller.signal.aborted) process.exitCode = 1;
} catch {
	console.error(controller.signal.aborted ? "STOP" : "CLOCK_CHECK_FAILED");
	process.exitCode = 1;
} finally {
	process.off("SIGINT", stop);
	process.off("SIGTERM", stop);
}
