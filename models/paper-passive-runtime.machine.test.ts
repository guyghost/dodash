import { expect, it } from "vitest";
import { createActor } from "xstate";
import { paperPassiveRuntimeMachine } from "./paper-passive-runtime.machine.js";

const actor = (q = 0) =>
	createActor(paperPassiveRuntimeMachine, {
		input: {
			session: "s",
			cycleId: "c",
			decisionId: "d",
			order: {
				clientOrderId: "o",
				productId: "XRP",
				side: q > 0 ? "SELL" : "BUY",
				quantity: 1,
				limitPrice: 100,
				decisionClose: 0,
				intervalMs: 300000,
				priorStop:
					q === 0
						? null
						: {
								side: q > 0 ? "LONG" : "SHORT",
								stopLossPrice: q > 0 ? 99 : 101,
							},
			},
			portfolio: { cash: 1000, averagePrice: q ? 100 : 0, positionQuantity: q },
			mark: 100,
			feeBps: 6,
			makerFeeBps: 1,
			slippageBps: 2,
			approved: true,
			canTrade: true,
			availableExposure: 100,
			pending: false,
			allowShort: true,
		},
	}).start();
const candle = {
	productId: "XRP",
	intervalMs: 300000,
	start: 0,
	open: 100,
	high: 102,
	low: 98,
	close: 101,
};
const observe = (observedAt: number, c = candle) => ({
	type: "CANDLE_OBSERVED" as const,
	observedAt,
	observation: { kind: "UNIQUE" as const, candle: c },
});
it("PR2 attend T+D, expire sans contact et ignore la relivraison", () => {
	const a = actor();
	a.send(observe(299999));
	expect(a.getSnapshot().value).toBe("pending");
	a.send(observe(300000, { ...candle, open: 101, low: 101 }));
	a.send(observe(300001));
	expect(a.getSnapshot().value).toBe("expired");
});
it.each([1, -1])("PR3 stop prioritaire %s", (q) => {
	const a = actor(q);
	a.send(observe(300001));
	expect(a.getSnapshot().value).toBe("cancelled");
});
it("PR3 annulation autorisée et révocation", () => {
	const a = actor();
	a.send({ type: "STOP_REQUESTED", canControl: false });
	expect(a.getSnapshot().value).toBe("pending");
	a.send({ type: "PERMISSION_REVOKED" });
	expect(a.getSnapshot().value).toBe("cancelled");
});
it("PR4 rapprochement obligatoire, échec stable", () => {
	const a = actor();
	a.send(observe(300000));
	a.send({ type: "RESTORED" });
	expect(a.getSnapshot().value).toBe("reconciling");
	a.send({ type: "RECONCILIATION_FAILED" });
	a.send({ type: "RESET" });
	expect(a.getSnapshot().value).toBe("failed");
	a.send({ type: "RECOVERY_CONFIRMED" });
	a.send({ type: "RESET" });
	expect(a.getSnapshot().value).toBe("reconciled");
});
