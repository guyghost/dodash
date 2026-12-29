import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { earlyAuthorityFixture } from "./early-authority-fixture.mjs";
import { earlyBundle } from "./early-bundle.mjs";
import { earlySyntheticServices } from "./early-egress-fixture.mjs";
import { earlyMailboxKey } from "./early-mailbox.mjs";
import { localEarlyPair } from "./early-workerd.mjs";
import { workerBytes } from "./workerd.mjs";

// Only the two test boundaries (prior technical closure and external audit)
// are supplied. Workerd executes both RPC directions, R2 and SQLite for real.
async function exercise(mode) {
	const f = await earlyAuthorityFixture();
	const {
		workerVersion,
		controlVersion,
		pins,
		plan: { startAt },
	} = f;
	const full = mode === "DAY";
	const box = earlySyntheticServices({
		startAt,
		rateLimit: !full && mode !== "C1",
	});
	const path = await mkdtemp(join(tmpdir(), "early-pair-"));
	try {
		const [owner, control] = await Promise.all([
			earlyBundle("pair"),
			workerBytes("early-pair-control-fixture"),
		]);
		await localEarlyPair(
			path,
			{
				owner,
				control,
				workerVersion,
				controlVersion,
				pins,
				probe: Date.UTC(2026, 11, 28, 22),
				service: box.service,
				market: box.market,
			},
			async ({ worker, mf, control, stub }) => {
				const ns = await mf.getDurableObjectNamespace("OWNER", "owner");
				const pilot = ns.get(ns.idFromName("P2.1z10-v1-pilot"));
				const supervisors = await mf.getDurableObjectNamespace(
					"SUPERVISOR",
					"control",
				);
				const supervisor = supervisors.get(
					supervisors.idFromName("P2.1z10a-supervisor"),
				);
				const bucket = await mf.getR2Bucket("MAILBOX", "control");
				const key = (kind) =>
					earlyMailboxKey(workerVersion, controlVersion, kind);
				expect((await pilot.qualify()).status).toBe("BLOCKED");
				expect(
					(await stub.challenge(f.qualification, controlVersion)).status,
				).toBe("BLOCKED");
				const receipts = {
					opening: crypto.randomUUID(),
					pulse: crypto.randomUUID(),
					closing: crypto.randomUUID(),
				};
				if (mode !== "COLLISION")
					await stub.seedClosed(receipts, controlVersion);
				await control.seedClosed(receipts, workerVersion);
				if (mode !== "EMPTY")
					await bucket.put(key("QUALIFIED"), f.qualification);
				let at = startAt - 1800000;
				const launch = () =>
					worker.scheduled({ scheduledTime: at, cron: "30 23 29 12 *" });
				await launch();
				const challenge = await bucket.get(key("CHALLENGE"));
				expect(box.summary().starts).toBe(0);
				if (["COLLISION", "EMPTY"].includes(mode)) {
					expect(challenge).toBeNull();
					expect((await worker.supervisorInspect()).status).toBe("FAILED");
					return;
				}
				expect((await worker.supervisorInspect()).status).toBe("PENDING");
				const value = await challenge.text();
				expect(value).toMatch(/^[a-f0-9]{64}$/);
				await launch();
				expect(
					(await pilot.challenge(f.qualification, controlVersion)).status,
				).toBe("BLOCKED");
				const bytes = await f.response(value);
				const step = async (t) => {
					at = t;
					await pilot.tick(at, false);
					return (await supervisor.tick(at)).status;
				};
				while (at + 50000 < f.at)
					expect(await step(at + 50000)).toBe("PENDING");
				if (mode === "REPLACED")
					await bucket.put(key("QUALIFIED"), f.qualification);
				await bucket.put(key("ARM"), bytes);
				if (mode === "REPLACED") {
					expect(await step(f.at)).toBe("FAILED");
					expect(box.summary().starts).toBe(0);
					return;
				}
				expect(await step(f.at)).toBe("RUNNING");
				expect(await supervisor.confirmations()).toBe(1);
				expect((await pilot.arm(bytes, controlVersion)).status).toBe("BLOCKED");
				expect(box.summary()).toEqual({
					starts: 1,
					requests: 0,
					marketCalls: 0,
					stopped: false,
				});
				if (full) {
					const started = performance.now();
					let next = await pilot.tick(at, false),
						pulseAt = at + 10000,
						alarms = 0,
						pulses = 1;
					while (next.due !== null && alarms < 288 * 12) {
						expect(next.phase).toBe("RUNNING");
						expect(next.due).toBeGreaterThan(at);
						while (pulseAt < next.due) {
							expect(await step(pulseAt)).toBe("RUNNING");
							pulses++;
							pulseAt += 10000;
						}
						next = await pilot.tick(next.due, true);
						at = next.at;
						alarms++;
						if (alarms % 240 === 0)
							console.log({
								alarms,
								pulses,
								seconds: Math.round((performance.now() - started) / 1000),
							});
						// The fixture advances up to one second inside waitUntil.
						if (next.due !== null && at >= pulseAt) {
							expect(await step(at)).toBe("RUNNING");
							pulses++;
							pulseAt = at + 10000;
						}
					}
					expect(next.phase).toBe("COMPLETE");
					expect(next.due).toBeNull();
					expect(await step(Math.max(at, pulseAt))).toBe("COMPLETE");
					expect(await supervisor.confirmations()).toBe(pulses);
					expect((await pilot.observe(controlVersion)).status).toBe("COMPLETE");
					expect((await worker.supervisorInspect()).alive).toBe(false);
					expect((await stub.observe()).status).toBe("STOPPED");
					expect(box.summary()).toEqual({
						starts: 1,
						requests: 1746,
						marketCalls: 1158,
						stopped: true,
					});
					console.log({
						result: "OFFLINE_COMPLETE",
						alarms,
						pulses,
						seconds: Math.round((performance.now() - started) / 1000),
					});
					return;
				}
				if (mode === "SKEW") {
					// Offset only the supervisor after signed admission. Each interval
					// exceeds its 10s alarm, including when the offset decreases.
					let count = 1;
					for (const skew of [0, 1, -1, 10, -10]) {
						at += 11000;
						await pilot.tick(at, false);
						expect((await supervisor.tick(at + skew)).status).toBe("RUNNING");
						expect(await supervisor.confirmations()).toBe(++count);
					}
				}
				if (mode === "STOP" || mode === "SKEW") {
					await bucket.put(key("STOP"), "veto");
					expect(await step(at + 10000)).toBe("FAILED");
					expect(box.summary().marketCalls).toBe(0);
				} else {
					let next = await pilot.tick(at, false);
					for (let i = 0; i < 15 && next.due !== null; i++) {
						while (at + 20000 < next.due)
							expect(await step(at + 20000)).toBe("RUNNING");
						expect(box.summary().marketCalls).toBe(0);
						next = await pilot.tick(next.due, true);
						at = next.at;
						if (mode === "C1" && box.summary().marketCalls > 0) {
							expect(next.phase).toBe("RUNNING");
							expect(box.summary().marketCalls).toBe(4);
							expect(box.summary().requests).toBeGreaterThanOrEqual(4);
							expect(await supervisor.confirmations()).toBeGreaterThan(1);
							expect(await stub.requestStop()).toEqual({
								status: "FAILED",
								alive: false,
								stop: true,
							});
							next = await pilot.tick(at, false);
							break;
						}
					}
					expect(next.phase).toBe("STOPPED");
					expect(next.due).toBeNull();
					expect(box.summary().marketCalls).toBeGreaterThan(0);
					expect(box.summary().marketCalls).toBeLessThanOrEqual(4);
					expect(await step(at + 10000)).toBe("FAILED");
				}
				expect(box.summary().stopped).toBe(true);
				expect((await pilot.observe(controlVersion)).status).toBe("STOPPED");
				expect((await worker.supervisorInspect()).alive).toBe(false);
				expect((await stub.observe()).status).toBe("STOPPED");
			},
		);
	} finally {
		await box.close();
		if (full) console.log("OFFLINE private directory:", path);
		else await rm(path, { recursive: true, force: true });
	}
}
it(
	"H1: signed workerd round trips with independent clocks at 0, ±1 and ±10 ms then STOP",
	() => exercise("SKEW"),
	60000,
);
it.each(["EMPTY", "COLLISION", "REPLACED", "STOP", "RATE_LIMIT", "C1"])(
	"V5: private workerd pair, signed handoff, R2 and causal watch: %s",
	exercise,
	60000,
);

// Opt-in only. Retain the closed test databases for separate offline inspection.
it.runIf(process.env.PAPER_EARLY_PAIR_DAY === "1")(
	"V5: signed full workerd day with R2, independent watch and intercepted egress",
	() => exercise("DAY"),
	1800000,
);
