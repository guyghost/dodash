import { randomUUID } from "node:crypto";
import {
	autonomousQualificationImage as image,
	autonomousSharedProbeOwner as owner,
} from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { sharedProbeReport, sharedProbeWorker } from "./shared-worker.mjs";

const start = Date.UTC(2026, 11, 28),
	probeAt = start + 600000,
	slot = probeAt + 60000,
	scheduledTime = probeAt - 60000 + 49000;
const version = randomUUID();
const expected = { probeAt, scheduledTime, version };
function fixture({ fault, delay = 0, receivedAt = scheduledTime } = {}) {
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	let at = receivedAt;
	const now = () => at;
	const fake = autonomousRequest(start, now, () => ({
		quantity: 2,
		stop: 120,
	}));
	const request = vi.fn(fault ?? fake);
	const wait = vi.fn(async (ms) => {
		at += ms + delay;
	});
	class Base {
		constructor(ctx, env) {
			Object.assign(this, { ctx, env });
		}
	}
	const { AutonomousOwner, worker } = sharedProbeWorker(Base, {
		now,
		request,
		wait,
	});
	const id = { equals: (s) => s === owner },
		ctx = { id, storage, container: { running: false } };
	const env = {
		VERSION: { id: version },
		IMAGE: image,
		PROBE_AT: probeAt,
		OWNER: { idFromName: (s) => s, get: () => object },
	};
	const open = () => new AutonomousOwner(ctx, env);
	let object = open();
	const controller = { cron: "9 0 28 12 *", scheduledTime, noRetry: vi.fn() };
	const run = () => worker.scheduled(controller, env);
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	onTestFinished(() => log.mockRestore());
	const report = () => sharedProbeReport(object.projection(), expected);
	return {
		id,
		ctx,
		env,
		object,
		worker,
		run,
		request,
		wait,
		report,
		controller,
		storage,
		log,
		reopen() {
			at = scheduledTime;
			object = open();
		},
	};
}
it.each([scheduledTime + 1255, probeAt + 45000])(
	"V2: waits only until S after receipt at %i, not two minutes from admission",
	async (receivedAt) => {
		const x = fixture({ receivedAt });
		expect(await x.run()).toBe("RECORDED");
		expect(x.wait).toHaveBeenCalledExactlyOnceWith(slot - receivedAt);
		expect(x.report().results.map((r) => r.sentAt)).toEqual(
			Array(8).fill(slot),
		);
		expect(JSON.parse(x.log.mock.calls[0][0])).toEqual({
			event: "P2.1z7b",
			stage: "OWNER",
			code: "RECORDED",
			accepted: 8,
		});
	},
);
it.each([
	[scheduledTime, "10 0 28 12 *", scheduledTime, "INVALID_CRON"],
	[probeAt + 49000, "10 0 28 12 *", probeAt + 50255, "INVALID_TIME"],
	[scheduledTime, "9 0 28 12 *", probeAt + 45001, "EXPIRED"],
])(
	"V2: logs early refusal without owner lookup at %i (%s, %i)",
	async (scheduledTime, cron, receivedAt, reason) => {
		const x = fixture({ receivedAt });
		const get = vi.spyOn(x.env.OWNER, "get");
		expect(
			await x.worker.scheduled({ ...x.controller, scheduledTime, cron }, x.env),
		).toBe("REFUSED");
		expect(x.controller.noRetry).toHaveBeenCalledOnce();
		expect(x.log).toHaveBeenCalledOnce();
		expect(JSON.parse(x.log.mock.calls[0][0])).toEqual({
			event: "P2.1z7b",
			stage: "ENTRY",
			code: "REFUSED",
			reason,
			accepted: 0,
		});
		expect(get).not.toHaveBeenCalled();
		expect(x.request).not.toHaveBeenCalled();
		expect(x.wait).not.toHaveBeenCalled();
	},
);
it("V2: one concurrent claim, eight direct reads, independent replay and no redispatch even after reopening", async () => {
	const x = fixture();
	expect((await Promise.all([x.run(), x.run()])).sort()).toEqual([
		"DUPLICATE",
		"RECORDED",
	]);
	expect(x.request).toHaveBeenCalledTimes(8);
	// Check priority at dispatch, before the network can reorder messages.
	expect(
		x.request.mock.calls.map(([, init]) => JSON.parse(init.body).type),
	).toEqual([...Array(4).fill("l2Book"), ...Array(4).fill("candleSnapshot")]);
	expect(x.controller.noRetry).toHaveBeenCalledTimes(2);
	const row = x.object.projection();
	expect(JSON.parse(row.claim).units).toBe(92);
	expect(x.report().results).toHaveLength(8);
	expect(JSON.stringify([row, x.log.mock.calls])).not.toMatch(
		/levels|"px"|"sz"|"raw"|"volume"/,
	);
	x.reopen();
	expect(await x.run()).toBe("DUPLICATE");
	expect(x.request).toHaveBeenCalledTimes(8);
	expect(() =>
		sharedProbeReport(row, { ...expected, version: randomUUID() }),
	).toThrow("INVALID_JOURNAL");
	expect(() =>
		sharedProbeReport(
			{ ...row, claim: row.claim.replace('"units":92', '"units":0') },
			expected,
		),
	).toThrow("INVALID_JOURNAL");
	const events = JSON.parse(row.report);
	events.splice(1, 1);
	expect(
		sharedProbeReport({ ...row, report: JSON.stringify(events) }, expected)
			.code,
	).not.toBe("RECORDED");
});
it("V2: wrong time, cron, owner, running container, image or version cannot reserve or read", async () => {
	const x = fixture();
	expect(x.worker.fetch().status).toBe(403);
	expect(x.object.fetch().status).toBe(403);
	for (const field of [
		{ scheduledTime: probeAt - 1 },
		{ scheduledTime: slot },
		{ cron: "* * * * *" },
	])
		expect(await x.worker.scheduled({ ...x.controller, ...field }, x.env)).toBe(
			"REFUSED",
		);
	expect(await x.object.probe(scheduledTime, randomUUID())).toBe("REFUSED");
	x.ctx.container.running = true;
	expect(await x.run()).toBe("REFUSED");
	x.ctx.container.running = false;
	x.id.equals = () => false;
	expect(await x.run()).toBe("REFUSED");
	x.env.IMAGE = "other";
	expect(await x.run()).toBe("REFUSED");
	expect(x.request).not.toHaveBeenCalled();
	expect(
		x.storage.db.prepare("select count(*) as n from sqlite_schema").get().n,
	).toBe(0);
});
it.each([1, 2])(
	"V2: lost sync %i never certifies or retries a consumed slot",
	async (n) => {
		const x = fixture();
		let calls = 0;
		x.storage.sync = async () => {
			if (++calls === n) throw Error("offline");
		};
		expect(await x.run()).toBe("UNCERTAIN");
		x.reopen();
		expect(await x.run()).toBe("DUPLICATE");
		expect(x.request).toHaveBeenCalledTimes(n === 1 ? 0 : 8);
	},
);
it("V2: a changed projection cannot confirm the receipt", async () => {
	const x = fixture(),
		read = x.object.projection.bind(x.object);
	x.object.projection = () => ({ ...read(), report: "[]" });
	expect(await x.run()).toBe("UNCERTAIN");
	expect(x.request).toHaveBeenCalledTimes(8);
});
it("V2: late timer leaves a durable failed probe and no traffic", async () => {
	const x = fixture({ delay: 501 });
	expect(await x.run()).toBe("EXPIRED");
	expect(x.report().phase).toBe("failed");
	expect(x.request).not.toHaveBeenCalled();
});
it("V2: first 429 cancels outstanding reads before either queued connection can depart", async () => {
	const x = fixture({
		fault: async (_url, { body }) =>
			JSON.parse(body).coin === "BTC"
				? new Response(null, { status: 429 })
				: new Promise(() => {}),
	});
	expect(await x.run()).toBe("RATE_LIMIT");
	expect(x.report().phase).toBe("halted");
	expect(x.request).toHaveBeenCalledTimes(6);
	expect(x.request.mock.calls.every(([, o]) => o.signal.aborted)).toBe(true);
});
