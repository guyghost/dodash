import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { clockSimulation } from "../../scripts/paper-stop-market-clock-injected.mjs";
import { marketClockReport } from "../../scripts/paper-stop-market-clock-report.mjs";
import { runInjectedMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { T } from "../../scripts/paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "../../scripts/paper-stop-market-window-engine.mjs";
import { windowCandles } from "../../scripts/paper-stop-market-window-fixture.mjs";
import { replayClockCloud } from "./clock-cloud-replay.mjs";
import { frameDigest, genesis, makeFrame } from "./clock-cloud-wire.mjs";

const root = mkdtempSync(join(tmpdir(), "clock-cloud-replay-"));
let proof, report;
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeAll(async () => {
	const source = mkdtempSync(join(root, "source-"));
	const session = "P2.1x-injected-v1",
		bootId = randomUUID();
	const runtime = {
		node: process.versions.node,
		platform: process.platform,
		arch: process.arch,
		bootId,
	};
	const frames = [];
	const make = (kind, data) =>
		makeFrame(
			session,
			bootId,
			frames.length + 1,
			frames.at(-1)?.digest ?? genesis,
			kind,
			data,
		);
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), source);
	const result = await runInjectedMarketClock(
		source,
		clockSimulation(),
		undefined,
		(kind, data) => frames.push(make(kind, data)),
	);
	report = marketClockReport(result);
	const trace = JSON.parse(
		readFileSync(join(source, "clock-trace.json"), "utf8"),
	);
	const seal = make("SEAL", { trace, acks: frames.map(() => 0) });
	const state = {
		status: "ended",
		code: "MATCH",
		mode: "INJECTED",
		session,
		bootId,
		seq: 250,
		digest: seal.digest,
		ack: null,
		relay: result.state.relay,
		saleSeq: frames.find((f) => f.data.event?.fill)?.seq,
		prefix: null,
	};
	proof = JSON.stringify({ session, runtime, frames, seal, state });
	// No disk from the source session survives the simulated container shutdown.
	rmSync(source, { recursive: true });
}, 240000);

it("reconstructs private evidence and matches a fresh economic replay only in a new directory", async () => {
	const dir = join(root, "new");
	const actual = await replayClockCloud(JSON.parse(proof), dir);
	expect(actual).toEqual(report);
	expect(actual).toMatchObject({
		mode: "INJECTED",
		code: "PASS",
		relay: "MATCH",
		observations: 120,
	});
	expect(statSync(dir).mode & 0o777).toBe(0o700);
	expect(readdirSync(dir).sort()).toEqual([
		"clock-trace.json",
		"engine-11.json",
		"engine-12.json",
		"engine-source.json",
		"engine-trace.json",
		"relay.sqlite",
	]);
	for (const name of readdirSync(dir))
		expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
	await expect(replayClockCloud(JSON.parse(proof), dir)).rejects.toThrow(
		"INVALID_JOURNAL",
	);
}, 240000);

function rehash(p) {
	let previous = genesis;
	for (const frame of [...p.frames, p.seal]) {
		frame.previous = previous;
		frame.digest = frameDigest(frame);
		previous = frame.digest;
	}
	p.state.digest = previous;
}
it.each([
	[
		"unconfirmed shutdown",
		(p) => {
			p.state.status = "sealed";
		},
	],
	[
		"sale sequence",
		(p) => {
			p.state.saleSeq--;
		},
	],
	[
		"runtime",
		(p) => {
			p.runtime.node = "20.0.0";
		},
	],
	[
		"unknown fields",
		(p) => {
			p.runtime.protocol = p.session;
		},
	],
	[
		"missing frame",
		(p) => {
			p.frames.pop();
		},
	],
	[
		"wrong parent",
		(p) => {
			p.frames[5].previous = genesis;
		},
	],
	[
		"wrong digest",
		(p) => {
			p.frames[12].digest = genesis;
		},
	],
	[
		"rehashed source",
		(p) => {
			p.frames[0].data.source.start++;
			rehash(p);
		},
	],
	[
		"rehashed connector",
		(p) => {
			p.frames.find((f) => f.data.payload).data.payload.reverse();
			rehash(p);
		},
	],
	[
		"rehashed late ACK",
		(p) => {
			p.seal.data.acks[2] = 501;
			rehash(p);
		},
	],
	[
		"rehashed incomplete trace",
		(p) => {
			p.seal.data.trace.events.pop();
			rehash(p);
		},
	],
	[
		"unbound relay",
		(p) => {
			p.state.relay.rejected = false;
		},
	],
])(
	"rejects %s before creating any file",
	async (_, change) => {
		const p = JSON.parse(proof),
			dir = join(root, "invalid");
		change(p);
		await expect(replayClockCloud(p, dir)).rejects.toThrow("INVALID_JOURNAL");
		expect(existsSync(dir)).toBe(false);
	},
	30000,
);
