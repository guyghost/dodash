// Offline only. No Cloudflare credential, market adapter, route or ARM packet.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { earlyBundle } from "./early-bundle.mjs";
import { earlyLinux } from "./early-linux.mjs";
import { earlyControlBundle } from "./early-stage.mjs";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
export async function localEarly(path, service, run) {
	const [owner, control] = await Promise.all([
		earlyBundle(!!service),
		earlyControlBundle(),
	]);
	return localEarlyPair(path, { owner, control, service }, run);
}
export async function localEarlyPair(
	path,
	{
		owner,
		control,
		service,
		market,
		probe = Math.floor(Date.now() / 60000) * 60000,
		workerVersion = randomUUID(),
		controlVersion = randomUUID(),
		pins = null,
	},
	run,
) {
	let outbound = 0;
	const base = {
		modules: true,
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		outboundService: () => {
			outbound++;
			throw Error("UNSAFE");
		},
	};

	const options = convertV4MiniflareOptions({
		workers: [
			{
				...base,
				name: "control",
				script: control,
				bindings: { PROBE_AT: probe, VERSION: { id: controlVersion } },
				durableObjects: {
					CONTROL: { className: "EarlyControl", useSQLite: true },
					SUPERVISOR: { className: "EarlySupervisor", useSQLite: true },
				},
				r2Buckets: { MAILBOX: "dodash-paper-early-control" },
				serviceBindings: {
					OWNER: { name: "owner", entrypoint: "EarlyService" },
				},
			},
			{
				...base,
				name: "owner",
				script: owner,
				outboundService: market ?? base.outboundService,
				bindings: {
					PROBE_AT: probe,
					VERSION: { id: workerVersion },
					TRUST: pins,
					IMAGE: image,
				},
				durableObjects: {
					OWNER: { className: "AutonomousOwner", useSQLite: true },
				},
				serviceBindings: {
					WATCH: { name: "control", entrypoint: "ControlService" },
					...(service ? { COMPUTE: service } : {}),
				},
			},
		],
		durableObjectsPersist: path,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		const worker = await mf.getWorker("control");
		const ns = await mf.getDurableObjectNamespace("OWNER", "owner");
		const stub = ns.get(ns.idFromName("P2.1z10-v1-qualification"));
		const d = new Date(probe),
			cron = `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`;
		const tick = () => worker.scheduled({ scheduledTime: probe, cron });
		for (const name of ["control", "owner"])
			for (const method of ["GET", "POST"])
				assert.equal(
					(
						await (
							await mf.getWorker(name)
						).fetch("http://local/start", { method })
					).status,
					403,
				);
		const controls = await mf.getDurableObjectNamespace("CONTROL", "control");
		const control = controls.get(controls.idFromName("P2.1z10-v1-control"));
		return await run({ worker, stub, control, tick, mf });
	} finally {
		await mf.dispose();
		assert.equal(outbound, 0);
	}
}
// In epoch 1, the producer and the first reader have BOTH published C1.
// Epoch 2 independently reconstructs all three prefixes, including C1.
export function assertEarlyRehearsal({ starts, requests, stopped }) {
	assert.equal(starts, 3);
	assert.equal(stopped, true);
	const callsPerPublication = 2;
	const beforeTransfer = 2 * callsPerPublication;
	const fullPrefix = 288 * callsPerPublication + 6;
	assert.equal(requests, beforeTransfer + 3 * fullPrefix);
}
// STOPPING is deliberately projected as FAILED while the control waits for
// destruction. Only at the last step, let the existing STOP finish. Read the
// DO directly: unlike the service RPC it cannot dispatch an emergency STOP.
export async function observeEarlyStop(control, stub, steps, deadline) {
	assert.equal(steps, 288);
	return boundedRelease(
		Math.min(16000, deadline - Date.now()),
		async (signal) => {
			while (withinRelease(signal) && Date.now() < deadline) {
				const { status, alive, stop } = await control.inspect();
				if (!withinRelease(signal) || Date.now() >= deadline) break;
				if (status === "FAILED" && alive === false && stop === true) {
					await delay(100, undefined, { signal });
					continue;
				}
				assert.deepEqual(
					{ status, alive, stop },
					{
						status: "STOPPED",
						alive: false,
						stop: false,
					},
				);
				const { steps, phase, alarm } = await stub.stats();
				const stats = { steps, phase, alarm };
				assert.deepEqual(stats, { steps: 288, phase: "STOPPED", alarm: null });
				const closed = await stub.observe();
				assert.equal(closed.status, "STOPPED");
				assert.equal(closed.confirmed, true);
				if (!withinRelease(signal) || Date.now() >= deadline) break;
				return stats;
			}
			throw Error("EXPIRED");
		},
	);
}
export async function rehearseEarly(
	path,
	box = earlyLinux(image),
	progress = () => {},
) {
	await mkdir(path, { mode: 0o700 });
	const start = Date.now();
	try {
		return await localEarly(
			path,
			box.service,
			async ({ worker, stub, control, tick }) => {
				await tick();
				await tick();
				let last = -1;
				while (Date.now() - start < 1800000) {
					const { status, alive, stop } = await worker.inspect();
					const { steps, phase, alarm } = await stub.stats();
					const state = { status, alive, stop },
						stats = { steps, phase, alarm };
					if (stats.steps !== last || state.status !== "RUNNING") {
						progress({
							...stats,
							...box.summary(),
							status: state.status,
							ms: Date.now() - start,
						});
						last = stats.steps;
					}
					if (state.status !== "RUNNING") {
						assert.ok(state.status === "STOPPED" || state.status === "FAILED");
						const closed = await observeEarlyStop(
							control,
							stub,
							steps,
							start + 1800000,
						);
						const summary = box.summary();
						assertEarlyRehearsal(summary);
						return {
							...closed,
							...summary,
							ms: Date.now() - start,
							environment: "OFFLINE",
							authorization: "NOT_AUTHORIZED",
						};
					}
					await delay(500);
				}
				// Use async DO RPC: a synchronous host Worker proxy would starve
				// the very same Node loop serving the container's teardown.
				await control.stop();
				throw Error("EXPIRED");
			},
		);
	} finally {
		await box.destroy();
	}
}
