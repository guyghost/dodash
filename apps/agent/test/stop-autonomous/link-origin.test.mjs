import {
	lstatSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STOP_DAY as grid, inspectAutonomousNetwork } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import {
	autonomousBook,
	autonomousCandles,
} from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { createLinkOrigin } from "./link-origin.mjs";
import { linkGroupHash, linkKeyHash } from "./link-wire.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";
import { createNetworkStore } from "./network-store.mjs";

const slot = grid.firstDueAt + grid.intervalMs;
const generation = 7,
	session = "e".repeat(64),
	routeHash = syntheticNetwork().proof.routeHash;
const identity = { session, generation, routeHash };
const candles = grid.products.map((productId) => ({
	family: "CANDLE",
	productId,
	slotAt: slot,
	generation,
	revision: 2,
	parentHash: "f".repeat(64),
	reservedAt: slot,
}));
const book = { ...candles[2], family: "L2", revision: 1 };
const group = [...candles, book],
	groupHash = linkGroupHash(group);
const command = { type: "READ", groupHash, attempt: book, dispatchedAt: slot };
function disk() {
	const dir = mkdtempSync(join(tmpdir(), "link-origin-"));
	const file = join(dir, "private.db");
	const handles = [];
	const open = () => {
		const db = new DatabaseSync(file);
		handles.push(db);
		return db;
	};
	onTestFinished(() => {
		for (const db of handles) if (db.isOpen) db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return { file, open, db: open() };
}
function fixture(options = {}) {
	const { file, db, open } = disk();
	const skewMs = options.skewMs ?? 0;
	let at = slot + skewMs;
	const onSend = vi.fn();
	const config = {
		db,
		identity,
		skewMs,
		watchUntil: slot + 60000,
		now: () => at,
		onSend,
		...options,
	};
	const origin = createLinkOrigin(config);
	const reserve = (entries = group) =>
		origin.handle({ type: "RESERVE", group: entries });
	const read = (delta = {}) => origin.handle({ ...command, ...delta });
	const rows = () =>
		db
			.prepare("SELECT body FROM network_log ORDER BY seq")
			.all()
			.map((row) => JSON.parse(row.body));
	function audit() {
		const { proof, target, observe } = syntheticNetwork(skewMs);
		const { allocation } = inspectAutonomousNetwork(
			proof,
			target,
			observe(),
			slot,
		);
		return createNetworkStore(open(), {
			allocation,
			run: target.run,
			routeHash,
		});
	}
	return {
		open,
		file,
		db,
		config,
		onSend,
		origin,
		reserve,
		read,
		rows,
		audit,
		set: (t) => {
			at = t;
		},
	};
}
it("binds a private disk ledger to the exact session, sends real fixture bytes, and never fabricates a RESULT", async () => {
	const f = fixture({ skewMs: 10 });
	const marker = `${f.file}.link`;
	expect(lstatSync(marker).mode & 0o777).toBe(0o600);
	expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({
		profile: "LINK_LOCAL_V1",
		...identity,
	});
	expect(await f.reserve()).toEqual({ type: "RESERVED", groupHash });
	f.set(slot + 100);
	const result = await f.read({ dispatchedAt: slot + 80 });
	expect(result).toEqual({
		type: "RECEIVED",
		keyHash: linkKeyHash(book),
		sentAt: slot + 100,
		bytes: Buffer.from(
			JSON.stringify(
				autonomousBook(
					{ productId: book.productId, quantity: 2, stop: 120 },
					slot,
				),
			),
		),
	});
	const candle = await f.read({ attempt: candles[1], dispatchedAt: slot + 80 });
	expect(candle.bytes).toEqual(
		Buffer.from(JSON.stringify(autonomousCandles(grid.startAt, 2)[1])),
	);
	expect(f.rows().map((e) => [e.type, e.at])).toEqual([
		["RESERVE", slot],
		["CLAIM", slot + 90],
		["CLAIM", slot + 90],
	]);
	expect(f.origin.inspect()).toEqual({
		reserved: 5,
		claimed: 2,
		units: 86,
		stopped: false,
		code: null,
	});
	expect(f.onSend).toHaveBeenCalledTimes(2);
});
it("handles the complete first candle window, not a local ACK placeholder", async () => {
	const f = fixture({
		now: () => grid.firstDueAt,
		watchUntil: grid.firstDueAt + 10000,
	});
	const first = candles.map((a) => ({
		...a,
		slotAt: grid.firstDueAt,
		revision: 1,
		reservedAt: grid.firstDueAt,
		parentHash: "0".repeat(64),
	}));
	const { groupHash } = await f.reserve(first);
	const response = await f.read({
		attempt: first[0],
		groupHash,
		dispatchedAt: grid.firstDueAt,
	});
	expect(Buffer.isBuffer(response.bytes)).toBe(true);
	expect(JSON.parse(response.bytes)).toHaveLength(201);
	expect(f.origin.inspect().units).toBe(96);
});
it("one-shot even before RESERVE: refuses a second process, a changed identity and a replay after closing the database", async () => {
	const f = fixture();
	expect(() => createLinkOrigin({ ...f.config, db: f.open() })).toThrow(
		"INVALID_JOURNAL",
	);
	await f.reserve();
	await f.read();
	f.db.close();
	for (const session of [identity.session, "b".repeat(64)])
		expect(() =>
			createLinkOrigin({
				...f.config,
				db: f.open(),
				identity: { ...identity, session },
			}),
		).toThrow("INVALID_JOURNAL");
	expect(f.audit().inspect()).toMatchObject({
		reserved: 5,
		claimed: 1,
		units: 86,
	});
	expect(f.onSend).toHaveBeenCalledOnce();
});
it("refuses memory, an existing foreign schema, and an orphaned pin before writing a ledger", () => {
	const { db, file } = disk();
	const cfg = {
		identity,
		now: () => slot,
		skewMs: 0,
		watchUntil: slot + 30000,
	};
	const memory = new DatabaseSync(":memory:");
	try {
		expect(() => createLinkOrigin({ ...cfg, db: memory })).toThrow(
			"INVALID_JOURNAL",
		);
	} finally {
		memory.close();
	}
	writeFileSync(`${file}.link`, "foreign", { mode: 0o600 });
	expect(() => createLinkOrigin({ ...cfg, db })).toThrow("INVALID_JOURNAL");
	expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
	const other = disk();
	other.db.exec("CREATE TABLE other(value TEXT)");
	expect(() => createLinkOrigin({ ...cfg, db: other.db })).toThrow(
		"INVALID_JOURNAL",
	);
	expect(other.db.prepare("SELECT name FROM sqlite_schema").all()).toHaveLength(
		1,
	);
});
it("rejects a rewritten session marker before claiming", async () => {
	const f = fixture();
	await f.reserve();
	writeFileSync(`${f.file}.link`, "substitution");
	await expect(f.read()).rejects.toThrow("INVALID_JOURNAL");
	expect(f.onSend).not.toHaveBeenCalled();
	expect(f.origin.inspect().claimed).toBe(0);
});
it.each(["lost reservation", "generation", "group", "attempt", "extra"])(
	"vetoes %s without duplicate dispatch",
	async (fault) => {
		const f = fixture();
		await f.reserve();
		const operation =
			fault === "lost reservation"
				? f.reserve()
				: f.read(
						fault === "generation"
							? { attempt: { ...book, generation: 8 } }
							: fault === "group"
								? { groupHash: "8".repeat(64) }
								: fault === "attempt"
									? { attempt: { ...book, parentHash: "a".repeat(64) } }
									: { url: "forbidden" },
					);
		await expect(operation).rejects.toThrow();
		expect(f.origin.inspect()).toMatchObject({
			claimed: 0,
			reserved: 5,
			units: 86,
			stopped: true,
		});
		expect(f.onSend).not.toHaveBeenCalled();
	},
);
it("prevents a second send when a duplicate arrives concurrently and the first hook never returns", async () => {
	const started = Promise.withResolvers();
	const f = fixture({
		afterSend: (_, signal) => {
			started.resolve(signal);
			return new Promise(() => {});
		},
	});
	await f.reserve();
	const initial = f.read();
	const signal = await started.promise;
	const replies = await Promise.allSettled([initial, f.read()]);
	expect(replies.map((r) => r.status)).toEqual(["rejected", "rejected"]);
	expect(signal.aborted).toBe(true);
	expect(f.onSend).toHaveBeenCalledOnce();
	expect(f.audit().inspect()).toMatchObject({ claimed: 1, stopped: true });
});
it("does not wait for a delayed candle to reserve and serve the next L2 slot", async () => {
	const started = Promise.withResolvers(),
		release = Promise.withResolvers();
	const f = fixture({
		afterSend: (a) => {
			if (a.family === "CANDLE") {
				started.resolve();
				return release.promise;
			}
		},
	});
	await f.reserve();
	const candle = f.read({ attempt: candles[2] });
	await started.promise;
	const t = slot + 5000;
	f.set(t);
	const later = { ...book, slotAt: t, reservedAt: t };
	const { groupHash } = await f.reserve([later]);
	expect(
		(await f.read({ attempt: later, groupHash, dispatchedAt: t })).sentAt,
	).toBe(t);
	release.resolve();
	expect((await candle).sentAt).toBe(slot);
	expect(f.origin.inspect()).toMatchObject({
		reserved: 6,
		claimed: 2,
		units: 88,
	});
});
it.each(["RATE_LIMIT", "UNCERTAIN"])(
	"preserves %s after a lost reply and refuses any late retry",
	async (code) => {
		const f = fixture({
			afterSend: async () => {
				throw Error(code);
			},
		});
		await f.reserve();
		await expect(f.read()).rejects.toThrow(code);
		expect(await f.origin.handle({ type: "STOP", code: "STOP" })).toEqual({
			type: "STOPPED",
			code,
		});
		await expect(f.read()).rejects.toThrow(code);
		expect(f.onSend).toHaveBeenCalledOnce();
		expect(f.audit().inspect()).toEqual({
			claimed: 1,
			reserved: 5,
			units: 86,
			stopped: true,
			code,
		});
	},
);
it("cancels a delayed receipt on a durable STOP and never accepts its eventual completion", async () => {
	const started = Promise.withResolvers(),
		release = Promise.withResolvers();
	const f = fixture({
		afterSend: (_, signal) => {
			started.resolve(signal);
			return release.promise;
		},
	});
	await f.reserve();
	const result = f.read();
	const signal = await started.promise;
	expect(f.origin.stop("WATCH_LOST")).toBe("WATCH_LOST");
	expect(signal.aborted).toBe(true);
	await expect(result).rejects.toThrow("WATCH_LOST");
	release.resolve();
	expect(f.audit().inspect().code).toBe("WATCH_LOST");
	expect(f.rows().map((e) => e.type)).toEqual(["RESERVE", "CLAIM", "STOP"]);
});
it.each([490, 491])(
	"checks upper-bound departure with a +10ms uncertainty at local +%i",
	async (delay) => {
		const f = fixture({ skewMs: 10 });
		await f.reserve();
		f.set(slot + delay);
		if (delay === 490) expect((await f.read()).sentAt).toBe(slot + 490);
		else await expect(f.read()).rejects.toThrow("EXPIRED");
		expect(f.onSend).toHaveBeenCalledTimes(delay === 490 ? 1 : 0);
	},
);
it("rejects a handoff after the earliest possible claim and an expired watch without sending", async () => {
	const f = fixture({ skewMs: 10 });
	await f.reserve();
	await expect(f.read({ dispatchedAt: slot + 1 })).rejects.toThrow(
		"INVALID_TIME",
	);
	const other = fixture({ skewMs: 10, watchUntil: slot + 300 });
	await other.reserve();
	other.set(slot + 290);
	await expect(other.read()).rejects.toThrow("WATCH_LOST");
	for (const x of [f, other]) {
		expect(x.origin.inspect().claimed).toBe(0);
		expect(x.onSend).not.toHaveBeenCalled();
	}
});
