import { hash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
const ownerId = "P2.1z10g-x64-qualification",
	controlId = "P2.1z10g-x64-control";
const historicalControls = ["P2.1z10-v1-control", "P2.1z10d-x64-control"],
	historicalOwners = ["P2.1z10-v1-qualification", "P2.1z10d-x64-qualification"];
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
		await run({
			control,
			ownerStub,
			controller,
			ids,
			state,
			version,
			owners,
			controls,
			mf,
		});
	} finally {
		await mf.dispose();
		expect(outbound).toBe(0);
	}
}
// Inspect only after workerd has detached. The public DO SQL API hides the
// alarm metadata. No control alarm was ever installed outside the valid slot.
function checkAlarm(
	path,
	id,
	installed,
	namespace = `${controlName}-EarlyControl`,
) {
	const db = new DatabaseSync(join(path, "do", namespace, `${id}.sqlite`), {
		readOnly: true,
	});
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
					expect(before.control[0].closing).toBe("");
					expect(before.owner[0].closing).toBe("");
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
		checkAlarm(path, objects[0][0], minute === probe);
		await pair(
			join(path, "stop-first"),
			[control, owner],
			probe,
			async ({ control, ownerStub, state, controls, owners }) => {
				// Even the new peer's name is foreign in this role's namespace.
				await expect(async () =>
					controls.get(controls.idFromName(ownerId)).stop(),
				).rejects.toThrow("INVALID_IDENTITY");
				await expect(async () =>
					owners.get(owners.idFromName(controlId)).stop(),
				).rejects.toThrow("INVALID_IDENTITY");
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
		checkAlarm(path, objects[0][0], minute === probe);
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}, 30000);

// Distinct historical sentinels expose swaps and even CREATE TABLE IF NOT
// EXISTS by a constructor. Check alarm metadata only after workerd detaches.
function inventory(controls, owners, active = false) {
	return [
		[controls, historicalControls, controlId, controlName, "EarlyControl"],
		[owners, historicalOwners, ownerId, ownerName, "AutonomousOwner"],
	].map(([ns, names, current, worker, role]) =>
		(active ? [...names, current] : names).map((name) => ({
			worker,
			role,
			name,
			id: ns.idFromName(name).toString(),
		})),
	);
}
async function assertInventory(ids, expected) {
	expect((await ids()).map((list) => list.sort())).toEqual(
		expected.map((group) => group.map((row) => row.id).sort()),
	);
}
async function historicalHashes(path, previous) {
	return Promise.all(
		previous.flat().map(async ({ worker, role, name, id }) => {
			const namespace = `${worker}-${role}`;
			const source = join(path, "do", namespace, `${id}.sqlite`);
			// Miniflare can leave committed pages in the WAL when detaching.
			const db = new DatabaseSync(source);
			try {
				expect(db.prepare("SELECT * FROM historical").all()).toEqual([
					{ phase: "FAILED", name },
				]);
				expect(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy).toBe(
					0,
				);
			} finally {
				db.close();
			}
			return hash("sha256", await readFile(source));
		}),
	);
}
function checkAlarms(path, objects) {
	for (const { worker, role, id } of objects.flat())
		checkAlarm(path, id, false, `${worker}-${role}`);
}
it("V6-G1 / V6-D1: active profiles reject both v1 identities before writes and both P2.1z10d identities; duplicate STOP and rest preserve six objects without egress", async () => {
	const [control, owner, idleControl, idleOwner] = await Promise.all(
		["x64-control", "x64", "x64-control-rest", "x64-rest"].map(x64Bundle),
	);
	const rest = [idleControl, idleOwner];
	const path = await mkdtemp(join(tmpdir(), "x64-isolation-"));
	try {
		let previous, all, evidence;
		await pair(path, rest, null, async ({ mf, controls, owners, ids }) => {
			previous = inventory(controls, owners);
			for (const { worker, role, name } of previous.flat()) {
				const db = await mf.unsafeGetDurableObjectStorage(worker, role, {
					name,
				});
				await db.exec(
					"CREATE TABLE historical (phase TEXT NOT NULL, name TEXT NOT NULL) STRICT",
				);
				await db.exec("INSERT INTO historical VALUES ('FAILED', ?)", name);
			}
			await assertInventory(ids, previous);
		});
		const hashes = await historicalHashes(path, previous);
		checkAlarms(path, previous);
		const probe = Math.min(
			last,
			Math.max(first, Math.floor(Date.now() / 60000) * 60000),
		);
		await pair(
			path,
			[control, owner],
			probe,
			async ({
				controls,
				owners,
				ids,
				control,
				controller,
				ownerStub,
				state,
			}) => {
				await assertInventory(ids, previous);
				for (const name of historicalControls)
					await expect(async () => {
						await controls.get(controls.idFromName(name)).stop();
					}).rejects.toThrow("INVALID_IDENTITY");
				for (const name of historicalOwners)
					await expect(async () => {
						await owners.get(owners.idFromName(name)).stop();
					}).rejects.toThrow("INVALID_IDENTITY");
				await assertInventory(ids, previous);
				expect(await control.stop()).toEqual(failed);
				evidence = await state();
				expect(evidence.control).toEqual([
					expect.objectContaining({ phase: "FAILED", due: 0 }),
				]);
				expect(evidence.owner).toEqual([
					expect.objectContaining({ phase: "FAILED", due: 0, steps: 0 }),
				]);
				expect(await control.stop()).toEqual(failed);
				expect(await ownerStub.stop()).toEqual(denied);
				expect(await controller.start()).toEqual(failed);
				expect(await ownerStub.qualify()).toEqual(denied);
				expect(
					await ownerStub.qualify({
						opening: randomUUID(),
						controller: randomUUID(),
						probe,
					}),
				).toEqual(denied);
				expect(await state()).toEqual(evidence);
				all = inventory(controls, owners, true);
				await assertInventory(ids, all);
			},
		);
		checkAlarms(path, all);
		expect(await historicalHashes(path, previous)).toEqual(hashes);
		await pair(
			path,
			rest,
			null,
			async ({ controls, owners, ids, state, version }) => {
				await assertInventory(ids, all);
				for (const name of [...historicalControls, controlId])
					await forbidden(controls.get(controls.idFromName(name)));
				for (const name of [...historicalOwners, ownerId])
					expect(
						JSON.parse(
							await owners.get(owners.idFromName(name)).inspectDormant(),
						),
					).toEqual({ version, image, alarm: null, running: null });
				expect(await state()).toEqual(evidence);
				await assertInventory(ids, all);
			},
		);
		checkAlarms(path, all);
		expect(await historicalHashes(path, previous)).toEqual(hashes);
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}, 30000);
