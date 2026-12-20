import { expect, it, vi } from "vitest";
import {
	ABC_EXPERIMENT as grid,
	ABC_EXPERIMENT_LOCAL_ID as local,
} from "./paper-abc-experiment.calendar.js";
import { experimentFreshness } from "./paper-abc-experiment.js";
import { createPaperAbcExperiment } from "./paper-abc-experiment.machine.js";
import type { ExperimentEffects } from "./paper-abc-experiment.types.js";

function setup() {
	const io: ExperimentEffects = {
		manifest: grid,
		now: () => grid.startAt - 1,
		localId: () => local,
		initialize: vi.fn(() => "INIT_OK" as const),
		read: () => "EMPTY",
		responses: () => [],
		stage: async () => {
			throw Error();
		},
		commit: vi.fn(() => "CONFLICT" as const),
		stop: vi.fn(),
	};
	const actor = createPaperAbcExperiment(io);
	return { ...actor, io };
}
it("V1: requires fresh test identity at both checks; ARM never starts a journal", async () => {
	const { send, io } = setup();
	io.localId = () => null;
	expect((await send({ type: "PREPARE" })).code).toBe("MISSING_EVIDENCE");
	io.localId = () => local;
	expect((await send({ type: "RECHECK" })).code).toBe("READY");
	expect((await send({ type: "ARM" })).code).toBe("NOT_AUTHORIZED");
	io.localId = () => grid.runId;
	expect((await send({ type: "SIMULATE" })).state).toBe("blocked");
	expect(io.initialize).not.toHaveBeenCalled();
});
it("V1: deadline is exclusive and manifest is read again before initialization", async () => {
	for (const code of ["EXPIRED", "INVALID_CONFIG"]) {
		const { send, io } = setup();
		await send({ type: "PREPARE" });
		if (code === "EXPIRED") io.now = () => grid.startAt;
		else io.manifest = { ...grid, count: 2017 };
		expect((await send({ type: "SIMULATE" })).code).toBe(code);
		expect(io.initialize).not.toHaveBeenCalled();
	}
});
it("V2: unknown init must resolve before another attempt; confirmed rollback needs a fresh prepare", async () => {
	const { send, io } = setup();
	io.initialize = vi.fn(() => "INIT_UNKNOWN" as const);
	io.read = () => "UNAVAILABLE";
	await send({ type: "PREPARE" });
	expect((await send({ type: "SIMULATE" })).code).toBe("STORAGE_UNAVAILABLE");
	await send({ type: "SIMULATE" });
	expect(io.initialize).toHaveBeenCalledTimes(1);
	io.read = () => "EMPTY";
	expect((await send({ type: "RECOVER" })).state).toBe("idle");
	expect((await send({ type: "SIMULATE" })).code).toBe("DISABLED");
});
it("V2: STOP write failure blocks RESET until persisted, reset requires both confirmations", async () => {
	const { send, io } = setup();
	io.stop = vi.fn().mockImplementationOnce(() => {
		throw Error();
	});
	expect((await send({ type: "STOP" })).code).toBe("STORAGE_UNAVAILABLE");
	const reset = { type: "RESET", humanReset: true, reconciled: true } as const;
	expect((await send(reset)).state).toBe("halted");
	expect(io.stop).toHaveBeenCalledTimes(2);
	expect((await send({ ...reset, humanReset: false })).state).toBe("halted");
	expect((await send({ ...reset, reconciled: false })).state).toBe("halted");
	expect((await send(reset)).state).toBe("idle");
});
it("V2: publication margin, lag and clock boundaries apply on the last close too", () => {
	for (const cursor of [0, 2015]) {
		const close = grid.firstClose + cursor * grid.intervalMs;
		expect(
			[59999, 60000, 899999, 900000].map((t) =>
				experimentFreshness(cursor, close + t),
			),
		).toEqual(["WAIT", "FETCH_DUE", "FETCH_DUE", "LAG_LIMIT"]);
	}
	for (const n of [NaN, Infinity, -1, 1.5, 2016])
		expect(experimentFreshness(n, grid.endAt)).toBe("INVALID_GRID");
	expect(experimentFreshness(1, grid.firstClose - 1)).toBe("INVALID_GRID");
});
