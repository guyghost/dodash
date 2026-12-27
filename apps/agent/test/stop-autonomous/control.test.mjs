import {
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous,
	STOP_DAY,
} from "@dodash/models";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createReleaseControl } from "./control.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const start = STOP_DAY.startAt;
function fixture(watchMs = 300000) {
	const storage = createJournalStorage();
	onTestFinished(storage.close);
	let t = start;
	for (const name of ["sync", "getAlarm", "setAlarm", "deleteAlarm"])
		vi.spyOn(storage, name);
	const state = resolvePaperStopAutonomous(initialPaperStopAutonomous(), {
		type: "SIMULATE",
		mode: "DAY",
		owner: "owner",
		run: "SIM-PAPER-C",
		hash: "a".repeat(64),
		now: t,
		watchUntil: t + watchMs,
		leaseUntil: STOP_DAY.endAt + 300000,
	});
	const projection = {
		head: { state, seq: 1, root: "a".repeat(64) },
		confirmed: true,
	};
	const read = vi.fn(() => structuredClone(projection)),
		veto = vi.fn(),
		cancel = vi.fn(),
		destroy = vi.fn();
	const build = () =>
		createReleaseControl({
			storage,
			read,
			veto,
			cancel,
			destroy,
			now: () => t,
		});
	return {
		build,
		control: build(),
		projection,
		storage,
		read,
		cancel,
		destroy,
		veto,
		set: (at) => {
			t = at;
		},
	};
}
afterEach(() => vi.useRealTimers());
it("V3 no initial alarm or work; transfer only after durable wake, no effect on duplicate or early wake", async () => {
	const f = fixture(),
		work = vi.fn(({ guard, id }) => {
			guard();
			return start + id * 10000;
		});
	expect(f.storage.setAlarm).not.toHaveBeenCalled();
	expect(await f.control.alarm(work)).toBe("DUPLICATE");
	const first = f.control.slice(1, work);
	expect(await f.build().slice(1, work)).toBe("DUPLICATE");
	expect(await first).toBe("SCHEDULED");
	expect(f.storage.setAlarm.mock.calls).toEqual([
		[start + 120000],
		[start + 10000],
	]);
	expect(await f.build().alarm(work)).toBe("DUPLICATE");
	expect(await f.control.slice(1, work)).toBe("DUPLICATE");
	f.set(start + 10050);
	expect(await f.build().alarm(work)).toBe("SCHEDULED");
	expect(work).toHaveBeenCalledTimes(2);
	expect(await f.storage.getAlarm()).toBe(start + 20000);
	expect(f.veto).not.toHaveBeenCalled();
});
it("V3 durable STOP aborts blocked work independently and cannot be undone by stale handles or late replies", async () => {
	const f = fixture();
	const started = Promise.withResolvers(),
		pending = Promise.withResolvers();
	const task = f.control.slice(1, (ctx) => {
		started.resolve(ctx);
		return pending.promise;
	});
	const { signal, guard } = await started.promise;
	const stop = f.control.stop();
	expect(signal.aborted).toBe(true);
	expect(guard).toThrow();
	expect(() => f.build().guard()).toThrow("STOP");
	expect(await stop).toBe("STOPPED");
	expect(await task).toBe("STOPPED");
	pending.resolve(start + 2000);
	expect(await f.control.stop("UNCERTAIN")).toBe("STOPPED");
	expect(f.veto).toHaveBeenCalledExactlyOnceWith("STOP", start);
	expect(f.cancel).toHaveBeenCalledOnce();
	expect(f.destroy).toHaveBeenCalledOnce();
	expect(await f.storage.getAlarm()).toBeNull();
	const replay = vi.fn();
	expect(await f.build().alarm(replay)).toBe("STOPPED");
	expect(replay).not.toHaveBeenCalled();
});
it.each([
	"missing alarm",
	"unconfirmed",
	"outstanding",
	"calculating",
	"owner",
	"root",
	"late handoff",
	"lost sync",
	"lost claim",
	"throw",
])("V3 rejects uncertain slice: %s", async (fault) => {
	const f = fixture(),
		{ projection: p, storage: s } = f;
	if (fault === "missing alarm") s.getAlarm.mockResolvedValueOnce(null);
	if (fault === "lost sync")
		s.sync.mockResolvedValueOnce().mockRejectedValueOnce(Error("secret"));
	if (fault === "lost claim") s.sync.mockRejectedValueOnce(Error("secret"));
	const work = vi.fn(() => {
		if (fault === "unconfirmed") p.confirmed = false;
		if (fault === "outstanding")
			p.head.state = resolvePaperStopAutonomous(p.head.state, {
				type: "RESERVE",
				owner: "owner",
				revision: 1,
				now: STOP_DAY.firstDueAt,
			});
		if (fault === "calculating") p.head.state = { ...p.head.state, token: {} };
		if (fault === "owner") p.head.state = { ...p.head.state, owner: "foreign" };
		if (fault === "late handoff") f.set(start + 120000);
		if (fault === "throw") throw Error("private");
		return start + 10000;
	});
	let result = await f.control.slice(1, work);
	if (fault === "root") {
		expect(result).toBe("SCHEDULED");
		f.set(start + 10000);
		p.head.root = "b".repeat(64);
		result = await f.build().alarm(work);
	}
	expect(result).toBe("STOPPED");
	expect(f.veto).toHaveBeenCalledExactlyOnceWith(
		"UNCERTAIN",
		expect.any(Number),
	);
	expect(f.destroy).toHaveBeenCalledOnce();
	expect(await s.getAlarm()).toBeNull();
	if (["lost claim", "missing alarm"].includes(fault))
		expect(work).not.toHaveBeenCalled();
});
it.each([30000, 300000])(
	"V3 lost renewal and blocked work are bounded, watchMs=%i",
	async (watchMs) => {
		vi.useFakeTimers();
		const f = fixture(watchMs),
			started = Promise.withResolvers();
		const task = f.control.slice(1, ({ deadline, signal }) => {
			started.resolve({ deadline, signal });
			return new Promise(() => {});
		});
		const { deadline, signal } = await started.promise;
		expect(deadline).toBe(start + Math.min(watchMs, 120000));
		f.set(deadline);
		await vi.advanceTimersByTimeAsync(deadline - start);
		expect(await task).toBe("STOPPED");
		expect(signal.aborted).toBe(true);
		expect(f.veto).toHaveBeenCalledWith(
			watchMs === 30000 ? "WATCH_LOST" : "UNCERTAIN",
			deadline,
		);
		expect(f.destroy).toHaveBeenCalledOnce();
	},
);
it("V3 STOP remains durable and shutdown is uncertain when cancellation or cleanup stalls", async () => {
	vi.useFakeTimers();
	const f = fixture();
	f.cancel.mockImplementation(() => new Promise(() => {}));
	f.destroy.mockResolvedValue(false);
	const result = expect(f.control.stop()).rejects.toThrow("UNCERTAIN");
	await vi.advanceTimersByTimeAsync(4000);
	await result;
	expect(() => f.build().guard()).toThrow("STOP");
	expect(f.veto).toHaveBeenCalledOnce();
	expect(f.destroy).toHaveBeenCalledOnce();
});
it("V3 even a veto storage fault must still trigger independent teardown", async () => {
	const f = fixture();
	f.storage.transactionSync = () => {
		throw Error("private");
	};
	await expect(f.control.stop()).rejects.toThrow("UNCERTAIN");
	expect(f.cancel).toHaveBeenCalledOnce();
	expect(f.destroy).toHaveBeenCalledOnce();
	expect(f.veto).toHaveBeenCalledOnce();
});

it("V3 restores a consumed early alarm without replaying work", async () => {
	const f = fixture(),
		work = vi.fn(() => start + 10000);
	await f.control.slice(1, work);
	await f.storage.deleteAlarm();
	expect(await f.build().alarm(work)).toBe("DUPLICATE");
	expect(await f.storage.getAlarm()).toBe(start + 10000);
	expect(work).toHaveBeenCalledOnce();
});
it.each(["slice", "alarm"])(
	"V3 fails closed if SQLite cannot open during %s",
	async (method) => {
		const f = fixture();
		vi.spyOn(f.storage.sql, "exec").mockImplementationOnce(() => {
			throw Error("private");
		});
		const work = vi.fn();
		expect(
			await (method === "slice"
				? f.control.slice(1, work)
				: f.control.alarm(work)),
		).toBe("STOPPED");
		expect(work).not.toHaveBeenCalled();
		expect(f.destroy).toHaveBeenCalledOnce();
	},
);
it("V3 cannot call work on a changed root while arming the watchdog", async () => {
	const f = fixture(),
		work = vi.fn();
	f.storage.sync.mockImplementationOnce(async () => {
		f.projection.head.root = "b".repeat(64);
	});
	expect(await f.control.slice(1, work)).toBe("STOPPED");
	expect(work).not.toHaveBeenCalled();
});
it("V3 cannot hand off at lease expiry", async () => {
	const f = fixture(10000);
	expect(await f.control.slice(1, () => start + 10000)).toBe("STOPPED");
	expect(await f.storage.getAlarm()).toBeNull();
});
