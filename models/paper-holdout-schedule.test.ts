import { describe, expect, it } from "vitest";
import {
	isPaperHoldoutControl,
	type PaperHoldoutStudy,
	resolvePaperHoldoutSchedule,
} from "./paper-holdout-schedule.js";

const control = { state: "WAITING", sha256: null } as const;
const archive = { type: "ARCHIVE_ABSENT" } as const;
const sha256 = "a".repeat(64);

describe("P1.6a — résolution pure", () => {
	it.each([
		["BREAKOUT", 5],
		["ABC", 22],
	] as const)(
		"V1 %s : clôture UTC incluse, limite de 16 heures exclue",
		(study, day) => {
			const end = Date.UTC(2027, 0, day);
			const limit = Date.UTC(2027, 0, day, 16);
			const resolve = (now: number) =>
				resolvePaperHoldoutSchedule({ study, now, archive, control });
			expect(resolve(end - 1)).toBe("WAITING");
			expect(
				resolvePaperHoldoutSchedule({
					study,
					now: end,
					archive: null,
					control,
				}),
			).toBe("INSPECT");
			expect(resolve(end)).toBe("CAPTURE");
			expect(resolve(limit - 1)).toBe("CAPTURE");
			expect(resolve(limit)).toBe("EXPIRED");
			expect(resolve(limit + 1)).toBe("EXPIRED");
			expect(
				resolvePaperHoldoutSchedule({
					study,
					now: limit + 1,
					archive: null,
					control,
				}),
			).toBe("INSPECT");
		},
	);
	it("V1 : refuse étude ou horloge invalide", () => {
		for (const now of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER]) {
			expect(
				resolvePaperHoldoutSchedule({ study: "ABC", now, archive, control }),
			).toBe("FAILED");
		}
		expect(
			resolvePaperHoldoutSchedule({
				study: "other" as PaperHoldoutStudy,
				now: 0,
				archive,
				control,
			}),
		).toBe("FAILED");
	});
	it("V2 : refuse contrôle corrompu et empreinte non canonique", () => {
		for (const value of [
			null,
			undefined,
			[],
			{},
			{ state: "UNKNOWN", sha256 },
			{ ...control, extra: 0 },
			{ state: "COMPLETE", sha256: null },
			{ state: "EXPIRED", sha256 },
			{ ...control, sha256: "zz" },
			{ ...control, sha256: 123 },
		]) {
			expect(isPaperHoldoutControl(value)).toBe(false);
		}
		expect(
			resolvePaperHoldoutSchedule({
				study: "ABC",
				now: Date.UTC(2027, 0, 22),
				archive: { type: "ARCHIVE_VALID", sha256: "invalid" },
				control,
			}),
		).toBe("FAILED");
	});
});
