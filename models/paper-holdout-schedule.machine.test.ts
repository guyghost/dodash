import { describe, expect, it, vi } from "vitest";
import type {
	PaperHoldoutScheduleEffects,
	PaperHoldoutScheduleInput,
} from "./paper-holdout-schedule.js";
import { runPaperHoldoutSchedule } from "./paper-holdout-schedule.machine.js";

const end = Date.UTC(2027, 0, 22);
const limit = Date.UTC(2027, 0, 22, 16);
const input: PaperHoldoutScheduleInput = {
	study: "ABC",
	event: "TICK",
	control: { state: "WAITING", sha256: null },
};
const sha256 = "a".repeat(64);
const valid = { type: "ARCHIVE_VALID", sha256 } as const;
const complete = { state: "COMPLETE", sha256 } as const;
const run = runPaperHoldoutSchedule;
function effects() {
	return {
		now: vi.fn(() => end),
		inspect: vi
			.fn<PaperHoldoutScheduleEffects["inspect"]>()
			.mockResolvedValue({ type: "ARCHIVE_ABSENT" }),
		capture: vi
			.fn<PaperHoldoutScheduleEffects["capture"]>()
			.mockResolvedValue("CAPTURE_WRITTEN"),
	};
}

describe("P1.6a — réveil sous verrou", () => {
	it("V1 : aucune inspection anticipée, horloge invalide bloquante", async () => {
		const io = effects();
		io.now.mockReturnValueOnce(end - 1).mockReturnValueOnce(NaN);
		expect((await run(input, io)).code).toBe("WAITING");
		expect((await run(input, io)).code).toBe("FAILED");
		expect(io.inspect).not.toHaveBeenCalled();
		expect(io.capture).not.toHaveBeenCalled();
	});
	it.each([
		[limit, "EXPIRED"],
		[end - 1, "WAITING"],
		[NaN, "FAILED"],
	] as const)("V1 : recontrôle après inspection (%s)", async (now, code) => {
		const io = effects();
		io.now.mockReturnValueOnce(end).mockReturnValue(now);
		expect((await run(input, io)).code).toBe(code);
		expect(io.capture).not.toHaveBeenCalled();
	});
	it("V1 : BREAKOUT expiré ne bloque pas ABC, preuve manuelle tardive acceptée", async () => {
		const io = effects();
		const first = { ...input, study: "BREAKOUT" as const };
		const { control } = await run(first, io);
		expect(control.state).toBe("EXPIRED");
		expect(io.capture).not.toHaveBeenCalled();
		io.inspect
			.mockResolvedValueOnce({ type: "ARCHIVE_ABSENT" })
			.mockResolvedValue(valid);
		expect((await run(input, io)).control).toEqual(complete);
		expect((await run({ ...first, control }, io)).control).toEqual(complete);
		expect(io.capture).toHaveBeenCalledTimes(1);
	});
	it.each(["CAPTURE_WRITTEN", "CAPTURE_CONFLICT"] as const)(
		"V2 : %s impose une relecture, sans recapture",
		async (outcome) => {
			const io = effects();
			io.capture.mockResolvedValue(outcome);
			io.inspect
				.mockResolvedValueOnce({ type: "ARCHIVE_ABSENT" })
				.mockResolvedValue(valid);
			const { control } = await run(input, io);
			expect(control).toEqual(complete);
			expect(io.inspect).toHaveBeenCalledTimes(2);
			expect((await run({ ...input, control }, io)).control).toEqual(complete);
			expect(io.inspect).toHaveBeenCalledTimes(3);
			expect(io.capture).toHaveBeenCalledTimes(1);
		},
	);
	it.each(["CAPTURE_WRITTEN", "CAPTURE_CONFLICT"] as const)(
		"V2 : absence après %s est fatale",
		async (outcome) => {
			const io = effects();
			io.capture.mockResolvedValue(outcome);
			expect((await run(input, io)).code).toBe("FAILED");
			expect(io.inspect).toHaveBeenCalledTimes(2);
			expect(io.capture).toHaveBeenCalledTimes(1);
		},
	);
	it("V2/V3 : reprise après écriture, altération, RESET puis disparition conservent le SHA", async () => {
		const io = effects();
		io.inspect
			.mockResolvedValueOnce(valid)
			.mockResolvedValueOnce({ ...valid, sha256: "b".repeat(64) });
		const initial = await run(input, io);
		expect(initial.control).toEqual(complete);
		const failed = await run({ ...input, control: initial.control }, io);
		expect(failed.control).toEqual({ state: "FAILED", sha256 });
		expect(await run({ ...input, control: failed.control }, io)).toEqual(
			failed,
		);
		const reset = await run(
			{ ...input, event: "RESET", control: failed.control },
			io,
		);
		expect(reset.control).toEqual({ state: "WAITING", sha256 });
		expect(await run({ ...input, control: reset.control }, io)).toEqual(failed);
		expect(io.capture).not.toHaveBeenCalled();
	});
	it("V2 : archive partielle, liée, contrôle invalide ou erreur de lecture bloquent la capture", async () => {
		const io = effects();
		io.inspect
			.mockResolvedValueOnce({ type: "ARCHIVE_INVALID" })
			.mockResolvedValueOnce({ type: "IO_FAILED" });
		expect((await run(input, io)).code).toBe("FAILED");
		expect((await run(input, io)).code).toBe("FAILED");
		expect(
			(
				await run(
					{ ...input, control: { state: "COMPLETE", sha256: null } },
					io,
				)
			).code,
		).toBe("FAILED");
		expect(io.inspect).toHaveBeenCalledTimes(2);
		expect(io.capture).not.toHaveBeenCalled();
	});
	it("V3 : panne de source, nouvel essai au réveil suivant seulement", async () => {
		const io = effects();
		io.capture.mockResolvedValueOnce("SOURCE_UNAVAILABLE");
		const retry = await run(input, io);
		expect(retry).toEqual({
			code: "SOURCE_UNAVAILABLE",
			control: input.control,
		});
		expect(io.capture).toHaveBeenCalledTimes(1);
		io.inspect
			.mockResolvedValueOnce({ type: "ARCHIVE_ABSENT" })
			.mockResolvedValue(valid);
		expect(
			(await run({ ...input, control: retry.control }, io)).control,
		).toEqual(complete);
		expect(io.capture).toHaveBeenCalledTimes(2);
	});
	it("V3 : source indisponible à la limite exclusive devient EXPIRED", async () => {
		const io = effects();
		io.capture.mockImplementation(async () => {
			io.now.mockReturnValue(limit);
			return "SOURCE_UNAVAILABLE";
		});
		expect((await run(input, io)).code).toBe("EXPIRED");
	});
	it("V3 : erreur disque et rejets même nommés SOURCE_UNAVAILABLE ne sont pas transitoires", async () => {
		const io = effects();
		io.capture
			.mockResolvedValueOnce("IO_FAILED")
			.mockRejectedValueOnce(Error("SOURCE_UNAVAILABLE"));
		expect((await run(input, io)).code).toBe("FAILED");
		expect((await run(input, io)).code).toBe("FAILED");
		io.inspect.mockRejectedValueOnce(Error("ARCHIVE_ABSENT"));
		expect((await run(input, io)).code).toBe("FAILED");
		expect(io.capture).toHaveBeenCalledTimes(2);
	});
	it("V3 : STOP stable, RESET sans effacer la preuve ni déclencher d'E/S", async () => {
		const io = effects();
		const stopped = await run(
			{ ...input, control: complete, event: "STOP" },
			io,
		);
		expect(stopped.control).toEqual({ state: "HALTED", sha256 });
		expect(await run({ ...input, control: stopped.control }, io)).toEqual(
			stopped,
		);
		expect(
			(await run({ ...input, control: stopped.control, event: "RESET" }, io))
				.control,
		).toEqual({ state: "WAITING", sha256 });
		expect(io.inspect).not.toHaveBeenCalled();
		expect(io.capture).not.toHaveBeenCalled();
	});
});
