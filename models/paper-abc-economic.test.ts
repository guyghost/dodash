import { expect, it } from "vitest";
import { resolvePaperAbcEconomic as resolve } from "./paper-abc-economic.js";
import { ABC_PROTOCOL } from "./paper-abc-holdout.js";

it("V1 resolves only the three registered arm/hash pairs", () => {
	for (const [id, arm] of Object.entries(ABC_PROTOCOL.arms)) {
		expect(resolve(id, arm.configHash)).toEqual({
			shortEntry: id === "A" ? "OFF" : "NO_SOLO_BREAKOUT_SHORT",
			atrAdaptiveTrailing: id === "C",
		});
		for (const bad of [
			undefined,
			null,
			"__proto__",
			"D",
			{},
			...Object.keys(ABC_PROTOCOL.arms).filter((other) => other !== id),
		])
			expect(resolve(bad, arm.configHash)).toBe("INVALID");
		expect(resolve(id, undefined)).toBe("INVALID");
	}
});
