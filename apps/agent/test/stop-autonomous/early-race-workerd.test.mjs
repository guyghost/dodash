import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { earlyBundle } from "./early-bundle.mjs";
import { earlySyntheticServices } from "./early-egress-fixture.mjs";
import { earlyEndpoint } from "./early-engine-wire.mjs";
import { assertRaceRest } from "./early-race-workerd-rest.mjs";
import { localEarlyPair } from "./early-workerd.mjs";

const race = "V6-R2: real workerd alarms and independent STOP";
for (const { title, skew, expected } of [
	{ title: `${race}: TRANSFER`, skew: 0, expected: "STOP" },
	{ title: `${race}: REFUSAL`, skew: 0, expected: "STEP" },
	{
		title: "V6-E2: owner behind, fifth exchange in BUSY, C1 transfer and rest",
		skew: -10000,
		expected: "STOP",
	},
	{
		title:
			"V6-E2: owner ahead, fifth challenge substituted in BUSY, veto and rest",
		skew: 10000,
		expected: "PULSE_CHALLENGE",
	},
])
	it(title, async () => {
		const transfer = expected === "STOP";
		const substitute = expected === "PULSE_CHALLENGE";
		const fifth = Promise.withResolvers();
		const script = await earlyBundle("race");
		const path = await mkdtemp(join(tmpdir(), "early-race-"));
		const box = earlySyntheticServices({ startAt: Date.UTC(2026, 11, 30) });
		const frames = [];
		async function service(req) {
			if (req.url !== earlyEndpoint || req.method !== "POST")
				return box.service(req);
			const { epoch, lane, kind, revision } = await req.clone().json();
			if (revision === 1) frames.push(`${epoch}:${lane}:${kind}`);
			if (expected === "STEP")
				return new Response("private engine rejection", { status: 500 });
			// Hold only the first native reply. The control object must keep waking
			// independently, and no synthetic second step can finish before pulse 5.
			const first = skew !== 0 && frames.length === 1;
			const response = await box.service(req);
			if (first) await fifth.promise;
			return response;
		}
		try {
			await localEarlyPair(
				path,
				{
					owner: script,
					control: script,
					probe: Date.now() - 20000,
					service,
					pins: { skew, substitute },
				},
				async ({ stub, control }) => {
					// Only the control RPC initiates work. Never invoke alarm() by RPC.
					expect((await control.start()).status).toBe("RUNNING");
					const deadline = Date.now() + 100000;
					for (;;) {
						const { phase, steps, alarm, reason } = await stub.stats();
						if (
							skew &&
							((await stub.exchanges()).acknowledged >= 5 || phase === "FAILED")
						)
							fifth.resolve();
						if (
							!transfer &&
							phase === "FAILED" &&
							(await control.inspect()).status === "FAILED"
						)
							break;
						if (transfer) {
							expect(reason).toBeNull();
							if (steps >= 1) {
								expect(alarm).toBeGreaterThan(Date.now());
								break;
							}
						}
						expect(Date.now()).toBeLessThan(deadline);
						await delay(30);
					}
					if (transfer) {
						expect(frames).toEqual([
							"1:producer:CANDIDATE",
							"1:producer:PUBLISH",
							"1:first:CANDIDATE",
							"1:first:PUBLISH",
							"2:producer:CANDIDATE",
							"2:producer:PUBLISH",
						]);
						expect((await control.inspect()).status).toBe("RUNNING");
					} else expect(frames).toEqual(["1:producer:CANDIDATE"]);
					// A deliberate early veto cannot count as a successful qualification.
					const { status, alive, stop } = await control.stop();
					expect({ status, alive, stop }).toEqual({
						status: "FAILED",
						alive: false,
						stop: true,
					});
					expect(await control.installed()).toBeNull();
					const summary = box.summary();
					expect(summary).toMatchObject({
						starts: transfer ? 2 : 1,
						stopped: true,
						marketCalls: 0,
					});
					expect((await control.start()).status).toBe("FAILED");
					const { phase, steps, alarm, reason } = await stub.stats();
					expect({ phase, steps, alarm, reason }).toEqual({
						phase: "FAILED",
						steps: transfer ? 1 : 0,
						alarm: null,
						reason: expected,
					});
					if (skew) {
						const observed = await stub.exchanges();
						expect(observed.skew).toBe(skew);
						expect(observed.fifthBusy).toBe(true);
						expect(observed.retained).toBe(true);
						if (substitute) {
							expect(observed.prepared).toBe(5);
							expect(observed.acknowledged).toBe(4);
						} else expect(observed.acknowledged).toBeGreaterThanOrEqual(5);
					}
					const report = await stub.observe();
					expect({
						status: report.status,
						confirmed: report.confirmed,
					}).toEqual({ status: "FAILED", confirmed: false });
					expect(box.summary()).toEqual(summary);
				},
			);
			if (skew) await assertRaceRest(path, transfer ? 1 : 0);
		} finally {
			fifth.resolve();
			await box.close();
			await rm(path, { recursive: true, force: true });
		}
	}, 125000);
