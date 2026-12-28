import { DatabaseSync } from "node:sqlite";
import { STOP_DAY as grid, inspectAutonomousNetwork } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { createNetworkCollector } from "./network-collector.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";

const slot = grid.firstDueAt + grid.intervalMs;
const candles = grid.products.map((productId) => ({
	family: "CANDLE",
	productId,
	slotAt: slot,
	generation: 1,
	revision: 2,
	parentHash: "f".repeat(64),
	reservedAt: slot,
}));
const book = { ...candles[2], family: "L2", revision: 1 };
function fixture(options = {}) {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	let at = slot;
	const now = () => at;
	const request = vi.fn(
		autonomousRequest(grid.startAt, now, () => ({ quantity: 2, stop: 120 })),
	);
	const owner = new AbortController();
	const config = {
		...syntheticNetwork(),
		now,
		db,
		request,
		collectorNow: now,
		checkOwner: () => true,
		...options,
	};
	const open = () => createNetworkCollector(config);
	const collector = open();
	const read = (attempt = book) => collector.read(attempt, owner.signal);
	return {
		collector,
		read,
		request,
		owner,
		open,
		set: (t) => {
			at = t;
		},
	};
}
it("V2: rebuilds only the two anonymous POST shapes from a confirmed group", async () => {
	const commands = [];
	const { collector, read, request } = fixture({
		link: (cmd, accept) => {
			commands.push(cmd);
			return accept(cmd);
		},
	});
	collector.reserve([...candles, book]);
	for (const entry of [book, ...candles]) await read(entry);
	expect(collector.inspect()).toEqual({
		reserved: 5,
		claimed: 5,
		units: 86,
		stopped: false,
		code: null,
	});
	expect(request).toHaveBeenCalledTimes(5);
	for (const [i, [url, init]] of request.mock.calls.entries()) {
		const command = commands[i];
		expect(Object.keys(command).sort()).toEqual([
			"attempt",
			"keyHash",
			"routeHash",
			"run",
		]);
		expect(Object.isFrozen(command) && Object.isFrozen(command.attempt)).toBe(
			true,
		);
		expect(url).toBe("https://api.hyperliquid.xyz/info");
		expect(init).toEqual({
			method: "POST",
			headers: { "content-type": "application/json" },
			redirect: "error",
			credentials: "omit",
			signal: expect.any(AbortSignal),
			body: expect.any(String),
		});
		const close = grid.startAt + 2 * grid.intervalMs;
		expect(JSON.parse(init.body)).toEqual(
			i === 0
				? { type: "l2Book", coin: "SOL" }
				: {
						type: "candleSnapshot",
						req: {
							coin: grid.products[i - 1].slice(0, -4),
							interval: "5m",
							startTime: grid.startAt,
							endTime: close - 1,
						},
					},
		);
	}
});
it.each([
	{ url: "forbidden" },
	{ headers: {} },
	{ body: {} },
	{ productId: "DOGE-USD" },
	{ generation: 2 },
	{ parentHash: "a".repeat(64) },
])("V2: rejects non-reserved data %o before the request", async (delta) => {
	const { collector, read, request } = fixture();
	collector.reserve([book]);
	await expect(read({ ...book, ...delta })).rejects.toThrow("INVALID_JOURNAL");
	expect(request).not.toHaveBeenCalled();
});
it("V1/V3: no route in the account inventory means no allocation or fallback", () => {
	const { proof, target } = syntheticNetwork();
	expect(inspectAutonomousNetwork(proof, target, null, slot)).toEqual({
		code: "BLOCKED",
		allocation: null,
	});
	expect(() => fixture({ observe: () => null })).toThrow("BUDGET");
	expect(() => fixture({ request: undefined })).toThrow("INVALID_CONFIG");
});
it("V2: lost observation or watch at the last handoff vetoes the whole group", async () => {
	let valid = true;
	const { observe } = syntheticNetwork();
	for (const route of [false, true]) {
		valid = true;
		const { collector, request, read } = fixture({
			observe: () => (!route || valid ? observe() : null),
			checkOwner: () => valid,
			link: (cmd, accept) => {
				valid = false;
				return accept(cmd);
			},
		});
		collector.reserve(candles);
		await expect(read(candles[0])).rejects.toThrow(
			route ? "BUDGET" : "WATCH_LOST",
		);
		expect(collector.inspect()).toMatchObject({ units: 84, stopped: true });
		expect(request).not.toHaveBeenCalled();
	}
});
it("V2: authenticates both capability identities and closes a disconnected command", async () => {
	for (const operation of ["substitute", "forge", "disconnect"]) {
		let late;
		const { collector, read, request } = fixture({
			async link(cmd, accept) {
				late = () => accept(cmd);
				if (operation === "disconnect") throw Error("private details");
				if (operation === "substitute") return accept({ ...cmd });
				return { ...(await accept(cmd)) };
			},
		});
		collector.reserve([book]);
		await expect(read()).rejects.toThrow(
			operation === "disconnect" ? "UNCERTAIN" : "MISMATCH",
		);
		await expect(late()).rejects.toThrow();
		expect(request).toHaveBeenCalledTimes(Number(operation === "forge"));
	}
});
it("V2: concurrent duplicate cannot send twice and survives reopening the collector", async () => {
	const { collector, read, request, open } = fixture();
	collector.reserve([book]);
	const results = await Promise.allSettled([read(), read()]);
	expect(results.map((x) => x.status)).toEqual(["rejected", "rejected"]);
	const next = open();
	expect(next.inspect()).toMatchObject({ claimed: 1, units: 2, stopped: true });
	expect(() => next.reserve([book])).toThrow("INVALID_JOURNAL");
	expect(request).toHaveBeenCalledOnce();
});
it("V2: STOP cancels a lost reply and prevents late delivery even if the request ignores abort", async () => {
	const gate = Promise.withResolvers();
	const { collector, request, read, owner, open } = fixture();
	request.mockReturnValueOnce(gate.promise);
	collector.reserve([book]);
	const p = read();
	owner.abort();
	await expect(p).rejects.toThrow("STOP");
	expect(request.mock.calls[0][1].signal.aborted).toBe(true);
	gate.resolve({ status: 200, body: new Blob(["{}"]).stream() });
	expect(open().inspect()).toMatchObject({
		code: "STOP",
		units: 2,
		claimed: 1,
	});
});
it.each([
	[429, "RATE_LIMIT"],
	[502, "INCOMPLETE"],
	[200, "INVALID_SOURCE"],
])("V2: %s never becomes a valid receipt", async (status, code) => {
	const { collector, request, read, open } = fixture();
	collector.reserve([book]);
	request.mockResolvedValueOnce({ status, body: new Blob(["{}"]).stream() });
	await expect(read()).rejects.toThrow(code);
	expect(open().inspect()).toMatchObject({ code, units: 2 });
	expect(request).toHaveBeenCalledOnce();
});
it.each([
	[490, 2000, "L2", null],
	[491, 2000, "L2", "EXPIRED"],
	[490, 2001, "L2", "EXPIRED"],
	[490, 30480, "CANDLE", null],
	[490, 30481, "CANDLE", "EXPIRED"],
	[9, 500, "L2", "INVALID_TIME"],
	[490, 499, "L2", "INVALID_TIME"],
])(
	"V3: actual departure %i ±10 ms, complete receipt %i ms, %s → %s",
	async (sent, received, family, code) => {
		const f = fixture({
			...syntheticNetwork(10),
			collectorNow: () => slot + sent,
			async link(command, accept) {
				const receipt = await accept(command);
				f.set(slot + received);
				return receipt;
			},
		});
		const attempts = family === "L2" ? [book] : candles;
		f.collector.reserve(attempts);
		const result = f.read(attempts[0]);
		if (code) await expect(result).rejects.toThrow(code);
		else
			expect(await result).toMatchObject({
				earliestAt: slot + 480,
				sentAt: slot + 490,
				latestAt: slot + 500,
				receivedAt: slot + received,
			});
		expect(f.request).toHaveBeenCalledTimes(Number(sent >= 10 && sent <= 490));
		expect(f.open().inspect()).toMatchObject({
			code,
			claimed: 1,
			units: family === "L2" ? 2 : 84,
		});
	},
);

it("V3: four books every 5 s keep moving at the minute boundary after confirmed receipts and reopen", async () => {
	const f = fixture();
	let collector = f.collector;
	const { signal } = new AbortController();
	for (let i = 0; i <= 12; i++) {
		const slotAt = slot + i * 5000;
		f.set(slotAt);
		if (i === 12) collector = f.open();
		const entries = grid.products.map((productId) => ({
			...book,
			slotAt,
			reservedAt: slotAt,
			productId,
			revision: 2,
		}));
		collector.reserve(entries);
		await Promise.all(entries.map((a) => collector.read(a, signal)));
	}
	expect(f.request).toHaveBeenCalledTimes(52);
	expect(f.open().inspect()).toEqual({
		reserved: 52,
		claimed: 52,
		units: 104,
		code: null,
		stopped: false,
	});
});
it("V3: a queued command cannot backdate departure to before its SQLite claim", async () => {
	const f = fixture({
		collectorNow: () => slot + 10,
		link(command, accept) {
			f.set(slot + 400);
			return accept(command);
		},
	});
	f.collector.reserve([book]);
	await expect(f.read()).rejects.toThrow("INVALID_TIME");
	expect(f.request).not.toHaveBeenCalled();
	expect(f.open().inspect()).toMatchObject({
		code: "INVALID_TIME",
		claimed: 1,
		units: 2,
	});
});
it("V2: an owner clock rollback persists a veto even when its timestamp is unusable", async () => {
	const f = fixture();
	f.collector.reserve([book]);
	f.set(slot - 1);
	await expect(f.read()).rejects.toThrow("INVALID_TIME");
	expect(f.request).not.toHaveBeenCalled();
	expect(f.open().inspect()).toMatchObject({
		code: "INVALID_TIME",
		claimed: 0,
		units: 2,
	});
});
