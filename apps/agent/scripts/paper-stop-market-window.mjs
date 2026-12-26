import { setTimeout as sleep } from "node:timers/promises";
import {
	marketWindowReport,
	runMarketWindow,
} from "./paper-stop-market-window-runner.mjs";

export async function marketWindowCommand(args) {
	const [mode, dir] = args;
	if (args.length !== 2 || !dir || dir.startsWith("-"))
		throw Error("INVALID_COMMAND");
	if (mode === "report") return marketWindowReport(dir);
	if (mode !== "--public-once") throw Error("INVALID_COMMAND");
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
	try {
		return await runMarketWindow(dir, {
			publicOnce: true,
			request: fetch,
			now: Date.now,
			sleep,
			signal: controller.signal,
		});
	} finally {
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
	}
}
if (import.meta.main) {
	try {
		const report = await marketWindowCommand(process.argv.slice(2));
		console.log(JSON.stringify(report, null, 2));
		if (report.status !== "ended") process.exitCode = 2;
	} catch (error) {
		console.error(
			["OUTSIDE_WINDOW", "INVALID_COMMAND"].includes(error.message)
				? error.message
				: "REFUSED",
		);
		process.exitCode = 1;
	}
}
