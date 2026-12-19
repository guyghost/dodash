import { expect, it } from "vitest";
import { resolvePaperShortEntry as decide } from "./paper-short-entry.js";

it.each(["OFF", "LONG_ONLY", "NO_SOLO_BREAKOUT_SHORT"] as const)(
	"V1 — %s preserves every reduction, buy and eligible contributor set",
	(mode) => {
		for (const strategyIds of [
			["ema-cross"],
			["breakout"],
			["breakout", "ema-cross"],
			["rsi-reversion"],
		]) {
			for (const quantity of [-1, 0, 1]) {
				expect(decide(mode, quantity, { side: "BUY", strategyIds })).toBe(
					"KEEP",
				);
				const veto =
					quantity === 0 &&
					(mode === "LONG_ONLY" ||
						(mode === "NO_SOLO_BREAKOUT_SHORT" &&
							strategyIds.join("+") === "breakout"));
				expect(decide(mode, quantity, { side: "SELL", strategyIds })).toBe(
					veto ? "OMIT_SHORT" : "KEEP",
				);
			}
		}
	},
);
