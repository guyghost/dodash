import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STOP_DAY as grid } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { signedDossier } from "./signed-dossier.mjs";
import { createSignedDaySession } from "./signed-session.mjs";

// Only the test supervisor advances the wall clock or acknowledges an alert.
// Market data is generated locally, even when exercising the signed ARM path.
function prepare({ file, delay = 0, reply, late = 0 } = {}) {
	const storage = createJournalStorage(file);
	const head = () =>
		JSON.parse(storage.db.prepare("select body from aj_head").get().body).head;
	let at = grid.startAt - 10000;
	const now = () => at;
	const { admission, input } = signedDossier(now);
	const grant = admission.admit(input);
	expect(grant).toBeTruthy();
	const source = autonomousRequest(
		grid.startAt,
		now,
		(id) => head().state.positions[id],
		() => true,
	);
	const calls = [];
	const session = createSignedDaySession({
		storage,
		now,
		async alert({ id }) {
			at += delay;
			return { id, ackAt: at };
		},
		async waitUntil(slot, signal) {
			signal.throwIfAborted();
			at = slot + late;
		},
		request(url, options) {
			calls.push({ at, type: JSON.parse(options.body).type });
			return reply ? reply(options.signal) : source(url, options);
		},
	});
	onTestFinished(async () => {
		try {
			if (session.inspect().phase === "running") await session.stop();
		} finally {
			storage.close();
			vi.restoreAllMocks();
		}
	});
	async function wake(supervised = true) {
		const target = await storage.getAlarm();
		if (!(target > at)) throw Error("INVALID_TIME");
		if (supervised && head().state.watchUntil - target <= 120000) {
			at = Math.max(at, target - 3000);
			expect(["WAITING", "HEALTHY"]).toContain(await session.pulse());
		}
		at = target;
		return session.alarm();
	}
	async function first() {
		expect(await session.start(grant)).toBe("SCHEDULED");
		while ((await storage.getAlarm()) < grid.firstDueAt - 1000)
			expect(await wake()).toBe("SCHEDULED");
		return wake();
	}
	return { session, grant, storage, head, now, calls, wake, first };
}

it("V1: a copied grant cannot create an owner, schedule or invoke an engine", async () => {
	const { grant, session, storage } = prepare();
	expect(await session.start(structuredClone(grant))).toBe("REFUSED");
	expect(await session.start(grant)).toBe("REFUSED");
	expect(await storage.getAlarm()).toBeNull();
	expect(session.inspect()).toMatchObject({
		phase: "failed",
		counts: { candidates: 0, requests: 0 },
	});
});

it("V2: a refused rival cannot veto the confirmed owner's pending alarm", async () => {
	const { session, grant, storage, now, wake } = prepare();
	expect(await session.start(grant)).toBe("SCHEDULED");
	const deadline = await storage.getAlarm();
	const rival = createSignedDaySession({
		storage,
		now,
		request: vi.fn(),
		waitUntil: vi.fn(),
		alert: vi.fn(),
	});
	const { admission, input } = signedDossier(now);
	expect(await rival.start(admission.admit(input))).toBe("REFUSED");
	await rival.stop();
	expect(
		storage.db.prepare("select code from release_veto").get(),
	).toBeUndefined();
	expect(await storage.getAlarm()).toBe(deadline);
	expect(await wake()).toBe("SCHEDULED");
});

it.each([1, 2])(
	"V2: session STOP wins ARM synchronization %i before computation",
	async (barrier) => {
		const { session, grant, storage } = prepare();
		let n = 0;
		storage.sync = async () => {
			if (++n === barrier) await session.stop();
		};
		expect(await session.start(grant)).toBe("REFUSED");
		expect(session.inspect()).toMatchObject({
			phase: "halted",
			code: "STOP",
			counts: { candidates: 0, requests: 0 },
		});
		expect(
			storage.db.prepare("select code from release_veto").get()?.code,
		).toBe("STOP");
		expect(await storage.getAlarm()).toBeNull();
	},
);

it("V2/V3: early alarms, 1.9 s independent alert, native C1, verified owner transfer and private STOP", async () => {
	const { session, grant, head, first, calls, storage, wake } = prepare({
		delay: 1900,
	});
	expect(await first()).toBe("SCHEDULED");
	expect(calls).toEqual(
		Array(4).fill({ at: grid.firstDueAt, type: "candleSnapshot" }),
	);
	expect(head().state).toMatchObject({
		simulated: false,
		code: "PUBLISHED",
		revision: 1,
		summary: { rows: 804 },
	});
	expect(await session.start(grant)).toBe("REFUSED");
	expect(await session.alarm()).toBe("DUPLICATE");
	expect(await session.recover()).toBe("RECOVERED");
	expect(head().state).toMatchObject({ generation: 3, revision: 1 });
	while (head().state.revision < 2) expect(await wake()).toBe("SCHEDULED");
	expect(head().state.summary.rows).toBe(812);
	expect(await session.stop()).toBe("STOPPED");
	expect(head().state.code).toBe("STOP");
	expect(await storage.getAlarm()).toBeNull();
	expect(session.inspect()).toMatchObject({
		phase: "halted",
		code: "STOP",
		counts: { requests: 8, candidates: 2, publications: 2 },
	});
}, 60000);

it("V3: a missing renewal stops before the first candle", async () => {
	const { session, grant, storage, calls, wake } = prepare();
	expect(await session.start(grant)).toBe("SCHEDULED");
	for (let i = 0; i < 6 && session.inspect().phase === "running"; i++)
		await wake(false);
	expect(session.inspect()).toMatchObject({
		phase: "halted",
		code: "WATCH_LOST",
	});
	expect(await storage.getAlarm()).toBeNull();
	expect(calls).toHaveLength(0);
});

it("V3: waking 501 ms late cannot consume a stale slot", async () => {
	const { first, calls, storage } = prepare({ late: 501 });
	expect(await first()).toBe("STOPPED");
	expect(calls).toHaveLength(0);
	expect(await storage.getAlarm()).toBeNull();
});

it("V3: 429 consumes every reservation without retry or later authority", async () => {
	const { session, first, head, storage } = prepare({
		reply: async () => ({ status: 429 }),
	});
	expect(await first()).toBe("STOPPED");
	expect(head().state).toMatchObject({
		owner: null,
		code: "RATE_LIMIT",
		revision: 0,
		summary: { candles: 4 },
	});
	expect(await session.alarm()).toBe("DUPLICATE");
	expect(session.inspect()).toMatchObject({
		phase: "halted",
		code: "RATE_LIMIT",
		counts: { requests: 4, candidates: 0 },
	});
	expect(await storage.getAlarm()).toBeNull();
});

it("V3: independent STOP interrupts an in-flight batch; delayed bodies cannot publish", async () => {
	const gate = Promise.withResolvers(),
		pending = Promise.withResolvers();
	const { session, first, head, storage } = prepare({
		reply(signal) {
			gate.resolve(signal);
			return pending.promise;
		},
	});
	const done = first();
	const signal = await gate.promise;
	expect(await session.stop()).toBe("STOPPED");
	expect(signal.aborted).toBe(true);
	pending.resolve({ status: 429 });
	expect(await done).toBe("STOPPED");
	expect(await storage.getAlarm()).toBeNull();
	expect(head().state).toMatchObject({ code: "STOP", revision: 0 });
});

// Explicit slow bench: never make a live call, and never overwrite a prior run.
it.runIf(process.env.PAPER_SIGNED_DAY === "1")(
	"V4: 288 signed DAY native publications, independent replay and durable closure",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "signed-day-"));
		console.log("OFFLINE private directory:", dir);
		const { session, grant, wake, head, storage } = prepare({
			file: join(dir, "owner.sqlite"),
		});
		let result = await session.start(grant);
		let lastWake = performance.now();
		for (let n = 0; result === "SCHEDULED" && n < 20000; n++) {
			lastWake = performance.now();
			result = await wake();
		}
		const lastWakeMs = Math.ceil(performance.now() - lastWake);
		const alarmCleared = (await storage.getAlarm()) === null;
		const { summary, code } = head().state;
		console.log(
			JSON.stringify({
				...session.inspect(),
				summary,
				economic: code,
				lastWakeMs,
				alarmCleared,
			}),
		);
		expect(result).toBe("COMPLETE");
		expect(session.inspect()).toMatchObject({
			environment: "OFFLINE",
			authorization: "NOT_AUTHORIZED",
			phase: "ended",
			code: "COMPLETE",
			counts: {
				candidates: 288,
				publications: 288,
				books: summary.books,
				requests: 1152 + summary.books,
			},
		});
		expect(summary).toMatchObject({
			publications: 288,
			decisions: 1152,
			candles: 1152,
			rows: 3100,
		});
		expect(summary.sales).toBeGreaterThan(0);
		expect(await storage.getAlarm()).toBeNull();
		expect(await session.alarm()).toBe("DUPLICATE");
	},
	1800000,
);
