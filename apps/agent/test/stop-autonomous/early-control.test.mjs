import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { earlyControl } from "./early-control-worker.mjs";
import { observeEarlyStop } from "./early-workerd.mjs";
import { workerBytes } from "./workerd.mjs";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");
const probe = Date.UTC(2026, 11, 29, 1, 2),
	cron = "2 1 29 12 *";
const failure = { status: "FAILED", alive: false, stop: true };
async function local(mode, run, count = 1) {
	const path = await mkdtemp(join(tmpdir(), "early-control-"));
	let requests = 0;
	const base = {
		modules: true,
		compatibilityDate: "2026-12-22",
		outboundService: () => {
			requests++;
			throw Error("UNSAFE");
		},
	};
	const options = convertV4MiniflareOptions({
		workers: [
			{
				...base,
				name: "control",
				script: await workerBytes(
					mode === "LOCKED" ? "early-control" : "early-control-fixture",
				),
				bindings:
					mode === "LOCKED"
						? {}
						: { PROBE_AT: probe, VERSION: { id: randomUUID() } },
				durableObjects: {
					CONTROL: { className: "EarlyControl", useSQLite: true },
				},
				serviceBindings: {
					OWNER: { name: "owner", entrypoint: "EarlyService" },
				},
			},
			{
				...base,
				name: "owner",
				script: await workerBytes("early-control-owner-fixture"),
				bindings: { MODE: mode, COUNT: count },
			},
		],
		durableObjectsPersist: path,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		const worker = await mf.getWorker("control");
		const ns = await mf.getDurableObjectNamespace("CONTROL", "control");
		const control = ns.get(ns.idFromName("P2.1z10-v1-control"));
		const tick = (scheduledTime = probe, pattern = cron) =>
			worker.scheduled({ scheduledTime, cron: pattern });
		await run({ worker, control, tick, mf });
		expect(requests).toBe(0);
	} finally {
		await mf.dispose();
		await rm(path, { recursive: true, force: true });
	}
}
it("V2: deployed locked control denies HTTP and Cron, never arms or calls an owner", async () => {
	await local("LOCKED", async ({ worker, tick, mf }) => {
		for (const method of ["GET", "POST"])
			expect(
				(await mf.dispatchFetch("http://local/start", { method })).status,
			).toBe(403);
		await tick();
		expect(await worker.start()).toEqual(failure);
		expect(await mf.listDurableObjectIds("EarlyControl")).toEqual([]);
	});
});
it.each([false, true])(
	"V3: native workerd alarm checks pinned version before STOP scenario (substitution: %s)",
	async (substituted) => {
		await local("ALARM", async ({ tick, worker, control }) => {
			await tick();
			await control.realAlarm(substituted);
			await expect
				.poll(async () => (await control.stats()).stops, { timeout: 3000 })
				.toBe(1);
			await expect
				.poll(async () => (await worker.inspect()).status)
				.toBe(substituted ? "FAILED" : "STOPPED");
			expect(await control.stats()).toEqual({
				launches: 1,
				pulses: 1,
				confirms: 1,
				stops: 1,
				alarm: null,
			});
		});
	},
);
it("V3: workerd stays alive during delayed STOP; only fresh closure counts", async () => {
	await local("SLOW_STOP", async ({ tick, control, worker }) => {
		await tick();
		const pending = control.wake(1000);
		await expect.poll(async () => (await control.stats()).stops).toBe(1);
		expect(await worker.inspect()).toEqual(failure);
		const stats = { steps: 288, phase: "STOPPED", alarm: null };
		const owner = {
			stats: async () => {
				expect((await worker.inspect()).status).toBe("STOPPED");
				return stats;
			},
			observe: async () => ({ status: "STOPPED", confirmed: true }),
		};
		expect(
			await observeEarlyStop(control, owner, 288, Date.now() + 3000),
		).toEqual(stats);
		expect((await pending).status).toBe("STOPPED");
		expect(await control.stats()).toEqual({
			launches: 1,
			pulses: 1,
			confirms: 1,
			stops: 1,
			alarm: null,
		});
	});
});
it("V3: STOP before the launch minute is durable and blocks the next trigger", async () => {
	await local("VETO", async ({ tick, worker, control }) => {
		expect(await worker.stop()).toEqual(failure);
		await tick();
		expect(await control.stats()).toEqual({
			launches: 0,
			pulses: 0,
			confirms: 0,
			stops: 1,
			alarm: null,
		});
	});
});
it("V6-F1: one Cron, 288 independent alarms, distinct STOP and confirmed closure without repeat effects", async () => {
	await local(
		"SUCCESS",
		async ({ tick, worker, control }) => {
			await tick(probe - 60000);
			await tick(Date.UTC(2027, 11, 29, 1, 2));
			await tick(probe, "3 1 29 12 *");
			expect(await control.inspect()).toEqual({
				status: "LOCKED",
				alive: false,
				stop: false,
			});
			await tick();
			await tick();
			expect(await control.stats()).toEqual({
				launches: 1,
				pulses: 1,
				confirms: 1,
				stops: 0,
				alarm: probe + 1000,
			});
			await control.wake(999);
			await Promise.all([control.wake(1000), control.wake(1000)]);
			expect((await control.stats()).pulses).toBe(2);
			for (let i = 2; i <= 288; i++) await control.wake(i * 1000);
			expect(await worker.inspect()).toEqual({
				status: "STOPPED",
				alive: false,
				stop: false,
			});
			await control.wake(289000);
			await tick();
			await worker.stop();
			expect(await control.stats()).toEqual({
				launches: 1,
				pulses: 288,
				confirms: 288,
				stops: 1,
				alarm: null,
			});
		},
		288,
	);
}, 30000);
it.each([
	"OLD",
	"CHALLENGE_ID",
	"ACK_ID",
	"ACK_NONCE",
	"ACK_LOST",
	"TIMEOUT",
	"UNCONFIRMED",
	"STOP_LOST",
	"NO_RECEIPT",
	"BAD_PULSE",
	"UNCLOSED",
	"EXPIRED",
])(
	"V3: %s vetoes without another attempt or residual alarm",
	async (mode) => {
		await local(mode, async ({ tick, worker, control }) => {
			await tick();
			await control.wake(mode === "EXPIRED" ? 60000 : 1000);
			expect(await worker.inspect()).toEqual(failure);
			await tick();
			await control.wake(61000);
			expect(await control.stats()).toEqual({
				launches: 1,
				pulses: 1,
				confirms: ["OLD", "CHALLENGE_ID"].includes(mode) ? 0 : 1,
				stops: 1,
				alarm: null,
			});
		});
	},
	10000,
);
it.each(["BUSY_PREPARE", "BUSY_CONFIRM"])(
	"V6-E2: independent STOP interrupts an in-flight %s; late completion cannot renew",
	async (mode) => {
		await local(
			mode,
			async ({ tick, worker, control }) => {
				await tick();
				const pending = control.wake(1000);
				await expect
					.poll(
						async () =>
							(await control.stats())[
								mode === "BUSY_PREPARE" ? "pulses" : "confirms"
							],
						{ timeout: 800 },
					)
					.toBe(2);
				expect(await worker.stop()).toEqual(failure);
				expect(await pending).toEqual(failure);
				expect(await control.stats()).toEqual({
					launches: 1,
					pulses: 2,
					confirms: mode === "BUSY_PREPARE" ? 1 : 2,
					stops: 1,
					alarm: null,
				});
			},
			288,
		);
	},
);

it("V3: a late but live pulse cannot extend the 30-minute absolute deadline", async () => {
	await local(
		"CAP",
		async ({ tick, worker, control }) => {
			await tick();
			for (let i = 1; i <= 30; i++) await control.wake(i * 59000);
			expect((await worker.inspect()).status).toBe("RUNNING");
			await control.wake(1800000);
			expect(await worker.inspect()).toEqual(failure);
			expect(await control.stats()).toEqual({
				launches: 1,
				pulses: 31,
				confirms: 31,
				stops: 1,
				alarm: null,
			});
		},
		288,
	);
});
it("V3: the exact UTC Cron minute includes delivery jitter but rejects cross-year offsets, future, float and stale ticks", async () => {
	const first = Date.UTC(2026, 11, 28, 22),
		last = Date.UTC(2027, 0, 2, 21, 31);
	async function calls(probeAt, scheduledTime, at) {
		let starts = 0;
		const { ControlService } = earlyControl(class {}, class {}, () => at);
		const worker = new ControlService();
		worker.env = {
			PROBE_AT: probeAt,
			CONTROL: {
				idFromName: () => 0,
				get: () => ({
					start() {
						starts++;
					},
				}),
			},
		};
		const d = new Date(probeAt);
		await worker.scheduled({
			noRetry() {},
			scheduledTime,
			cron: `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`,
		});
		return starts;
	}
	expect(await calls(first, first, first)).toBe(1);
	expect(await calls(first, first + 59000, first + 59999)).toBe(1);
	expect(await calls(last - 60000, last - 1, last - 1)).toBe(1);
	for (const boundary of [first - 60000, last, first + 1])
		expect(await calls(boundary, boundary, boundary)).toBe(0);
	for (const time of [
		first - 1,
		first + 1.5,
		first + 50001,
		first + 60000,
		NaN,
	])
		expect(await calls(first, time, first + 50000)).toBe(0);
	for (const time of [first - 1, first + 1.5, first + 60000, NaN])
		expect(await calls(first, first, time)).toBe(0);
});

it("V3: a lost control RPC calls the separate emergency STOP port without returning exception details", async () => {
	let vetoes = 0;
	const { ControlService } = earlyControl(class {}, class {}, Date.now);
	const worker = new ControlService();
	worker.env = {
		CONTROL: {
			idFromName: () => 0,
			get() {
				throw Error("INTERNAL");
			},
		},
		OWNER: {
			async stop() {
				vetoes++;
				throw Error("INTERNAL");
			},
		},
	};
	expect(await worker.stop()).toEqual(failure);
	expect(vetoes).toBe(1);
});
