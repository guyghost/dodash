import { DatabaseSync } from "node:sqlite";
import {
	createPaperAbcExperiment,
	ABC_EXPERIMENT as grid,
} from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { experimentReplies } from "./fixture.js";
import { localExperimentEffects } from "./runtime.js";
import { ExperimentStorage } from "./storage.js";

function setup() {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const storage = new ExperimentStorage(db);
	const io = localExperimentEffects(
		storage,
		() => grid.startAt - 1,
		experimentReplies,
	);
	const actor = createPaperAbcExperiment(io);
	async function start() {
		await actor.send({ type: "PREPARE" });
		const result = await actor.send({ type: "SIMULATE" });
		io.now = () => grid.firstClose + 60000;
		return result;
	}
	return { io, storage, start, ...actor };
}
it("V2: lost init ack, early wake, source outage, one Tau batch and revised connector", async () => {
	const { io, send, start, storage } = setup();
	io.initialize = (clock) => {
		storage.initialize(clock);
		return "INIT_UNKNOWN";
	};
	expect((await start()).code).toBe("RECOVERED");
	io.now = () => grid.firstClose;
	io.responses = vi.fn(() => []);
	expect((await send({ type: "TICK" })).code).toBe("WAIT");
	expect(io.responses).not.toHaveBeenCalled();
	io.now = () => grid.firstClose + 60000;
	expect((await send({ type: "TICK" })).code).toBe("SOURCE_UNAVAILABLE");
	io.responses = experimentReplies;
	expect((await send({ type: "TICK" })).code).toBe("COMMIT_OK");
	io.now = () => grid.firstClose + 360000;
	io.responses = (cursor) => {
		const raw = experimentReplies(cursor);
		raw[2]![0]!.v = "800";
		return raw;
	};
	expect(await send({ type: "TICK" })).toMatchObject({
		code: "INVALID_GRID",
		cursor: 1,
	});
	expect(storage.read()).toMatchObject({
		control: { state: "halted", cursor: 1 },
	});
}, 30000);
it("V2: concurrent wake is busy; durable STOP cancels the in-flight stage", async () => {
	const { io, send, start, storage } = setup();
	await start();
	let started!: () => void;
	const applying = new Promise<void>((resolve) => {
		started = resolve;
	});
	io.stage = () =>
		new Promise(() => {
			started();
		});
	io.commit = vi.fn(io.commit);
	const running = send({ type: "TICK" });
	await applying;
	expect((await send({ type: "TICK" })).code).toBe("BUSY");
	await send({ type: "STOP" });
	expect((await running).state).toBe("halted");
	expect(io.commit).not.toHaveBeenCalled();
	expect(storage.read()).toMatchObject({
		control: { cursor: 0, stopped: true },
	});
});
it("V2: calculation timeout writes failed, never a partial result", async () => {
	vi.useFakeTimers();
	try {
		const { io, send, start, storage } = setup();
		await start();
		io.stage = () => new Promise(() => {});
		const tick = send({ type: "TICK" });
		await vi.advanceTimersByTimeAsync(30000);
		expect((await tick).code).toBe("TIMEOUT");
		expect(storage.read()).toMatchObject({
			control: { state: "failed", cursor: 0 },
		});
	} finally {
		vi.useRealTimers();
	}
});
it("V2: lag at recovery or after calculation halts without any decision", async () => {
	for (const late of [true, false]) {
		const { io, send, start, storage } = setup();
		await start();
		const lag = () => grid.firstClose + 900000;
		const stage = io.stage;
		if (late) io.now = lag;
		else
			io.stage = async (...args) => {
				const stages = await stage(...args);
				io.now = lag;
				return stages;
			};
		expect((await send({ type: "TICK" })).code).toBe("LAG_LIMIT");
		expect(storage.history(1)).toEqual({ cursor: 0, batches: [] });
	}
}, 30000);
it("V3: STOP aborts collection, ignores late data and vetoes a concurrent tick", async () => {
	const { io, start, send, storage } = setup();
	await start();
	let finish!: (value: readonly unknown[]) => void;
	const pending = new Promise<readonly unknown[]>((resolve) => {
		finish = resolve;
	});
	const aborted = vi.fn();
	io.responses = vi.fn((_cursor: number, signal: AbortSignal) => {
		signal.addEventListener("abort", aborted);
		return pending;
	});
	io.stage = vi.fn(io.stage);
	const waking = send({ type: "TICK" });
	expect((await send({ type: "TICK" })).code).toBe("BUSY");
	expect((await send({ type: "STOP" })).state).toBe("halted");
	expect(aborted).toHaveBeenCalledOnce();
	finish(experimentReplies(0));
	await waking;
	await new Promise((resolve) => setImmediate(resolve));
	expect(io.responses).toHaveBeenCalledOnce();
	expect(io.stage).not.toHaveBeenCalled();
	expect(storage.read()).toMatchObject({
		control: { cursor: 0, state: "halted" },
	});
});
it("V3: the collection deadline aborts even an uncooperative source with no automatic retry", async () => {
	vi.useFakeTimers();
	try {
		const { io, start, send, storage } = setup();
		await start();
		const aborted = vi.fn();
		io.responses = vi.fn((_cursor: number, signal: AbortSignal) => {
			signal.addEventListener("abort", aborted);
			return new Promise<readonly unknown[]>(() => {});
		});
		const waking = send({ type: "TICK" });
		await vi.advanceTimersByTimeAsync(30000);
		expect(await waking).toMatchObject({
			code: "SOURCE_UNAVAILABLE",
			state: "waiting",
			cursor: 0,
		});
		expect(aborted).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(60000);
		expect(io.responses).toHaveBeenCalledOnce();
		expect(storage.history(1)).toEqual({ cursor: 0, batches: [] });
	} finally {
		vi.useRealTimers();
	}
});
it("V3: asynchronous source failure then a delayed response rechecks lag without staging", async () => {
	const { io, start, send, storage } = setup();
	await start();
	io.stage = vi.fn(io.stage);
	io.responses = async () => {
		throw Error("transport");
	};
	expect((await send({ type: "TICK" })).code).toBe("SOURCE_UNAVAILABLE");
	io.responses = async (cursor) => {
		io.now = () => grid.firstClose + 900000;
		return experimentReplies(cursor);
	};
	expect((await send({ type: "TICK" })).code).toBe("LAG_LIMIT");
	expect(io.stage).not.toHaveBeenCalled();
	expect(storage.read()).toMatchObject({
		control: { cursor: 0, state: "halted" },
	});
});
it("V2: STOP before initialization survives human reset", async () => {
	const { send, storage } = setup();
	await send({ type: "STOP" });
	await send({ type: "RESET", humanReset: true, reconciled: true });
	await send({ type: "PREPARE" });
	expect((await send({ type: "SIMULATE" })).code).toBe("STOPPED");
	expect(storage.read()).toBe("STOPPED");
});
