import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished } from "vitest";
import {
	genesis,
	makeFrame,
} from "../test/stop-container/clock-cloud-wire.mjs";
import { validateRemoteCheckpoint } from "../test/stop-container/clock-remote-witness.mjs";
import { checkpointSupervisor } from "./paper-stop-market-clock-checkpoint.mjs";
import { clockSimulation } from "./paper-stop-market-clock-injected.mjs";
import {
	runInjectedCheckpointMarketClock,
	verifyClockRun,
} from "./paper-stop-market-clock-runner.mjs";
import { T } from "./paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "clock-checkpoint-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const effects = clockSimulation(),
		controller = new AbortController();
	const identity = {
		object: "P2.1y2-injected-v1",
		at: T,
		version: randomUUID(),
		image: `sha256:${"b".repeat(64)}`,
		bootId: randomUUID(),
	};
	const frames = [],
		phases = [];
	const now = () => effects.sample().now;
	function mirror(kind, data) {
		const frame = makeFrame(
			"P2.1x-injected-v1",
			identity.bootId,
			frames.length + 1,
			frames.at(-1)?.digest ?? genesis,
			kind,
			data,
		);
		frames.push(frame);
		const { session, bootId, seq, digest } = frame;
		return { session, bootId, seq, digest, ackAt: now() };
	}
	function progress(phase) {
		phases.push([phase, frames.length]);
	}
	const options = {
		dir,
		identity,
		mode: "INJECTED",
		signal: controller.signal,
		mirror,
		now,
		progress,
	};
	return { options, frames, phases, controller, effects };
}

it("V5 observes while the isolated prefix runs, freezes only ACK 248 and agrees with a separate cold replay after ACK 249", async () => {
	const { options, frames, phases, effects } = fixture();
	const { dir, signal, mirror, identity, progress } = options;
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), dir);
	// Virtual time would pass 10 minutes in a few CPU milliseconds. Give the
	// real child a scheduling turn at each virtual wait, not in the live runner.
	const wait = effects.wait;
	effects.wait = async (due, job) => {
		if (due >= T + 300000 && !phases.some(([name]) => name === "CHECKPOINT"))
			await sleep(1000);
		return wait(due, job);
	};
	const { proof, checkpoint } = await runInjectedCheckpointMarketClock(
		dir,
		effects,
		signal,
		mirror,
		identity,
		progress,
	);
	expect(phases.map(([name]) => name)).toEqual([
		"OPEN",
		"CHECKPOINT",
		"PUBLISH_ACK",
		"FREEZE",
		"CAUGHT_UP",
		"VERIFIED_ACK",
	]);
	expect(phases[0][1]).toBe(2);
	expect(phases[1][1]).toBeGreaterThan(3);
	expect(phases[1][1]).toBeLessThan(248);
	expect(phases.slice(2).map(([, n]) => n)).toEqual([248, 248, 248, 249]);
	expect(effects.counts()).toEqual({ reads: 120, cleaned: 2 });
	expect(frames[245].data.event.fill).not.toBeNull();
	expect(checkpoint.prefix.head).toBe(frames[1].digest);
	expect(checkpoint.frozen.head).toBe(frames[247].digest);
	expect(checkpoint.verifiedDigest).toBe(frames[248].digest);
	const cold = await verifyClockRun(dir, signal);
	expect(cold.traceHash).toBe(proof.traceHash);
	expect(cold.state.relay.hash).toBe(checkpoint.frozen.bookHash);
	expect(cold.state.code).toBe("PASS");
	expect(() =>
		validateRemoteCheckpoint(checkpoint, identity, { frames }),
	).toThrow("INVALID_PROOF");
}, 240000);

it.each(["missing", "wrong boot", "future", "expired"])(
	"V4 rejects %s prefix confirmation before spawning an independent verifier",
	async (fault) => {
		const { options, effects } = fixture();
		const v = checkpointSupervisor({
			...options,
			mirror: async (...args) => {
				const ack = options.mirror(...args);
				if (fault === "missing") return;
				if (fault === "wrong boot") ack.bootId = randomUUID();
				if (fault === "future") ack.ackAt++;
				if (fault === "expired") await effects.elapse(810000 - 73205);
				return ack;
			},
		});
		onTestFinished(v.close);
		await expect(v.confirm("PREFIX", {})).rejects.toThrow(
			fault === "expired" ? "EXPIRED" : "UNCERTAIN",
		);
		expect(v.result).toThrow();
	},
);
it("V4 STOP during OPEN preempts an isolated child and refuses delayed verification", async () => {
	const { options, controller } = fixture();
	const v = checkpointSupervisor(options);
	onTestFinished(v.close);
	await v.confirm("PREFIX", {});
	await v.confirm("RELAY", {
		event: { type: "START", sessionId: "clock-INJECTED" },
	});
	controller.abort();
	expect(v.signal.aborted).toBe(true);
	await expect(v.verify(() => {})).rejects.toThrow("STOP");
	expect(v.result).toThrow("STOP");
});
it("V4 a foreign WALL identity cannot be promoted by injected effects", () => {
	const { options } = fixture();
	expect(() =>
		checkpointSupervisor({
			...options,
			identity: { ...options.identity, object: "P2.1y2-v1" },
		}),
	).toThrow("INVALID_CONFIG");
});
