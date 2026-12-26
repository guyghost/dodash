import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialStopMarketClockCloud,
	resolveStopMarketClockCloud,
} from "@dodash/models";
import { marketClockReport } from "../../scripts/paper-stop-market-clock-report.mjs";
import { verifyClockRun } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { openMarketRelay } from "../../scripts/paper-stop-market-relay-store.mjs";
import { frameEvent } from "./clock-cloud-validate.mjs";

const files = {
	source: "engine-source.json",
	checkpoint: "engine-11.json",
	step: "engine-12.json",
	manifest: "engine-trace.json",
};
function check(ok) {
	if (!ok) throw Error("INVALID_JOURNAL");
}
function exact(value, fields) {
	check(same(Object.keys(value).sort(), fields.split(" ").sort()));
}
function save(dir, file, value) {
	writeFileSync(join(dir, file), JSON.stringify(value), {
		flag: "wx",
		mode: 0o600,
		flush: true,
	});
}

// Rebuild the durable decisions before writing. The transport validator checks
// the synthetic inputs and digests; only Node verifies the native economics.
function validate(proof) {
	const { session, runtime, frames, seal, state } = proof;
	exact(proof, "session runtime frames seal state");
	exact(runtime, "node platform arch bootId");
	const mode = session === "P2.1x-v1" ? "WALL" : "INJECTED";
	check(Array.isArray(frames) && frames.length === 249);
	let cloud = initialStopMarketClockCloud();
	function advance(event, status) {
		cloud = resolveStopMarketClockCloud(cloud, event);
		check(cloud.status === status);
	}
	advance({ type: "RESERVE", session, mode }, "reserved");
	advance({ type: "READY", protocol: "P2.1x-v1", ...runtime }, "running");
	for (const frame of [...frames, seal]) {
		check(Buffer.byteLength(JSON.stringify(frame)) <= 2 * 1024 * 1024);
		const sealing = frame === seal;
		advance(
			frameEvent(cloud, frames, frame, sealing),
			sealing ? "sealed" : "pending",
		);
		if (!sealing)
			advance(
				{
					type: "SYNCED",
					session,
					bootId: runtime.bootId,
					seq: frame.seq,
					digest: frame.digest,
				},
				"running",
			);
	}
	advance({ type: "STOPPED", destroyed: true, verified: true }, "ended");
	check(cloud.code === "MATCH" && same(cloud, state));
}

/** Offline-only export reader. The destination must not already exist. */
export async function replayClockCloud(proof, dir, signal) {
	try {
		const evidence = structuredClone(proof);
		check(same(evidence, JSON.parse(JSON.stringify(evidence))));
		validate(evidence);
		const { frames, seal } = evidence;
		mkdirSync(dir, { mode: 0o700 });
		for (const [key, file] of Object.entries(files))
			save(dir, file, frames[0].data[key]);
		const store = openMarketRelay(join(dir, "relay.sqlite"));
		try {
			for (const {
				data: { event, payload },
			} of frames.slice(1))
				store.append(event, payload);
			check(
				store.events().length === 248 &&
					same(store.read(), evidence.state.relay),
			);
		} finally {
			store.close();
		}
		save(dir, "clock-trace.json", seal.data.trace);
		const verified = await verifyClockRun(dir, signal);
		check(
			verified.state.status === "ended" &&
				verified.state.code === "PASS" &&
				verified.state.relay.code === "MATCH",
		);
		check(same(verified.state.relay, evidence.state.relay));
		return marketClockReport(verified);
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}
