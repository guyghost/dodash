import { marketRelaySegment } from "./paper-stop-market-relay-runner.mjs";

try {
	if (process.argv.length !== 5 || typeof globalThis.fetch !== "undefined")
		throw Error("INVALID_SOURCE");
	const result = await marketRelaySegment(...process.argv.slice(2));
	process.stdout.write(JSON.stringify(result));
} catch {
	process.exitCode = 1;
}
