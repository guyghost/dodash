import { fork } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { clockSimulation } from "./paper-stop-market-clock-injected.mjs";
import { runInjectedMarketClock } from "./paper-stop-market-clock-runner.mjs";
import { relayDigest as hash, T } from "./paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "checkpoint-child-"));
const dir = mkdtempSync(join(root, "fixture-"));
const events = [],
	payloads = [];
let cold;
beforeAll(async () => {
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), dir);
	const trace = await runInjectedMarketClock(
		dir,
		clockSimulation(),
		undefined,
		async (kind, data) => {
			if (kind === "RELAY" && data.event.type !== "VERIFIED") {
				events.push(data.event);
				payloads.push(data.payload);
			}
		},
	);
	expect(trace.state.code).toBe("PASS");
	cold = trace.state.relay.hash;
}, 240000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
function run({
	first = { type: "OPEN", start: events[0] },
	mode = "INJECTED",
	directory = dir,
	change,
} = {}) {
	const child = fork(
		new URL("./paper-stop-market-clock-checkpoint-child.mjs", import.meta.url),
		[directory, mode],
		{
			env: {},
			execArgv: [
				"--no-experimental-fetch",
				"--permission",
				"--allow-fs-read=*",
				"--allow-worker",
			],
			serialization: "advanced",
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			timeout: 180000,
		},
	);
	const messages = [];
	return new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, messages }));
		child.on("message", (message) => {
			messages.push(message);
			if (message.type === "CHECKPOINT") {
				const second = structuredClone({ type: "FREEZE", events, payloads });
				change?.(second);
				child.send(second);
			}
		});
		child.send(first);
	});
}
const veto = { type: "VETO", code: "MISMATCH" };
const checkpoint = () => ({ type: "CHECKPOINT", hash: events[0].hash });
it("V5: matches independent cold replay through C14 in one read-only process", async () => {
	expect(await run()).toEqual({
		code: 0,
		messages: [checkpoint(), { type: "CAUGHT_UP", hash: cold }],
	});
}, 200000);
it("V4: rejects premature FREEZE, unexpected fields, wrong mode and substituted START", async () => {
	for (const options of [
		{ first: { type: "FREEZE", events, payloads } },
		{ first: { type: "OPEN", start: events[0], verified: true } },
		{ mode: "WALL" },
		{
			first: {
				type: "OPEN",
				start: { ...events[0], sourceHash: "0".repeat(64) },
			},
		},
	]) {
		expect(await run(options)).toEqual({ code: 1, messages: [veto] });
	}
}, 60000);
it("V4: refuses a rewritten prefix after CHECKPOINT", async () => {
	const directory = mkdtempSync(join(root, "changed-"));
	cpSync(dir, directory, { recursive: true });
	const change = () => writeFileSync(join(directory, "engine-12.json"), "{}");
	expect(await run({ directory, change })).toEqual({
		code: 1,
		messages: [checkpoint(), veto],
	});
}, 200000);
it.each([
	[
		"swapped START",
		({ events }) => {
			events[0].sessionId = "clock-WALL";
		},
	],
	[
		"gap",
		({ events, payloads }) => {
			events.splice(1, 2);
			payloads.splice(1, 2);
		},
	],
	[
		"quote",
		({ events }) => {
			events.find((e) => e.type === "BOOK").raw.levels[1][0].sz = "21";
		},
	],
	[
		"connector",
		({ events, payloads }) => {
			const i = events.findIndex((e) => e.type === "BEGIN");
			payloads[i][0][1].n = 2;
			events[i].connectorHash = hash(payloads[i]);
		},
	],
	[
		"omitted sale",
		({ events }) => {
			events.find((e) => e.fill).fill = null;
		},
	],
	[
		"rehashed exposure",
		({ events }) => {
			const last = events.at(-1);
			last.book.exposure["BTC-USD"] = 1;
			last.hash = hash(last.book);
		},
	],
])(
	"V4: rejects %s in the frozen suffix",
	async (_, change) => {
		expect(await run({ change })).toEqual({
			code: 1,
			messages: [checkpoint(), veto],
		});
	},
	200000,
);
