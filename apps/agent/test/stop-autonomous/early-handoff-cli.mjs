// node early-handoff-cli.mjs [--scenario NAME] [--delay-ms N] | --interactive
import { runEarlyHandoff } from "./early-handoff.mjs";

async function run(args) {
	if (args.length === 1 && args[0] === "--interactive")
		return runEarlyHandoff("INTERACTIVE");
	let scenario = "NOMINAL",
		delay = "0";
	if (args[0] === "--scenario" && args.length >= 2)
		[, scenario] = args.splice(0, 2);
	if (args[0] === "--delay-ms" && args.length >= 2)
		[, delay] = args.splice(0, 2);
	if (
		args.length ||
		scenario === "INTERACTIVE" ||
		!/^(?:0|[1-9]\d{0,6})$/.test(delay)
	)
		throw Error("BLOCKED");
	return runEarlyHandoff(scenario, Number(delay));
}

if (import.meta.main) {
	try {
		const report = await run(process.argv.slice(2));
		console.log(JSON.stringify(report));
		process.exitCode = report.phase === "complete" ? 0 : 1;
	} catch {
		console.log(
			JSON.stringify({
				phase: "failed",
				reason: "BLOCKED",
				authorization: "NOT_AUTHORIZED",
			}),
		);
		process.exitCode = 2;
	}
}
