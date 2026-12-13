import { describe, expect, it } from "vitest";
import { createActor } from "xstate";
import { paperPassiveOrderMachine } from "./paper-passive-order.machine.js";
import type { PassiveOrder } from "./paper-passive-order.js";

const order: PassiveOrder = {
	clientOrderId: "paper-1",
	productId: "BTC-USD",
	side: "BUY",
	quantity: 2,
	limitPrice: 99,
	decisionClose: 300_000,
	intervalMs: 300_000,
	priorStop: null,
};
const observe = {
	type: "CANDLE_OBSERVED",
	observedAt: 600_000,
	observation: {
		kind: "UNIQUE",
		candle: {
			productId: order.productId,
			intervalMs: order.intervalMs,
			start: order.decisionClose,
			open: 100,
			high: 101,
			low: 99,
			close: 100,
		},
	},
} as const;
const fill = {
	clientOrderId: "paper-1",
	price: 99,
	quantity: 2,
	executedAt: 600_000,
};
const confirm = { type: "FILL_CONFIRMED", fill } as const;
const start = (overrides: Partial<PassiveOrder> = {}) =>
	createActor(paperPassiveOrderMachine, {
		input: { ...order, ...overrides },
	}).start();

describe("paperPassiveOrderMachine", () => {
	it("refuses an unsafe expiry before any observation", () => {
		const actor = start({ decisionClose: Number.MAX_SAFE_INTEGER });
		expect(actor.getSnapshot()).toMatchObject({
			value: "failed",
			context: { resolution: { kind: "FAIL", reason: "INVALID_TIME" } },
		});
	});

	it("waits for the close, accepts one matching confirmation and ignores redelivery", () => {
		const actor = start();
		actor.send(confirm);
		actor.send({ ...observe, observedAt: fill.executedAt - 1 });
		expect(actor.getSnapshot()).toMatchObject({
			value: "pending",
			context: { resolution: { kind: "WAIT" } },
		});
		actor.send({ ...observe, observedAt: fill.executedAt + 2_000 });
		const pendingConfirmation = actor.getSnapshot();
		expect(pendingConfirmation).toMatchObject({
			value: "settling",
			context: {
				resolution: {
					kind: "FILL",
					price: fill.price,
					effectiveAt: fill.executedAt,
				},
			},
		});
		actor.send({ ...observe, observation: { kind: "MISSING" } });
		expect(actor.getSnapshot()).toBe(pendingConfirmation);
		actor.send(confirm);
		const settled = actor.getSnapshot();
		expect(settled.matches("filled")).toBe(true);
		actor.send(observe);
		actor.send(confirm);
		actor.send({ type: "FILL_REJECTED" });
		expect(actor.getSnapshot()).toBe(settled);
	});

	it.each([
		{ clientOrderId: "paper-2" },
		{ price: 98 },
		{ quantity: 1 },
		{ executedAt: fill.executedAt + 1 },
	])("rejects a conflicting proof %j", (change) => {
		const actor = start();
		actor.send(observe);
		actor.send({ ...confirm, fill: { ...fill, ...change } });
		actor.send(confirm);
		expect(actor.getSnapshot()).toMatchObject({
			value: "failed",
			context: { resolution: { kind: "FAIL", reason: "INVALID_FILL_PROOF" } },
		});
	});

	it("distinguishes rejection from conflicting proof", () => {
		const actor = start();
		actor.send(observe);
		actor.send({ type: "FILL_REJECTED" });
		expect(actor.getSnapshot()).toMatchObject({
			value: "failed",
			context: { resolution: { kind: "FAIL", reason: "BROKER_REJECTED" } },
		});
	});

	it.each([
		{ side: "LONG", stopLossPrice: 99, exit: "SELL", limitPrice: 101 },
		{ side: "SHORT", stopLossPrice: 101, exit: "BUY", limitPrice: 99 },
	] as const)(
		"cancels the $side exit when both the prior stop and limit are touched",
		({ side, stopLossPrice, exit, limitPrice }) => {
			const priorStop: { side: typeof side; stopLossPrice: number } = {
				side,
				stopLossPrice,
			};
			const actor = start({ side: exit, limitPrice, priorStop });
			priorStop.stopLossPrice = side === "LONG" ? 98 : 102;
			actor.send(observe);
			actor.send(confirm);
			expect(actor.getSnapshot()).toMatchObject({
				value: "cancelled",
				context: { resolution: { kind: "CANCEL", reason: "PRIOR_STOP" } },
			});
		},
	);

	it("checks the candle before resolving the prior stop", () => {
		const actor = start({ priorStop: { side: "SHORT", stopLossPrice: 101 } });
		actor.send({ ...observe, observation: { kind: "AMBIGUOUS" } });
		expect(actor.getSnapshot()).toMatchObject({
			value: "failed",
			context: {
				resolution: { kind: "FAIL", reason: "INVALID_EXECUTION_CANDLE" },
			},
		});
	});

	it("never reopens an expired order on a later observation", () => {
		const actor = start({ limitPrice: 98 });
		actor.send(observe);
		actor.send({
			...observe,
			observation: {
				kind: "UNIQUE",
				candle: { ...observe.observation.candle, low: 97 },
			},
		});
		expect(actor.getSnapshot()).toMatchObject({
			value: "expired",
			context: { resolution: { kind: "EXPIRE", reason: "LIMIT_NOT_CROSSED" } },
		});
	});
});
