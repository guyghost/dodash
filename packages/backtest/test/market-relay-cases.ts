import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	type StopMarketRelayEvent as Event,
	initialStopMarketRelay,
	marketRelayPublication,
	resolveStopMarketRelay,
	type StopMarketRelayStep,
} from "@dodash/models";
import { describe, expect, it } from "vitest";
import {
	abcConfig,
	stepMarketRelayAbcBook as guarded,
	type PaperAbcBook,
	stepPaperAbcBook,
} from "../scripts/abc-book.js";
import { marketRelayFill } from "../src/depth-settlement.js";
import { prepareMarketRelaySales } from "../src/replay.js";
import { callPocket } from "./depth-replay-cases.js";

const fixture = new URL(
	"../../../apps/agent/scripts/paper-stop-market-relay-fixture.mjs",
	import.meta.url,
);
const sol = "SOL-USD";
type Source = Extract<Event, { type: "START" }>;

async function run(start: Source, name: string) {
	const {
		relayConnector,
		relayQuote,
		relayDigest: hash,
		T,
	} = await import(fixture.href);
	let state = initialStopMarketRelay();
	const events: Event[] = [];
	function add(event: Event) {
		state = resolveStopMarketRelay(state, event);
		if (state.status === "failed" || state.status === "halted")
			throw Error(`${event.type}:${state.code}`);
		events.push(event);
	}
	add(start);
	function observe(until: number) {
		while (state.nextAt !== null && state.nextAt < until) {
			const slotAt: number = state.nextAt,
				position = state.observer!.position!;
			const key = {
				slotAt,
				productId: position.productId,
				enteredAt: position.enteredAt,
				generation: state.generation,
				parentHash: state.hash,
				revision: state.revision,
			};
			add({ type: "RESERVE", now: slotAt, ...key });
			const quote = {
				type: "BOOK" as const,
				now: slotAt + 50,
				...key,
				sentAt: slotAt + 5,
				receivedAt: slotAt + 50,
				raw: relayQuote(name, slotAt, position),
			};
			const fill = marketRelayFill(state, quote);
			if (fill)
				expect(
					marketRelayFill(state, {
						...quote,
						generation: quote.generation + 1,
					}),
				).toBeNull();
			add({ ...quote, fill });
		}
	}
	async function begin() {
		const previous = state.book as PaperAbcBook;
		const now = previous.closeAt + 360000;
		observe(now);
		const pairs = relayConnector(name, state.revision + 1);
		add({ type: "BEGIN", now, connectorHash: hash(pairs) });
		const closedBatch: Record<string, Candle[]> = {},
			indicators: Record<string, IndicatorSnapshot[]> = {};
		for (const [i, id] of ABC_PROTOCOL.products.entries()) {
			const b = pairs[i][1];
			const bar = {
				start: b.t,
				open: +b.o,
				high: +b.h,
				low: +b.l,
				close: +b.c,
				volume: +b.v,
			};
			const result = await computeIndicators(
				[...previous.candles[id]!.slice(1), bar],
				abcConfig.indicators,
			);
			if (!result.ok) throw Error("INDICATORS");
			indicators[id] = [result.value];
			closedBatch[id] = [bar];
		}
		return {
			input: { arm: "C" as const, previous, closedBatch, indicators },
			proof: { events: [...events] },
			state,
		};
	}
	async function publishOrdinary() {
		const { input, proof } = await begin();
		expect(await guarded(input, proof)).toBe("INVALID");
		const result = await stepPaperAbcBook(input);
		if (result === "INVALID") throw Error("NATIVE");
		const { next, decisions, operations, omitted } = result;
		const step = {
			book: next,
			decisions,
			operations,
			omissions: omitted,
		} as StopMarketRelayStep;
		const token = state.token!;
		observe(T + 363000);
		add({ type: "RESULT", now: T + 363000, token, step, hash: hash(step) });
		observe(T + 369264);
		const book = marketRelayPublication(state)!;
		add({ type: "PUBLISH", now: T + 369264, token, book, hash: hash(book) });
		return step;
	}
	return { begin, publishOrdinary, hash, T };
}

export function marketRelayCases(source: () => Source) {
	describe("P2.1v — V2 guarded market relay", () => {
		it("prices the complete first contact, admits one corrected 13, binds both bars and the entire journal", async () => {
			const { begin, T } = await run(source(), "before");
			const { input, proof, state } = await begin();
			const fill = state.fill!;
			expect(fill.lastTradeAt).toBe(T + 295050);
			expect(fill.price).toBeCloseTo(164 + 1 / fill.quantity, 10);
			expect(fill.fee).toBeCloseTo(fill.quantity * fill.price * 0.0006, 10);
			const next = await guarded(input, proof);
			expect(next).toMatchObject({
				next: {
					revision: 13,
					pockets: {
						[sol]: {
							fees: fill.fees,
							lastTradeAt: fill.lastTradeAt,
							portfolio: { cash: fill.cash, positionQuantity: 0 },
						},
					},
				},
			});
			expect(
				await guarded(
					{ ...input, previous: state.settledBook as PaperAbcBook },
					proof,
				),
			).toBe("INVALID");
			const prepared = await prepareMarketRelaySales(input, proof);
			if (!prepared) throw Error("GUARD");
			const book = prepared.input.previous;
			const call = callPocket(
				prepared.steps.get(sol)!,
				book,
				input.indicators[sol]![0]!,
				sol,
			);
			const history = [
				...book.candles[sol]!.slice(1),
				...input.closedBatch[sol]!,
			];
			expect((await call(history)).ok).toBe(true);
			expect((await call(history)).ok).toBe(false);
			for (const key of ["raw", "fill", "time", "source", "connector", "gap"]) {
				const events = structuredClone(proof.events);
				const sale = events.find(
					(e): e is Extract<Event, { type: "BOOK" }> =>
						e.type === "BOOK" && !!e.fill,
				)!;
				if (key === "raw")
					(sale.raw as { levels: { sz: string }[][] }).levels[0]![0]!.sz = "2";
				if (key === "time")
					Object.assign(sale, { receivedAt: sale.receivedAt - 1 });
				if (key === "fill")
					Object.assign(sale.fill!, { fee: fill.fee + 1e-12 });
				if (key === "source")
					Object.assign(events[0]!, { hash: "0".repeat(64) });
				if (key === "connector")
					Object.assign(events.at(-1)!, { connectorHash: "0".repeat(64) });
				if (key === "gap") events.splice(1, 2);
				expect(await guarded(input, { events }), key).toBe("INVALID");
			}
		}, 60000);

		it("refuses partial depth and never backdates a receipt exactly at D", async () => {
			const { begin, T } = await run(source(), "waiting");
			const {
				input,
				proof: { events },
			} = await begin();
			const close = T + 300000;
			const index = events.findIndex(
				(e) => e.type === "BOOK" && e.slotAt === close,
			);
			const prefix = events.slice(0, index);
			const state = prefix.reduce(
				resolveStopMarketRelay,
				initialStopMarketRelay(),
			);
			const { relayQuote } = await import(fixture.href);
			const { reservedAt: now, ...slot } = state.inFlight!;
			const quote = {
				type: "BOOK" as const,
				now,
				...slot,
				receivedAt: close,
				sentAt: close,
				raw: {
					...relayQuote("thin", T + 365000, state.observer!.position),
					time: close,
				},
			};
			expect(marketRelayFill(state, quote)).toBeNull();
			expect(resolveStopMarketRelay(state, { ...quote, fill: null }).code).toBe(
				"INSUFFICIENT_DEPTH",
			);
			quote.raw.levels[0][1].sz = "20";
			const fill = marketRelayFill(state, quote);
			expect(fill?.lastTradeAt).toBe(close);
			const throughBegin = [...prefix, { ...quote, fill }, events.at(-1)!];
			expect(
				throughBegin.reduce(resolveStopMarketRelay, initialStopMarketRelay())
					.status,
			).toBe("computing");
			expect(await guarded(input, { events: throughBegin })).toBe("INVALID");
		}, 30000);

		it.each(["waiting", "maintain", "reversal", "renewed"])(
			"admits only 14 after %s, never the outdated sale or competing native closure",
			async (name) => {
				const { begin, publishOrdinary, hash, T } = await run(source(), name);
				const candidate = await publishOrdinary();
				const { input, proof, state } = await begin();
				const fill = state.fill!;
				expect(fill.lastTradeAt).toBe(
					T +
						(name === "waiting"
							? 330050
							: name === "renewed"
								? 370050
								: 365050),
				);
				if (name === "reversal")
					expect(candidate.book.pockets[sol]!.lastTradeAt).toBe(T + 300001);
				if (name === "renewed")
					expect(
						input.previous.pockets[sol]!.portfolio.positionQuantity,
					).toBeGreaterThan(0);
				else expect(await stepPaperAbcBook(input)).toBe("INVALID");
				const result = await guarded(input, proof);
				if (result === "INVALID") throw Error("GUARD");
				expect(result.next.revision).toBe(14);
				expect(result.next.pockets[sol]!.fees).toBe(fill.fees);
				expect(result.next.pockets[sol]!.lastTradeAt).toBe(fill.lastTradeAt);
				expect(
					result.operations.some(
						(o) => o.product === sol && o.kind === "SETTLEMENT",
					),
				).toBe(false);
				expect(await guarded({ ...input, previous: result.next }, proof)).toBe(
					"INVALID",
				);
				const fake = structuredClone(proof.events);
				const published = fake.find((e) => e.type === "PUBLISH")!;
				Object.assign(published.book.pockets[sol]!, { fees: 0 });
				Object.assign(published, { hash: hash(published.book) });
				expect(await guarded(input, { events: fake })).toBe("INVALID");
				const altered = structuredClone(proof.events);
				const prior = altered.find((e) => e.type === "RESULT")!;
				Object.assign(prior, { hash: hash(prior.step.book) });
				expect(await guarded(input, { events: altered })).toBe("INVALID");
				if (name === "reversal") {
					// The model can check the settlement but not regenerate a strategy row.
					// Even a self-consistent rehash must fail the native C13 proof check.
					Object.assign(prior.step.decisions[0]!, { grossExposure: 9999 });
					Object.assign(prior, { hash: hash(prior.step) });
					expect(
						altered.reduce(resolveStopMarketRelay, initialStopMarketRelay())
							.status,
					).toBe("computing");
					expect(await guarded(input, { events: altered })).toBe("INVALID");
				}
			},
			60000,
		);
	});
}
