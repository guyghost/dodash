import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { marketWindowCommand } from "./paper-stop-market-window.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";
import { createMarketWindowReader } from "./paper-stop-market-window-reader.mjs";
import {
	runMarketWindow,
	verifyWindowJournal,
} from "./paper-stop-market-window-runner.mjs";

const start = Date.UTC(2026, 11, 26, 12, 1);
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "window-runner-")),
		dir = join(root, "new"),
		file = join(dir, "window.sqlite");
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	const controller = new AbortController();
	let t = start;
	const io = {
		now: () => t,
		sleep: async (delay) => {
			t += delay;
		},
		signal: controller.signal,
		request: async () => {
			throw Error("private-error");
		},
	};
	return { dir, file, controller, io, run: () => runMarketWindow(dir, io) };
}
function synthetic(f, miss) {
	const initial = windowCandles(start, 12),
		next = windowCandles(start, 13);
	const calls = [];
	f.io.request = async (
		url,
		{ body, headers, method, credentials, redirect },
	) => {
		const { type, req, coin } = JSON.parse(body),
			now = f.io.now();
		const db = new DatabaseSync(f.file, { readOnly: true });
		try {
			const event = JSON.parse(
				db
					.prepare(
						"SELECT event FROM market_window_log ORDER BY seq DESC LIMIT 1",
					)
					.get().event,
			);
			const settled = db
				.prepare("SELECT count(*) n FROM market_window_exit")
				.get().n;
			calls.push({
				type,
				now,
				settled,
				body: JSON.parse(body),
				durable:
					event.productId === `${coin ?? req.coin}-USD` &&
					event.type === (coin ? "RESERVE_L2" : "RESERVE") &&
					event.now === now,
				anonymous:
					url === "https://api.hyperliquid.xyz/info" &&
					method === "POST" &&
					credentials === "omit" &&
					redirect === "error" &&
					JSON.stringify(headers) === '{"content-type":"application/json"}',
			});
		} finally {
			db.close();
		}
		if (req) {
			const lot = now >= start + 300000 ? next : initial;
			return Response.json(lot.find((rows) => rows[0].s === req.coin));
		}
		const first = now === start + 5000;
		if (first && miss) return new Response("private failure", { status: 503 });
		return Response.json({
			coin,
			time: now,
			levels: [
				[
					{ px: first ? "170" : "158", sz: "0.01", n: 1 },
					{ px: "157", sz: "1000", n: 1 },
				],
				[{ px: "171", sz: "100", n: 1 }],
			],
		});
	};
	return calls;
}
it("V2: durable anonymous reads, native multi-level sale before connector, recovered 13 and private reporting", async () => {
	const f = fixture(),
		calls = synthetic(f, false);
	const r = await f.run();
	expect(r).toMatchObject({
		status: "ended",
		code: "MATCH",
		mode: "INJECTED",
		coverage: "COMPLETE",
		candleReservations: 8,
		l2Reservations: 2,
		valid: 2,
		contacts: 1,
		sales: 1,
		unresolved: 0,
	});
	expect(r.advancedHash).toBe(r.verifiedHash);
	expect(calls).toHaveLength(10);
	expect(calls.every((c) => c.durable && c.anonymous)).toBe(true);
	expect(calls.slice(4, 6).map((c) => c.body)).toEqual(
		Array(2).fill({ type: "l2Book", coin: "SOL" }),
	);
	for (const [i, c] of calls.slice(6).entries()) {
		expect(c).toMatchObject({
			now: start + 300000,
			settled: 1,
			body: {
				type: "candleSnapshot",
				req: {
					coin: calls[i].body.req.coin,
					interval: "5m",
					startTime: start - 360000,
					endTime: start + 239999,
				},
			},
		});
	}
	expect(statSync(f.dir).mode & 0o777).toBe(0o700);
	expect(statSync(f.file).mode & 0o777).toBe(0o600);
	const db = new DatabaseSync(f.file, { readOnly: true });
	try {
		const { fill } = db.prepare("SELECT fill FROM market_window_exit").get();
		const { quantity, price, fee } = JSON.parse(fill);
		expect(price).toBeCloseTo(
			(0.01 * 158 + (quantity - 0.01) * 157) / quantity,
			10,
		);
		expect(fee).toBeCloseTo(price * quantity * 0.0006, 10);
	} finally {
		db.close();
	}
	const prior = readFileSync(f.file);
	expect(await marketWindowCommand(["report", f.dir])).toEqual(r);
	expect(JSON.stringify(r)).not.toMatch(
		/SOL|cash|levels|quantity|positions|price|private|fee"|portfolio|responses|sqlite/,
	);
	await expect(f.run()).rejects.toThrow("REFUSED");
	expect(calls).toHaveLength(10);
	expect(readFileSync(f.file).equals(prior)).toBe(true);
}, 300000);
it("V2: a missed book before contact vetoes the sale and the entire second batch", async () => {
	const f = fixture(),
		calls = synthetic(f, true);
	const r = await f.run();
	expect(r).toMatchObject({
		status: "halted",
		code: "INCOMPLETE",
		missed: 1,
		valid: 1,
		contacts: 1,
		sales: 0,
		advancedHash: null,
		candleReservations: 4,
		l2Reservations: 2,
	});
	expect(calls).toHaveLength(6);
	expect(JSON.stringify(r)).not.toContain("private");
	await expect(verifyWindowJournal(f.dir)).rejects.toThrow("INVALID_JOURNAL");
}, 180000);
it.each(["RATE_LIMIT", "STOP"])(
	"V2: %s cancels concurrent reads including a stalled transport, without retry",
	async (code) => {
		const f = fixture(),
			signals = [];
		f.io.request = async (_, { signal }) => {
			signals.push(signal);
			if (signals.length === 4) {
				if (code === "STOP") f.controller.abort();
				return new Response("private failure", { status: 429 });
			}
			return new Promise(() => {});
		};
		const r = await f.run();
		expect(r).toMatchObject({
			status: "halted",
			code,
			candleReservations: 4,
			l2Reservations: 0,
		});
		expect(signals).toHaveLength(4);
		expect(signals.every((s) => s.aborted)).toBe(true);
		expect(await marketWindowCommand(["report", f.dir])).toEqual(r);
	},
);
it("V2: refuses CLI ambiguity, invalid calendar or destination without any public read", async () => {
	const f = fixture();
	let calls = 0;
	f.io.request = async () => {
		calls++;
	};
	for (const args of [
		[],
		["--public-once"],
		["report"],
		["--public-once", f.dir, "--retry"],
		["--public", f.dir],
	])
		await expect(marketWindowCommand(args)).rejects.toThrow("INVALID_COMMAND");
	f.io.publicOnce = true;
	for (const at of [start - 1, start + 60001, start + 86400000]) {
		f.io.now = () => at;
		await expect(f.run()).rejects.toThrow("OUTSIDE_WINDOW");
	}
	expect(existsSync(f.dir)).toBe(false);
	expect(calls).toBe(0);
});
it("V2: rechecks deadlines after persistence and refuses reuse of a reservation", async () => {
	const id = "SOL-USD";
	let calls = 0;
	for (const [kind, revision, slotAt, late] of [
		["CANDLE", 12, start, 60001],
		["CANDLE", 13, start + 300000, 501],
		["L2", 12, start + 5000, 501],
	]) {
		const reader = createMarketWindowReader(
			start,
			async () => {
				calls++;
			},
			() => slotAt + late,
		);
		const state = {
			startAt: start,
			inFlight: [{ kind, revision, slotAt, reservedAt: slotAt, productId: id }],
		};
		if (kind === "L2") expect(await reader.read(state, id)).toBeNull();
		else await expect(reader.read(state, id)).rejects.toThrow("EXPIRED");
		await expect(reader.read(state, id)).rejects.toThrow("INVALID_JOURNAL");
		reader.close();
	}
	expect(calls).toBe(0);
});
it("V2: transport failure and oversized payloads return closed codes only", async () => {
	for (const oversized of [false, true]) {
		const f = fixture();
		if (oversized)
			f.io.request = async () => Response.json(["private".repeat(40000)]);
		const r = await f.run();
		expect(r).toMatchObject({
			status: "failed",
			code: "INVALID_SOURCE",
			l2Reservations: 0,
		});
		expect(JSON.stringify(r)).not.toContain("private");
	}
});
