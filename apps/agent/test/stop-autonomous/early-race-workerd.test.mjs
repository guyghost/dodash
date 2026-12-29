import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { earlyBundle } from "./early-bundle.mjs";
import { earlySyntheticServices } from "./early-egress-fixture.mjs";
import { earlyEndpoint } from "./early-engine-wire.mjs";
import { localEarlyPair } from "./early-workerd.mjs";

it.each(["TRANSFER", "REFUSAL"])(
	"V6-R2: real workerd alarms and independent STOP: %s",
	async (mode) => {
		const transfer = mode === "TRANSFER";
		const script = await earlyBundle("race");
		const path = await mkdtemp(join(tmpdir(), "early-race-"));
		const box = earlySyntheticServices({ startAt: Date.UTC(2026, 11, 30) });
		const frames = [];
		async function service(req) {
			if (req.url !== earlyEndpoint || req.method !== "POST")
				return box.service(req);
			const { epoch, lane, kind, revision } = await req.clone().json();
			if (revision === 1) frames.push(`${epoch}:${lane}:${kind}`);
			if (!transfer)
				return new Response("private engine rejection", { status: 500 });
			return box.service(req);
		}
		try {
			await localEarlyPair(
				path,
				{ owner: script, control: script, probe: Date.now(), service },
				async ({ stub, control }) => {
					// Only the control RPC initiates work. Never invoke alarm() by RPC.
					expect((await control.start()).status).toBe("RUNNING");
					const deadline = Date.now() + 100000;
					for (;;) {
						const { phase, steps, alarm, reason } = await stub.stats();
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
						reason: transfer ? "STOP" : "STEP",
					});
					const report = await stub.observe();
					expect({
						status: report.status,
						confirmed: report.confirmed,
					}).toEqual({ status: "FAILED", confirmed: false });
					expect(box.summary()).toEqual(summary);
				},
			);
		} finally {
			await box.close();
			await rm(path, { recursive: true, force: true });
		}
	},
	125000,
);
