import { describe, expect, it } from "vitest";
import {
	initialPaperStopObserver,
	type PaperStopObserverEvent,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";
import { createPaperStopObserver } from "./paper-stop-observer.machine.js";

const productId = "SOL-USD";
const position = {
	productId,
	side: "LONG",
	stop: 100,
	quantity: 2,
	enteredAt: 0,
	publishedAt: 0,
} as const;
const start = { type: "START", start: 0, cadenceMs: 5000, position } as const;
const close = {
	type: "CLOSE",
	productId,
	closeAt: 300000,
	close: 98,
	baselineStop: true,
} as const;
const sample = (requestAt: number, price = 101) =>
	({
		type: "SAMPLE",
		productId,
		requestAt,
		bookAt: requestAt,
		receivedAt: requestAt + 50,
		book: {
			bids: [{ price, quantity: 3 }],
			asks: [{ price: price + 1, quantity: 4 }],
		},
	}) as const;
function run(...events: PaperStopObserverEvent[]) {
	const actor = createPaperStopObserver().start();
	let state = initialPaperStopObserver();
	try {
		for (const event of events) {
			state = resolvePaperStopObserver(state, event);
			actor.send(event);
			const snapshot = actor.getSnapshot();
			expect(snapshot.value).toBe(state.status);
			expect(snapshot.context.observation).toEqual(state);
		}
		return state;
	} finally {
		actor.stop();
	}
}
describe("V2 — passive stop observer", () => {
	it("does not read flat, never restarts ended without RESET", () => {
		const flat = { ...start, position: null };
		expect(run(flat, start)).toMatchObject({
			status: "ended",
			code: "FLAT",
			samples: 0,
		});
		expect(run(flat, { type: "RESET" }, start).status).toBe("watching");
	});
	it("aligns to publication and accounts for every eligible slot", () => {
		const late = {
			...start,
			cadenceMs: 15000,
			position: { ...position, publishedAt: 1 },
		};
		expect(run(late).nextAt).toBe(15000);
		expect(run(late, sample(0)).status).toBe("failed");
		expect(run(late, sample(15000), close)).toMatchObject({
			code: "INCOMPLETE",
			misses: 18,
		});
		expect(
			run({ ...late, position: { ...position, publishedAt: 299999 } }, close),
		).toMatchObject({ code: "INCOMPLETE", samples: 0 });
		expect(
			run(
				late,
				...Array.from({ length: 19 }, (_, i) => sample((i + 1) * 15000)),
				close,
			),
		).toMatchObject({ code: "NO_CONTACT", complete: true, misses: 0 });
	});
	it("counts jumps, explicit misses and late responses before the first contact", () => {
		const state = run(
			start,
			{ type: "MISS", productId, requestAt: 5000 },
			{ ...sample(10000, 99), receivedAt: 12001 },
			sample(15000, 100),
			sample(20000, 97),
			close,
		);
		expect(state).toMatchObject({
			status: "ended",
			code: "OBSERVED",
			complete: false,
			misses: 3,
			contact: { requestAt: 15000, vwap: 100, misses: 3 },
		});
	});
	it("accepts 2 seconds inclusive, independently rejects stale source time and slow requests", () => {
		expect(run(start, { ...sample(0, 100), receivedAt: 2000 }).status).toBe(
			"contact",
		);
		for (const event of [
			{ ...sample(5000, 99), bookAt: 3000 },
			{ ...sample(5000, 99), bookAt: 7000, receivedAt: 7001 },
		])
			expect(run(start, sample(0), event)).toMatchObject({
				status: "watching",
				misses: 1,
				contact: null,
			});
	});
	it("does not substitute a later book when the first one is too shallow", () => {
		const state = run(
			{ ...start, position: { ...position, quantity: 4 } },
			sample(0, 100),
			sample(5000, 99),
			close,
		);
		expect(state).toMatchObject({
			code: "INSUFFICIENT_DEPTH",
			netDelta: null,
			contact: { requestAt: 0, vwap: null },
		});
	});
	it("rejects duplicates, regressing time, wrong identity and off-grid events until RESET", () => {
		for (const event of [
			sample(0),
			sample(4999),
			sample(300000),
			{ ...sample(5000), bookAt: 0 },
			{ ...sample(5000), productId: "XRP-USD" },
			{ ...close, closeAt: 300001 },
			{ ...close, productId: "ETH-USD" },
			start,
		]) {
			expect(run(start, sample(0), event, start).status).toBe("failed");
			expect(run(start, sample(0), event, { type: "RESET" }).status).toBe(
				"idle",
			);
		}
	});
	it("holds HALT through subsequent samples and closure until explicit reset", () => {
		for (const price of [101, 99]) {
			const events = [
				start,
				sample(0, price),
				{ type: "HALT" },
				sample(5000),
				close,
			] as const;
			expect(run(...events).status).toBe("halted");
			expect(run(...events, { type: "RESET" })).toEqual(
				initialPaperStopObserver(),
			);
		}
	});
});
