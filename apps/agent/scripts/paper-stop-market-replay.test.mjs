import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { syntheticCollectorResponses } from "./paper-stop-collector-fixture.mjs";
import { marketReplayCommand } from "./paper-stop-market-replay.mjs";
import { marketReplaySourceHash } from "./paper-stop-market-replay-engine.mjs";
import {
	marketReplayReport,
	runMarketReplay,
} from "./paper-stop-market-replay-runner.mjs";

const base = Date.UTC(2026, 11, 23, 12, 1),
	start = base + 2 * 86400000;
const products = ["BTC", "ETH", "SOL", "XRP"];
const history = syntheticCollectorResponses(12, base).map((rows) =>
	rows.map((r) => ({ ...r, t: r.t + start - base, T: r.T + start - base })),
);
const flat = Object.fromEntries(products.map((c) => [`${c}-USD`, null]));
function fixture({
	positions = flat,
	stale = false,
	fail = false,
	depth = "2",
	bid = "100",
	late = 0,
} = {}) {
	const root = mkdtempSync(join(tmpdir(), "market-replay-")),
		dir = join(root, "new");
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	let t = start;
	const calls = [];
	const controller = new AbortController();
	const bookHash = "1".repeat(64),
		checkpointHash = "2".repeat(64),
		traceHash = "3".repeat(64),
		sourceHash = marketReplaySourceHash(start, history);
	const committed = { sourceHash, bookHash, checkpointHash, traceHash };
	const io = {
		now: () => t,
		sleep: async (delay) => {
			t += delay + late;
		},
		signal: controller.signal,
		request: async (_url, { body }) => {
			const { type, coin, req } = JSON.parse(body);
			const product = coin ?? req.coin;
			const db = new DatabaseSync(join(dir, "market.sqlite"), {
				readOnly: true,
			});
			try {
				const row = db
					.prepare(
						"select event from market_replay_log order by seq desc limit 1",
					)
					.get();
				const reservation = JSON.parse(row.event);
				calls.push({
					product,
					type,
					durable:
						reservation.type === "RESERVE" &&
						reservation.productId === `${product}-USD`,
				});
			} finally {
				db.close();
			}
			if (type === "candleSnapshot")
				return Response.json(history[products.indexOf(product)]);
			if (fail) return new Response(null, { status: 429 });
			return Response.json({
				coin,
				time: t - (stale ? 2500 : 0),
				levels: [
					[{ px: bid, sz: depth, n: 1 }],
					[{ px: "110", sz: "2", n: 1 }],
				],
			});
		},
		compute: async () => ({ ...committed, positions }),
		verify: async () => ({
			...committed,
			fullHash: bookHash,
			resumedHash: bookHash,
		}),
	};
	return { dir, io, calls, controller, run: () => runMarketReplay(dir, io) };
}
const protectedSol = {
	...flat,
	"SOL-USD": { side: "LONG", stop: 101, quantity: 1, enteredAt: start - 60000 },
};
it("V2: flat books get four diagnostics only; each dispatch already has a committed reservation", async () => {
	const f = fixture();
	const r = await f.run();
	expect(r).toMatchObject({
		status: "ended",
		code: "MATCH",
		coverage: "COMPLETE",
		valid: 4,
		protectedCount: 0,
		contacts: 0,
		l2Reservations: 4,
	});
	expect(f.calls).toHaveLength(8);
	expect(f.calls.every((c) => c.durable)).toBe(true);
	expect(JSON.stringify(r)).not.toMatch(
		/cash|levels|quantity|positions|dailyPnl|portfolio|responses/,
	);
	expect(await marketReplayCommand(["report", f.dir])).toEqual(r);
	await expect(f.run()).rejects.toThrow();
	expect(f.calls).toHaveLength(8);
});
it.each(["2", "0.1"])(
	"V2: stops reading a contacted position, including shallow depth %s",
	async (depth) => {
		const f = fixture({ positions: protectedSol, depth });
		expect(await f.run()).toMatchObject({
			status: "ended",
			contacts: 1,
			l2Reservations: 4,
		});
	},
);
it("V2: only a protected product without contact consumes all twelve slots", async () => {
	const f = fixture({ positions: protectedSol, bid: "105" });
	expect(await f.run()).toMatchObject({
		valid: 15,
		contacts: 0,
		l2Reservations: 15,
	});
	expect(f.calls.slice(8).every((c) => c.product === "SOL" && c.durable)).toBe(
		true,
	);
});
it.each([{ stale: true }, { late: 501 }])(
	"V2: dropped frames are never replaced %o",
	async (options) => {
		const f = fixture(options);
		expect(await f.run()).toMatchObject({
			code: "MATCH",
			coverage: "PARTIAL",
			valid: 0,
			missed: 4,
		});
		expect(f.calls).toHaveLength(options.stale ? 8 : 4);
	},
);
it("V2: 429 aborts the session even with concurrent requests", async () => {
	const f = fixture({ fail: true, positions: protectedSol });
	expect(await f.run()).toMatchObject({ status: "halted", code: "RATE_LIMIT" });
	expect(f.calls.length).toBeLessThanOrEqual(8);
	expect(marketReplayReport(f.dir).status).toBe("halted");
});
it("V2: STOP cancels before the next dispatch", async () => {
	const f = fixture();
	f.io.sleep = async () => f.controller.abort();
	expect(await f.run()).toMatchObject({ status: "halted", code: "STOP" });
	expect(f.calls).toHaveLength(4);
});
it("V2: refuses CLI ambiguity, missing destination and out-of-window launch without a request", async () => {
	const f = fixture();
	for (const args of [
		[],
		["--public-once"],
		["--public-once", f.dir, "--retry"],
		["--public", f.dir],
	])
		await expect(marketReplayCommand(args)).rejects.toThrow("INVALID_COMMAND");
	f.io.now = () => start - 1;
	await expect(f.run()).rejects.toThrow();
	expect(f.calls).toEqual([]);
	expect(existsSync(f.dir)).toBe(false);
});
it("V2: refuses a different replay trace even when final cash and book match", async () => {
	const f = fixture();
	const verify = f.io.verify;
	f.io.verify = async () => ({
		...(await verify()),
		traceHash: "f".repeat(64),
	});
	expect(await f.run()).toMatchObject({ status: "failed", code: "MISMATCH" });
});
it("V2: invalid source does not reach the engine or leak response data", async () => {
	const f = fixture();
	f.io.request = async () => Response.json(["private body"]);
	const r = await f.run();
	expect(r.status).toBe("failed");
	expect(r.l2Reservations).toBe(0);
	expect(JSON.stringify(r)).not.toContain("private body");
});
