import { afterEach, expect, it, vi } from "vitest";
import { ABC_CONTINUOUS as pilot } from "./paper-abc-continuous.js";
import type { WatchEvidence, WatchSnapshot } from "./paper-abc-watch.js";
import { createPaperAbcWatch } from "./paper-abc-watch.machine.js";

const { runId, version, mode, firstClose } = pilot;
const expectedRun = { runId, version, mode, private: true, approved: true };
function sample(cursor = 0): WatchEvidence {
	return {
		runId,
		version,
		control: { state: "waiting", stopped: false, cursor },
		revisions: { A: cursor, B: cursor, C: cursor },
		lastClose: cursor ? pilot.startAt + cursor * pilot.intervalMs : null,
	};
}
function fixture() {
	let saved: WatchSnapshot | null = null;
	const journal = {
		load: vi.fn(() => saved),
		save: vi.fn((previous: WatchSnapshot, next: WatchSnapshot) => {
			if (saved) expect(previous).toEqual(saved);
			saved = structuredClone(next);
		}),
	};
	const read = vi.fn<
		(signal: AbortSignal) => WatchEvidence | Promise<WatchEvidence>
	>(() => sample());
	const io = {
		expectedRun,
		read,
		journal,
		now: vi.fn(() => firstClose + 300000),
	};
	return { io, watch: createPaperAbcWatch(io) };
}
afterEach(() => vi.useRealTimers());
it("V1: no I/O before ENABLE or without a valid private run", async () => {
	const { io, watch } = fixture();
	expect(await watch.send("TICK")).toMatchObject({ code: "DISABLED" });
	for (const config of [
		null,
		{ ...expectedRun, private: false },
		{ ...expectedRun, approved: false },
	]) {
		const w = createPaperAbcWatch({ ...io, expectedRun: config });
		await w.send("ENABLE");
		await w.send("TICK");
	}
	expect(io.read).not.toHaveBeenCalled();
	expect(io.journal.load).not.toHaveBeenCalled();
	expect(io.journal.save).not.toHaveBeenCalled();
});
it("V2/V3: busy tick ignored, timeout aborts, late read cannot publish", async () => {
	vi.useFakeTimers();
	const { io, watch } = fixture();
	await watch.send("ENABLE");
	let finish!: (e: WatchEvidence) => void;
	io.read.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const pending = watch.send("TICK");
	expect(await watch.send("TICK")).toEqual({ code: "BUSY" });
	await vi.advanceTimersByTimeAsync(9999);
	expect(io.journal.save).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(await pending).toMatchObject({
		code: "UNAVAILABLE",
		effect: "INCIDENT_OPENED",
	});
	expect(io.read.mock.calls[0]?.[0].aborted).toBe(true);
	finish(sample(1));
	await vi.advanceTimersByTimeAsync(1);
	expect(io.journal.save).toHaveBeenCalledTimes(2);
	expect(watch.snapshot().code).toBe("UNAVAILABLE");
});
it("V2/V3: restart retains occurrence, no duplicate output on ENABLE, read rejection replaces cause", async () => {
	const { io, watch } = fixture();
	await watch.send("ENABLE");
	expect(await watch.send("TICK")).toMatchObject({
		code: "LATE",
		effect: "INCIDENT_OPENED",
	});
	const resumed = createPaperAbcWatch(io);
	expect(await resumed.send("ENABLE")).toMatchObject({
		code: "LATE",
		effect: "NONE",
	});
	expect(await resumed.send("TICK")).toMatchObject({
		sequence: 1,
		effect: "NONE",
	});
	io.read.mockRejectedValueOnce(Error("private error"));
	expect(await resumed.send("TICK")).toMatchObject({
		code: "UNAVAILABLE",
		effect: "REPLACED",
	});
});
it("V3: failed write never acknowledges delivery, stable until human reset", async () => {
	const { io, watch } = fixture();
	await watch.send("ENABLE");
	io.journal.save.mockImplementationOnce(() => {
		throw Error("disk");
	});
	expect(await watch.send("TICK")).toMatchObject({
		state: "failed",
		code: "WRITE_FAILED",
		effect: "NONE",
	});
	await watch.send("TICK");
	expect(io.read).toHaveBeenCalledOnce();
	expect(await watch.send("RESET")).toMatchObject({ state: "idle" });
	expect(io.read).toHaveBeenCalledOnce();
});
it("V3: durable stop cannot replay an alert, RESET never commands the engine", async () => {
	const { io, watch } = fixture();
	await watch.send("ENABLE");
	io.read.mockReturnValueOnce({
		...sampleObject(),
		control: { cursor: 0, stopped: true, state: "halted" },
	});
	expect(await watch.send("TICK")).toMatchObject({
		state: "halted",
		code: "STOPPED",
	});
	expect(await watch.send("TICK")).toMatchObject({ effect: "NONE" });
	const resumed = createPaperAbcWatch(io);
	expect(await resumed.send("ENABLE")).toMatchObject({
		state: "halted",
		effect: "NONE",
	});
	expect(await resumed.send("RESET")).toMatchObject({ state: "idle" });
	expect(io.read).toHaveBeenCalledOnce();
});
function sampleObject() {
	return sample() as Exclude<WatchEvidence, null | string>;
}
