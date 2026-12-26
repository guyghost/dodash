import { pathToFileURL } from "node:url";
import { runCheckpointMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import {
	clockHttpServer,
	clockWall,
	listen,
	requireWallHost,
	runtime,
} from "./clock-cloud-server-http.mjs";
import { createClockCheckpointChannel } from "./clock-cloud-wire.mjs";

// The DO owns actual tick and launch admission. This parser binds the private
// identity bytes to this boot; the body cannot choose the profile or deadline.
function identity({ object, at, version, image, bootId }, host) {
	if (
		object !== "P2.1y2-v1" ||
		bootId !== host.bootId ||
		!Number.isSafeInteger(at) ||
		at % 60000 !== 0 ||
		at < Date.UTC(2026, 11, 26) ||
		at >= Date.UTC(2026, 11, 28) ||
		Date.now() < at ||
		typeof version !== "string" ||
		!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			version,
		) ||
		typeof image !== "string" ||
		!/^sha256:[a-f0-9]{64}$/.test(image) ||
		image === `sha256:${"0".repeat(64)}`
	)
		throw Error("INVALID_BODY");
	return Object.freeze({ object, at, version, image, bootId });
}
export function createClockCheckpointServer() {
	const host = runtime();
	requireWallHost(host);
	return clockHttpServer(
		host,
		createClockCheckpointChannel(host.bootId),
		(signal, mirror, start) =>
			clockWall(runCheckpointMarketClock, signal, mirror, start),
		(value) => identity(value, host),
	);
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (process.argv.length !== 2) throw Error("REFUSED");
	listen(createClockCheckpointServer());
}
