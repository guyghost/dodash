import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { sendEarlyPulse } from "./early-pulse-client-fixture.mjs";
import { earlyOwner } from "./early-worker.mjs";
import {
	assertEarlyRehearsal,
	localEarly,
	observeEarlyStop,
} from "./early-workerd.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const probe = Date.UTC(2026, 11, 29, 1, 7);
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const failed = { status: "FAILED", confirmed: false },
	running = { status: "RUNNING", confirmed: true };
it("V3: count both pre-transfer C1 lanes, three full replays and empty STOP probe", () => {
	const result = { starts: 3, stopped: true, requests: 1750 };
	expect(() => assertEarlyRehearsal(result)).not.toThrow();
	for (const patch of [
		{ requests: 1748 },
		{ requests: 1751 },
		{ starts: 2 },
		{ stopped: false },
	])
		expect(() => assertEarlyRehearsal({ ...result, ...patch })).toThrow();
});
it("V3: a failed STOP cannot restart, extend the deadline or use stale owner data", async () => {
	const inspect = vi.fn(async () => ({
		status: "FAILED",
		alive: false,
		stop: true,
	}));
	const stats = vi.fn(async () => ({
		steps: 288,
		phase: "STOPPED",
		alarm: null,
	}));
	const observe = vi.fn(async () => failed);
	const read = (steps, ms) =>
		observeEarlyStop({ inspect }, { stats, observe }, steps, Date.now() + ms);
	await expect(read(287, 1000)).rejects.toThrow();
	await expect(read(288, 0)).rejects.toThrow("EXPIRED");
	expect(inspect).not.toHaveBeenCalled();
	await expect(read(288, 150)).rejects.toThrow("EXPIRED");
	expect(stats).not.toHaveBeenCalled();
	inspect.mockResolvedValue({ status: "STOPPED", alive: false, stop: false });
	stats.mockResolvedValueOnce({ steps: 288, phase: "STOPPED", alarm: 42 });
	await expect(read(288, 1000)).rejects.toThrow();
	expect(observe).not.toHaveBeenCalled();
	await expect(read(288, 1000)).rejects.toThrow();
	expect(observe).toHaveBeenCalledOnce();
});
function fixture(open) {
	const ticket = { opening: randomUUID(), controller: randomUUID(), probe };
	const storage = createJournalStorage();
	onTestFinished(storage.close);
	storage.sql.databaseSize = 4096;
	let at = probe;
	const ctx = { id: "P2.1z10-v1-qualification", storage };
	const env = {
		VERSION: { id: randomUUID() },
		PROBE_AT: probe,
		IMAGE: image,
		OWNER: { idFromName: (v) => v },
	};
	const destroy = vi.fn(async () => {}),
		openEngines = vi.fn(open);
	class Base {
		constructor(ctx, env) {
			this.ctx = ctx;
			this.env = env;
		}
	}
	const { AutonomousOwner } = earlyOwner(
		Base,
		Base,
		() => at,
		(_ctx, _env, guard) => ({
			storage,
			box: {
				destroy,
				stopped: () => true,
				openEngines: (id, signal) => openEngines(guard, signal, id),
			},
		}),
	);
	const load = () => new AutonomousOwner(ctx, env);
	const owner = load();
	const pulse = () => sendEarlyPulse(owner);
	return {
		ctx,
		ticket,
		env,
		storage,
		load,
		owner,
		pulse,
		openEngines,
		destroy,
		set: (value) => {
			at = probe + value;
		},
	};
}
it("V6-F1: no opening without an exact ticket for this probe and distinct identities", async () => {
	const { owner, env, ticket, storage, openEngines } = fixture();
	for (const input of [
		undefined,
		null,
		{},
		{ ...ticket, extra: true },
		{ ...ticket, probe: probe + 60000 },
		{ ...ticket, opening: ticket.controller },
		{ ...ticket, controller: env.VERSION.id },
		{ ...ticket, opening: env.VERSION.id },
		{ ...ticket, opening: "f51668ea-595c-53c6-bf86-d06f00000001" },
	]) {
		expect(await owner.qualify(input)).toStrictEqual(failed);
	}
	expect(storage.sql.exec("SELECT * FROM early_owner").toArray()).toEqual([]);
	expect(await storage.getAlarm()).toBeNull();
	expect(openEngines).not.toHaveBeenCalled();
	expect(await owner.stop()).toEqual(failed);
	expect(await owner.qualify(ticket)).toEqual(failed);
	expect(
		storage.sql
			.exec("SELECT opening,controller,closing,phase FROM early_owner")
			.toArray(),
	).toEqual([{ opening: "", controller: "", closing: "", phase: "FAILED" }]);
});

it("V6-F1: racing and repeated opens never change the winning ticket or the active session", async () => {
	const { owner, ticket, storage, pulse, destroy } = fixture();
	const other = { ...ticket, opening: randomUUID() };
	expect(
		await Promise.all([
			owner.qualify(ticket),
			owner.qualify(other),
			owner.qualify({ ...ticket }),
		]),
	).toStrictEqual([running, failed, running]);
	const read = () => storage.sql.exec("SELECT * FROM early_owner").toArray()[0];
	expect(read()).toMatchObject({
		...ticket,
		phase: "WAIT",
		closing: "",
		pulse: "",
	});
	await pulse();
	const row = read();
	expect(row.phase).toBe("QUEUED");
	for (const replacement of [
		other,
		{ ...ticket, controller: randomUUID() },
		{ ...ticket, probe: probe + 60000 },
	])
		expect(await owner.qualify(replacement)).toEqual(failed);
	expect(await owner.qualify({ ...ticket })).toStrictEqual(running);
	expect(read()).toEqual(row);
	expect(await storage.getAlarm()).toBe(row.due);
	expect(destroy).not.toHaveBeenCalled();
});

it("V2: both deployed entrypoints deny HTTP and create no DO or market access", async () => {
	const dir = await mkdtemp(join(tmpdir(), "early-lock-"));
	try {
		await localEarly(dir, undefined, async ({ mf }) => {
			expect(await mf.listDurableObjectIds("AutonomousOwner", "owner")).toEqual(
				[],
			);
			expect(await mf.listDurableObjectIds("EarlyControl")).toEqual([]);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);
it.each(["IMAGE", "VERSION", "OWNER", "SLOT"])(
	"V2: refuse changed %s before any generation or launch",
	async (kind) => {
		const f = fixture();
		if (kind === "IMAGE") f.env.IMAGE = "latest";
		if (kind === "VERSION") f.env.VERSION.id = "";
		if (kind === "OWNER") f.ctx.id = "other";
		if (kind === "SLOT") f.set(60000);
		expect(await f.owner.qualify(f.ticket)).toEqual(failed);
		expect(f.openEngines).not.toHaveBeenCalled();
		expect(await f.storage.getAlarm()).toBeNull();
	},
);
it.each(["EVICT", "DRIFT", "TIME", "DB", "MISSING_DB"])(
	"V3: %s between durable claim and wake forces a terminal veto before compute",
	async (kind) => {
		const f = fixture();
		expect(await f.owner.qualify(f.ticket)).toEqual(running);
		await f.pulse();
		await f.owner.alarm();
		expect(await f.storage.getAlarm()).toBe(probe + 1);
		f.set(1);
		if (kind === "DRIFT") f.env.VERSION.id = randomUUID();
		if (kind === "TIME") f.set(60000);
		if (kind === "DB") f.storage.sql.databaseSize = 9000000000;
		if (kind === "MISSING_DB") delete f.storage.sql.databaseSize;
		await (kind === "EVICT" ? f.load() : f.owner).alarm();
		expect(await f.owner.observe()).toEqual(failed);
		expect(await f.load().qualify(f.ticket)).toEqual(failed);
		expect(await f.storage.getAlarm()).toBeNull();
		expect(f.openEngines).not.toHaveBeenCalled();
		expect(f.destroy).toHaveBeenCalledOnce();
	},
);
it("V3: no 801st native call even under pressure; teardown remains available", async () => {
	let count = 0;
	const f = fixture((guard) => {
		for (let i = 0; i < 801; i++) {
			guard();
			count++;
		}
		throw Error("UNEXPECTED");
	});
	await f.owner.qualify(f.ticket);
	await f.pulse();
	f.set(1);
	await f.owner.alarm();
	expect(count).toBe(800);
	expect(await f.owner.observe()).toEqual(failed);
	expect(f.destroy).toHaveBeenCalledOnce();
	expect(await f.storage.getAlarm()).toBeNull();
});
it("V3: duplicate alarm and pulse while busy cannot queue another start; STOP interrupts opening", async () => {
	const opened = Promise.withResolvers();
	const f = fixture((guard, signal) => {
		guard();
		opened.resolve(signal);
		return new Promise((_, reject) =>
			signal.addEventListener("abort", () => reject(Error("STOP")), {
				once: true,
			}),
		);
	});
	expect(await f.owner.qualify(f.ticket)).toEqual(running);
	expect(await f.owner.qualify(f.ticket)).toEqual(running);
	await f.pulse();
	f.set(1);
	const work = f.owner.alarm();
	const signal = await opened.promise;
	await f.owner.alarm();
	await f.pulse();
	expect(await f.owner.stop()).toEqual(failed);
	await work;
	expect(signal.aborted).toBe(true);
	expect(await f.storage.getAlarm()).toBeNull();
	await f.owner.alarm();
	expect(await f.owner.qualify(f.ticket)).toEqual(failed);
	expect(f.destroy).toHaveBeenCalledOnce();
	expect(f.openEngines).toHaveBeenCalledOnce();
});
