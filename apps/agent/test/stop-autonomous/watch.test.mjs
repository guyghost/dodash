import {
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous,
	STOP_DAY,
} from "@dodash/models";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { digest } from "../../scripts/paper-stop-autonomous-store-proof.mjs";
import { createAutonomousJournal } from "./journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { createReleaseWatch } from "./watch.mjs";

const start = STOP_DAY.startAt;
function fixture() {
	let t = start + 1;
	const now = () => t;
	const state = resolvePaperStopAutonomous(initialPaperStopAutonomous(), {
		type: "SIMULATE",
		mode: "DAY",
		owner: "owner",
		run: "SIM-PAPER-C",
		hash: "a".repeat(64),
		now: start,
		watchUntil: start + 30000,
		leaseUntil: STOP_DAY.endAt + 300000,
	});
	const projection = {
		head: { state, seq: 1, root: "a".repeat(64) },
		confirmed: true,
	};
	const read = vi.fn(() => structuredClone(projection));
	const alert = vi.fn(({ id }) => ({ id, ackAt: t }));
	const renew = vi.fn((head, watchUntil) => {
		expect(head).toEqual(projection.head);
		projection.head = {
			seq: head.seq + 1,
			root: "b".repeat(64),
			state: resolvePaperStopAutonomous(head.state, {
				type: "WATCH",
				now: t,
				watchUntil,
			}),
		};
	});
	const stop = vi.fn();
	const watch = createReleaseWatch({ read, alert, renew, stop, now });
	return {
		watch,
		read,
		projection,
		alert,
		renew,
		stop,
		set: (time) => {
			t = time;
		},
	};
}
afterEach(() => vi.useRealTimers());
it("V3 observes only confirmed model state, confirms alert readiness and rereads the new lease", async () => {
	const f = fixture();
	expect(f.watch.inspect()).toBe("WAITING");
	expect(f.renew).not.toHaveBeenCalled();
	expect(await Promise.all([f.watch.pulse(), f.watch.pulse()])).toEqual([
		"WAITING",
		"WAITING",
	]);
	expect(f.alert).toHaveBeenCalledTimes(1);
	expect(f.alert.mock.calls[0][0]).toEqual({
		id: expect.any(String),
		status: "WAITING",
		at: start + 1,
	});
	expect(f.renew).toHaveBeenCalledTimes(1);
	expect(f.projection.head.state.code).toBe("WATCH");
	expect(f.stop).not.toHaveBeenCalled();
});
it.each(["missing", "uncertain", "forged", "stale", "backwards", "throw"])(
	"V3 no green or renewal on %s projection",
	async (fault) => {
		const f = fixture();
		switch (fault) {
			case "missing":
				f.read.mockReturnValue(null);
				break;
			case "uncertain":
				f.projection.confirmed = false;
				break;
			case "forged":
				f.projection.head.root = "not-a-hash";
				break;
			case "stale":
				f.set(start + 30000);
				break;
			case "backwards":
				f.set(start - 1);
				break;
			case "throw":
				f.read.mockImplementation(() => {
					throw Error("private");
				});
				break;
		}
		const status = fault === "stale" ? "STALE" : "UNAVAILABLE";
		expect(f.watch.inspect()).toBe(status);
		expect(await f.watch.pulse()).toBe(status);
		expect(f.stop).toHaveBeenCalledWith("WATCH_LOST");
		expect(f.renew).not.toHaveBeenCalled();
	},
);
it.each(["wrong", "late", "future", "root", "owner", "lost commit"])(
	"V3 monitor vetoes %s acknowledgement",
	async (fault) => {
		const f = fixture();
		f.alert.mockImplementation(({ id, at }) => {
			if (fault === "root") f.projection.head.root = "c".repeat(64);
			if (fault === "owner")
				f.projection.head.state = {
					...f.projection.head.state,
					owner: "foreign",
				};
			if (fault === "late") f.set(at + 2000);
			return {
				id: fault === "wrong" ? "stale" : id,
				ackAt: fault === "future" ? at + 1 : at,
			};
		});
		if (fault === "lost commit") f.renew.mockImplementation(() => {});
		expect(await f.watch.pulse()).toBe("UNAVAILABLE");
		expect(f.stop).toHaveBeenCalledWith("WATCH_LOST");
		expect(await f.watch.pulse()).toBe("UNAVAILABLE");
		expect(f.alert).toHaveBeenCalledTimes(1);
	},
);
it("V3 hanging alert is cancelled even when the port ignores its signal", async () => {
	vi.useFakeTimers();
	const f = fixture();
	const wait = Promise.withResolvers();
	f.alert.mockReturnValue(wait.promise);
	const result = f.watch.pulse();
	await vi.advanceTimersByTimeAsync(2000);
	expect(await result).toBe("UNAVAILABLE");
	const [{ id, at }, signal] = f.alert.mock.calls[0];
	expect(signal.aborted).toBe(true);
	wait.resolve({ id, ackAt: at });
	expect(f.renew).not.toHaveBeenCalled();
	expect(f.stop).toHaveBeenCalledTimes(1);
});

it("V3 only the supervisor can renew the confirmed journal after a fresh ACK", async () => {
	const storage = createJournalStorage();
	onTestFinished(storage.close);
	let at = start;
	const now = () => at,
		owner = "owner";
	const journal = createAutonomousJournal(storage, { owner, now });
	await journal.append(
		{
			type: "SIMULATE",
			mode: "DAY",
			owner,
			run: "SIM-PAPER-C",
			hash: digest("plan"),
			now: at,
			watchUntil: at + 30000,
			leaseUntil: STOP_DAY.endAt + 300000,
		},
		"plan",
	);
	at += 100;
	await expect(
		journal.append({ type: "WATCH", now: at, watchUntil: at + 300000 }),
	).rejects.toThrow();
	const watch = createReleaseWatch({
		read: journal.projection,
		alert: ({ id }) => ({ id, ackAt: now() }),
		renew: journal.renew,
		now,
		stop: vi.fn(),
	});
	expect(await watch.pulse()).toBe("WAITING");
	expect(journal.projection()).toMatchObject({
		confirmed: true,
		head: { seq: 2, state: { code: "WATCH", watchUntil: at + 300000 } },
	});
});
