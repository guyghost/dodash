import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { openLinkLab } from "./link-lab.mjs";
import {
	attempts,
	ownerPort,
	runLinkRehearsal,
	mixedAt as slot,
} from "./link-rehearsal.mjs";

const candles = attempts(slot, "CANDLE", 2),
	book = attempts(slot, "L2", 1)[0];
async function open(options) {
	const lab = await openLinkLab({ slot, ...options });
	onTestFinished(async () => {
		await lab.close();
		expect(existsSync(dirname(lab.file))).toBe(false);
	});
	expect(lab.pid).not.toBe(process.pid);
	return lab;
}
const read = (lab, attempt = book) =>
	lab.collector.read(attempt, new AbortController().signal);

it("V4: durable owner vectors and mTLS replies match memory through a blocked SOL candle and the next L2 slot", async () => {
	const results = await runLinkRehearsal();
	expect(results).toMatchObject([
		{ groups: 1, reserved: 4, delivered: 4, units: 96 },
		{ groups: 2, reserved: 9, delivered: 9, units: 94 },
	]);
	for (const row of results) expect(row.groupMs).toBeGreaterThan(0);
}, 15000);

it.each([
	["DROP_RESERVE", "UNCERTAIN", 0],
	["DROP_READ", "UNCERTAIN", 1],
	["RATE_LIMIT", "RATE_LIMIT", 1],
	["BAD_MARKET", "INVALID_SOURCE", 1],
])(
	"V3: %s never delivers or refunds the owner, and one veto closes the remote ledger",
	async (fault, code, count) => {
		const lab = await open({ fault });
		const { collector, now } = lab;
		const db = new DatabaseSync(join(dirname(lab.file), "owner.sqlite"));
		try {
			const { transport, audit } = ownerPort(db, collector, now);
			transport.dispatch([book]);
			await transport.drain();
			expect(transport.reason()).toBe(code);
			const closed = await collector.close();
			expect(closed).toMatchObject({
				confirmed: true,
				reason: code,
				remoteCode: code,
			});
			transport.dispatch([book]);
			await expect(read(lab)).rejects.toThrow(code);
			expect(audit()).toMatchObject({
				groups: 1,
				reserved: 1,
				units: 2,
				delivered: 0,
			});
			expect(await lab.status()).toEqual({
				commands: { RESERVE: 1, READ: count, STOP: 1 },
				sent: count,
				store: { claimed: count, reserved: 1, units: 2, stopped: true, code },
			});
			const cold = new DatabaseSync(lab.file, { readOnly: true });
			try {
				expect(
					cold.prepare("PRAGMA integrity_check").get().integrity_check,
				).toBe("ok");
				expect(
					cold
						.prepare("SELECT key FROM network_log ORDER BY seq")
						.all()
						.map((row) => row.key.split(":")[0]),
				).toEqual(["reserve", ...(count ? ["claim"] : []), "STOP"]);
			} finally {
				cold.close();
			}
		} finally {
			db.close();
		}
	},
);

it("V3: lost STOP receipt remains unconfirmed even if a separate audit finds the veto", async () => {
	const lab = await open({ fault: "DROP_STOP" });
	await lab.collector.reserve([book]);
	lab.collector.stop("WATCH_LOST");
	expect(lab.collector.inspect().phase).toBe("stopping");
	await expect(read(lab)).rejects.toThrow("WATCH_LOST");
	expect(await lab.collector.close()).toMatchObject({
		phase: "halted",
		reason: "WATCH_LOST",
		code: "UNCERTAIN",
		confirmed: false,
		remoteCode: null,
	});
	expect(await lab.status()).toMatchObject({
		commands: { STOP: 1, READ: 0 },
		store: { stopped: true, code: "WATCH_LOST" },
	});
});

it("V3: watchdog persists a remote veto even with frozen scenario time and no STOP", async () => {
	const lab = await open({ ttlMs: 100 });
	await expect
		.poll(async () => (await lab.status()).store.code, { timeout: 3000 })
		.toBe("WATCH_LOST");
	await expect(lab.collector.reserve([book])).rejects.toThrow("WATCH_LOST");
	expect(await lab.collector.close()).toMatchObject({
		confirmed: true,
		remoteCode: "WATCH_LOST",
	});
	expect(await lab.status()).toMatchObject({ sent: 0, store: { reserved: 0 } });
});

it("V3: synchronous owner cancellation aborts a pending TLS read before the independent STOP receipt", async () => {
	const lab = await open({ fault: "HOLD" });
	const owner = new AbortController();
	await lab.collector.reserve([book]);
	const result = lab.collector.read(book, owner.signal).catch((e) => e.message);
	await expect
		.poll(async () => (await lab.status()).sent, { timeout: 3000 })
		.toBe(1);
	owner.abort();
	expect(lab.collector.inspect().phase).toBe("stopping");
	expect(await result).toBe("STOP");
	expect(await lab.collector.close()).toMatchObject({
		confirmed: true,
		remoteCode: "STOP",
	});
	expect((await lab.release()).store).toMatchObject({
		claimed: 1,
		stopped: true,
	});
});

it.each([
	["L2", 490, 2000, null],
	["L2", 491, 2000, "EXPIRED"],
	["L2", 490, 2001, "EXPIRED"],
	["L2", 490, 499, "INVALID_TIME"],
	["CANDLE", 490, 30480, null],
	["CANDLE", 490, 30481, "EXPIRED"],
])(
	"V4: %s departure +%i ±10 ms, full receipt +%i → %s",
	async (family, sent, received, error) => {
		const lab = await open({ fault: "HOLD", skewMs: 10 });
		const group = family === "L2" ? [book] : candles;
		await lab.collector.reserve(group);
		await lab.advance(slot, slot + sent);
		const result = read(lab, group[0]).catch((e) => e.message);
		if (sent === 490) {
			await expect
				.poll(async () => (await lab.status()).sent, { timeout: 3000 })
				.toBe(1);
			await lab.advance(slot + received);
			await lab.release();
		}
		if (error) expect(await result).toBe(error);
		else
			expect(await result).toMatchObject({
				sentAt: slot + 490,
				earliestAt: slot + 480,
				latestAt: slot + 500,
				receivedAt: slot + received,
			});
		expect(await lab.collector.close()).toMatchObject({
			confirmed: true,
			code: error ?? "STOP",
		});
		expect(await lab.status()).toMatchObject({
			sent: Number(sent === 490),
			store: { claimed: 1, units: family === "L2" ? 2 : 84, stopped: true },
		});
	},
);
