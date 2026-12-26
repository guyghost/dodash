import { pathToFileURL } from "node:url";
import { runDurableMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import {
	clockHttpServer,
	clockWall,
	listen,
	requireWallHost,
	runtime,
} from "./clock-cloud-server-http.mjs";
import { createClockCloudChannel } from "./clock-cloud-wire.mjs";

const WALL = "P2.1x-v1",
	INJECTED = "P2.1x-injected-v1";
// There is no request option to select the clock, session, or portfolio. The
// injected identity can only be constructed by a local import, never by HTTP.
export function createClockCloudServer({ session = WALL, run } = {}) {
	const host = runtime();
	if (run === undefined) {
		if (session !== WALL) throw Error("REFUSED");
		requireWallHost(host);
	} else if (session !== INJECTED || typeof run !== "function")
		throw Error("REFUSED");
	return clockHttpServer(
		host,
		createClockCloudChannel(session, host.bootId),
		run
			? async (signal, mirror) => ({ trace: await run(signal, mirror) })
			: (signal, mirror) => clockWall(runDurableMarketClock, signal, mirror),
	);
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (process.argv.length !== 2) throw Error("REFUSED");
	listen(createClockCloudServer());
}
