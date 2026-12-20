import { expect, it, vi } from "vitest";
import { rehearsalDossier } from "./paper-abc-activation.fixture.js";
import type {
	ActivationEffects,
	ActivationTick,
} from "./paper-abc-activation.js";
import { createPaperAbcActivation } from "./paper-abc-activation.machine.js";
import { ABC_REHEARSAL_ID } from "./paper-abc-activation.proofs.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";

const start = ABC_PILOT.startAt - 120000;
const arm = (key: string) => ({
	type: "ARM" as const,
	runId: ABC_REHEARSAL_ID,
	human: true,
	key,
});
const reset = { type: "RESET" as const, human: true, reconciled: true };
function fixture() {
	const io = {
		now: vi.fn(() => start),
		read: vi.fn(() => rehearsalDossier(start)),
		initialize: vi.fn<ActivationEffects["initialize"]>(() => "INIT_OK"),
		readControl: vi.fn<ActivationEffects["readControl"]>(() => "MATCH"),
		stop: vi.fn(),
		tick: vi.fn<ActivationEffects["tick"]>(async () => ({
			code: "COMMIT_OK",
			ended: false,
		})),
	};
	const { send, snapshot } = createPaperAbcActivation(io);
	async function prepare() {
		const s = await send({ type: "PREPARE" });
		expect(s.state).toBe("ready");
		return arm(s.seal!.key);
	}
	return { io, send, snapshot, prepare };
}
it("V1/V4: no tick before initialization, no real identity, unapproved command or duplicate ARM", async () => {
	const { io, send, prepare } = fixture();
	expect((await send(arm(""))).code).toBe("NOT_AUTHORIZED");
	const command = await prepare();
	for (const patch of [
		{ runId: ABC_PILOT.runId },
		{ key: "other" },
		{ human: false },
	])
		expect((await send({ ...command, ...patch })).code).toBe("NOT_AUTHORIZED");
	await send({ type: "TICK" });
	expect(io.tick).not.toHaveBeenCalled();
	expect(io.initialize).not.toHaveBeenCalled();
	expect((await send(command)).state).toBe("waiting");
	expect((await send(command)).code).toBe("NOT_AUTHORIZED");
	expect(io.initialize).toHaveBeenCalledOnce();
});
it("V1: proof replacement between PREPARE and ARM blocks until a newer dossier is rechecked", async () => {
	const { io, send, prepare } = fixture();
	const command = await prepare();
	io.now.mockReturnValue(start + 1);
	io.read.mockReturnValueOnce(rehearsalDossier(start + 1));
	expect((await send(command)).state).toBe("blocked");
	expect((await send({ type: "RECHECK" })).state).toBe("blocked");
	io.read.mockReturnValue(rehearsalDossier(start + 1));
	expect((await send({ type: "RECHECK" })).state).toBe("ready");
	expect((await send(command)).code).toBe("NOT_AUTHORIZED");
	expect(io.initialize).not.toHaveBeenCalled();
});
it("V1: failed proof read cannot clear the controller or consume a command", async () => {
	const { io, send } = fixture();
	io.read.mockImplementationOnce(() => {
		throw Error();
	});
	expect((await send({ type: "PREPARE" })).code).toBe("MISSING_EVIDENCE");
	expect(io.initialize).not.toHaveBeenCalled();
});
it.each([
	[ABC_PILOT.startAt, "EXPIRED"],
	[start - 1, "INVALID_CONFIG"],
	[NaN, "INVALID_CONFIG"],
] as const)("V2: closed clock boundary %s", async (now, code) => {
	const { io, send, prepare } = fixture();
	const command = await prepare();
	io.now.mockReturnValue(now);
	expect((await send(command)).code).toBe(code);
	expect(io.initialize).not.toHaveBeenCalled();
});
it.each([
	["MATCH", "waiting"],
	["CONFLICT", "halted"],
	["EMPTY", "blocked"],
	["STOPPED", "halted"],
] as const)(
	"V2: ambiguous init, read outage then %s without retrying init",
	async (result, state) => {
		const { io, send, prepare } = fixture();
		io.initialize.mockImplementation(() => {
			throw Error();
		});
		io.readControl
			.mockImplementationOnce(() => {
				throw Error();
			})
			.mockReturnValue(result);
		const command = await prepare();
		expect((await send(command)).state).toBe("recovering");
		await send({ type: "TICK" });
		expect(io.tick).not.toHaveBeenCalled();
		expect((await send({ type: "RECOVER" })).state).toBe(state);
		expect(io.initialize).toHaveBeenCalledOnce();
		expect(io.readControl).toHaveBeenCalledTimes(2);
	},
);
it("V2: failed STOP persistence locks out RESET until durable; RESET requires human reconciliation", async () => {
	const { io, send } = fixture();
	io.stop.mockImplementationOnce(() => {
		throw Error();
	});
	expect((await send({ type: "STOP" })).code).toBe("STORAGE_UNAVAILABLE");
	expect((await send(reset)).state).toBe("halted");
	expect((await send({ type: "STOP" })).code).toBe("STOPPED");
	expect((await send({ ...reset, human: false })).state).toBe("halted");
	expect((await send({ ...reset, reconciled: false })).state).toBe("halted");
	expect((await send(reset)).state).toBe("idle");
});
it("V3: overlapping tick is busy, STOP persists and late response cannot overwrite it", async () => {
	const { io, send, prepare, snapshot } = fixture();
	let finish!: (result: ActivationTick) => void;
	const pending = new Promise<ActivationTick>((resolve) => {
		finish = resolve;
	});
	io.tick.mockReturnValue(pending);
	await send(await prepare());
	const wake = send({ type: "TICK" });
	expect((await send({ type: "TICK" })).code).toBe("BUSY");
	await send({ type: "STOP" });
	finish({ code: "COMMIT_OK", ended: false });
	await wake;
	expect(io.stop).toHaveBeenCalledOnce();
	expect(io.tick).toHaveBeenCalledOnce();
	expect(snapshot().state).toBe("halted");
});
it("V3: last durable batch ends without liquidation, even on another tick or STOP", async () => {
	const { io, send, prepare } = fixture();
	io.tick.mockResolvedValue({ code: "COMMIT_OK", ended: true });
	await send(await prepare());
	for (const type of ["TICK", "TICK", "STOP", "PREPARE"] as const)
		expect((await send({ type })).state).toBe("ended");
	expect(io.stop).not.toHaveBeenCalled();
	expect(io.tick).toHaveBeenCalledOnce();
});
