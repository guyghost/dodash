import { setTimeout as sleep } from "node:timers/promises";
import {
	marketReplayReport,
	runMarketReplay,
} from "./paper-stop-market-replay-runner.mjs";
export async function marketReplayCommand(args) {
	const [mode, dir] = args;
	if (args.length !== 2 || !dir || dir.startsWith("-"))
		throw Error("INVALID_COMMAND");
	if (mode === "report") return marketReplayReport(dir);
	if (mode !== "--public-once") throw Error("INVALID_COMMAND");
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		return await runMarketReplay(dir, {
			now: Date.now,
			sleep,
			request: fetch,
			publicOnce: true,
			signal: controller.signal,
		});
	} finally {
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
	}
}
if (import.meta.main) {
	try {
		const result = await marketReplayCommand(process.argv.slice(2));
		console.log(JSON.stringify(result, null, 2));
		if (result.status !== "ended") process.exitCode = 2;
	} catch (error) {
		console.error(
			["OUTSIDE_WINDOW", "INVALID_COMMAND"].includes(error.message)
				? error.message
				: "REFUSED",
		);
		process.exitCode = 1;
	}
}
