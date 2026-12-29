import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { x64Bundle } from "./x64-bundle.mjs";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");
const ownerName = "dodash-paper-early-x64",
	controlName = `${ownerName}-control`;
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const ownerId = "P2.1z10-v1-qualification",
	controlId = "P2.1z10-v1-control";
const failed = { status: "FAILED", alive: false, stop: true };
const denied = { status: "FAILED", confirmed: false };
const first = Date.UTC(2026, 11, 29),
	last = Date.UTC(2027, 0, 2, 20, 30);
function cron(at) {
	const d = new Date(at);
	return `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`;
}

// Keep both real entrypoints byte-for-byte, including Date.now and the absolute
// cutoff. Never replace the absent container with a permissive engine stub.
async function pair(path, scripts, probe, run) {
	const version = randomUUID();
	const active = probe !== null,
		slot = active ? { PROBE_AT: probe } : {};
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
				name: controlName,
				script: scripts[0],
				bindings: { ...slot, VERSION: { id: randomUUID() } },
				durableObjects: {
					CONTROL: { className: "EarlyControl", useSQLite: true },
				},
				serviceBindings: active
					? { OWNER: { name: ownerName, entrypoint: "EarlyService" } }
					: {},
			},
			{
				...base,
				name: ownerName,
				script: scripts[1],
				bindings: { ...slot, VERSION: { id: version }, IMAGE: image },
				durableObjects: {
					OWNER: { className: "AutonomousOwner", useSQLite: true },
				},
			},
		],
		durableObjectsPersist: path,
		unsafeInspectDurableObjects: true,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		const control = await mf.getWorker(controlName);
		const owner = await mf.getWorker(ownerName);
		for (const worker of [control, owner]) await forbidden(worker);
		const controls = await mf.getDurableObjectNamespace("CONTROL", controlName),
			owners = await mf.getDurableObjectNamespace("OWNER", ownerName);
		const ownerStub = owners.get(owners.idFromName(ownerId));
		const controller = controls.get(controls.idFromName(controlId));
		const ids = async () => [
			await mf.listDurableObjectIds("EarlyControl", controlName),
			await mf.listDurableObjectIds("AutonomousOwner", ownerName),
		];
		async function state() {
			const controlDB = await mf.unsafeGetDurableObjectStorage(
				controlName,
				"EarlyControl",
				{ name: controlId },
			);
			const ownerDB = await mf.unsafeGetDurableObjectStorage(
				ownerName,
				"AutonomousOwner",
				{ name: ownerId },
			);
			return {
				control: await controlDB.exec("SELECT * FROM early_control"),
				owner: await ownerDB.exec("SELECT * FROM early_owner"),
			};
		}
		await run({ control, ownerStub, controller, ids, state, version });
	} finally {
		await mf.dispose();
		expect(outbound).toBe(0);
	}
}
// Inspect only after workerd has detached. The public DO SQL API hides the
// alarm metadata. No control alarm was ever installed outside the valid slot.
function controlAlarm(path, id, installed) {
	const db = new DatabaseSync(
		join(path, "do", `${controlName}-EarlyControl`, `${id}.sqlite`),
		{ readOnly: true },
	);
	try {
		const metadata = db
			.prepare("SELECT name FROM sqlite_schema WHERE name='_cf_METADATA'")
			.get();
		if (installed || metadata)
			expect(
				db.prepare("SELECT value FROM _cf_METADATA WHERE key=1").all(),
			).toEqual([{ value: null }]);
	} finally {
		db.close();
	}
}
async function forbidden(worker) {
	for (const method of ["GET", "POST"]) {
		const response = await worker.fetch("http://local/arm", { method });
		expect(response.status).toBe(403);
		expect(await response.text()).toBe("");
	}
}

it("V6-CF1: real private pair denies HTTP and stale Cron, fails closed once without a container, then rests over both unchanged namespaces", async () => {
	const [control, owner, idleControl, idleOwner] = await Promise.all(
		["x64-control", "x64", "x64-control-rest", "x64-rest"].map((mode) =>
			x64Bundle(mode),
		),
	);
	// Avoid crossing the minute while workerd starts. Outside the approved dates
	// even an otherwise exact replay must leave both namespaces empty until STOP.
	const left = 60000 - (Date.now() % 60000);
	if (left < 4000) await delay(left + 5);
	const minute = Math.floor(Date.now() / 60000) * 60000;
	const probe = Math.min(last, Math.max(first, minute));
	const path = await mkdtemp(join(tmpdir(), "x64-workerd-"));
	try {
		let evidence, objects;
		await pair(
			path,
			[control, owner],
			probe,
			async ({ control, ownerStub, ids, state }) => {
				expect(await ids()).toEqual([[], []]);
				const tick = (scheduledTime = probe, pattern = cron(probe)) =>
					expect(
						control.scheduled({ scheduledTime, cron: pattern }),
					).resolves.toEqual({ outcome: "ok", noRetry: true });
				await tick(probe - 60000);
				await tick(probe, cron(probe + 60000));
				await tick(probe + 365 * 86400000);
				expect(await ids()).toEqual([[], []]);
				await tick();
				if (minute === probe) {
					expect(await control.inspect()).toEqual(failed);
					const before = await state();
					expect(before.control).toEqual([
						expect.objectContaining({ id: 1, phase: "FAILED", due: 0 }),
					]);
					expect(before.control[0].started).toBeGreaterThanOrEqual(probe);
					expect(before.control[0].started).toBeLessThan(probe + 60000);
					expect(before.owner).toEqual([
						expect.objectContaining({
							id: 1,
							phase: "FAILED",
							steps: 0,
							due: 0,
							finished: 0,
						}),
					]);
					await tick();
					expect(await state()).toEqual(before);
				} else {
					await tick();
					expect(await ids()).toEqual([[], []]);
				}
				expect(await control.stop()).toEqual(failed);
				await expect(async () =>
					ownerStub.arm(new Uint8Array()),
				).rejects.toThrow(/does not implement/);
				await expect(async () =>
					ownerStub.challenge(new Uint8Array()),
				).rejects.toThrow(/does not implement/);
				expect(await ownerStub.observe()).toEqual(denied);
				expect(await ownerStub.qualify()).toEqual(denied);
				expect(await ownerStub.stop()).toEqual(denied);
				evidence = await state();
				objects = await ids();
				expect(objects.map((v) => v.length)).toEqual([1, 1]);
				await tick();
				expect(await control.stop()).toEqual(failed);
				expect(await state()).toEqual(evidence);
			},
		);
		controlAlarm(path, objects[0][0], minute === probe);
		await pair(
			join(path, "stop-first"),
			[control, owner],
			probe,
			async ({ control, ownerStub, state }) => {
				expect(await control.stop()).toEqual(failed);
				const stopped = await state();
				expect(stopped.control).toEqual([
					expect.objectContaining({ phase: "FAILED", due: 0 }),
				]);
				expect(stopped.owner).toEqual([
					expect.objectContaining({ phase: "FAILED", steps: 0, due: 0 }),
				]);
				await control.scheduled({ scheduledTime: probe, cron: cron(probe) });
				expect(await ownerStub.qualify()).toEqual(denied);
				expect(await state()).toEqual(stopped);
			},
		);
		await pair(
			path,
			[idleControl, idleOwner],
			null,
			async ({ control, ownerStub, controller, ids, state, version }) => {
				expect(await ids()).toEqual(objects);
				expect(JSON.parse(await ownerStub.inspectDormant())).toEqual({
					version,
					image,
					alarm: null,
					running: null,
				});
				await forbidden(controller);
				await expect(async () => ownerStub.qualify()).rejects.toThrow(
					/does not implement/,
				);
				await expect(async () => controller.start()).rejects.toThrow(
					/does not implement/,
				);
				await expect(
					control.scheduled({ scheduledTime: probe, cron: cron(probe) }),
				).resolves.toEqual({ outcome: "exception", noRetry: true });
				expect(await state()).toEqual(evidence);
				expect(await ids()).toEqual(objects);
			},
		);
		controlAlarm(path, objects[0][0], minute === probe);
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}, 30000);
