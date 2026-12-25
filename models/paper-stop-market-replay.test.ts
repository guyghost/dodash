import { describe, expect, it } from "vitest";
import {
	book,
	candle,
	closeAt,
	flat,
	grid,
	long,
	opening,
	parity,
	prefix,
	products,
	publication,
	slot,
	start,
} from "./paper-stop-market-replay.fixture.js";
import {
	marketReplayDue as due,
	initialStopMarketReplay as init,
	resolveStopMarketReplay as step,
} from "./paper-stop-market-replay.js";
import type { StopMarketReplayEvent as Event } from "./paper-stop-market-replay.types.js";

const id = products[0],
	openingState = step(init(), opening),
	computing = prefix.reduce(step, init()),
	observing = step(computing, publication);
const [reserve, response] = book(id),
	[request, received] = candle(id);
const end = { type: "OBSERVATION_ENDED", now: slot + 3000 } as const;
const verified = { ...parity, now: end.now + 1 };
function observe(
	p:
		| typeof long
		| {
				side: "LONG" | "SHORT";
				quantity: number;
				enteredAt: number;
				stop: number;
		  },
) {
	return step(computing, { ...publication, positions: { ...flat, [id]: p } });
}
describe("P2.1s V1 — admission et reprise locale", () => {
	it("isole les deux jours et la fenêtre 60..120 s, sans option réseau implicite", () => {
		expect(openingState).toMatchObject({
			status: "collecting",
			closeAt,
			startAt: start,
			public: false,
		});
		for (const day of [25, 26])
			for (const offset of [60_000, 120_000]) {
				const now = Date.UTC(2026, 11, day, 23, 55) + offset;
				expect(
					step(init(), { type: "START", now, public: true }),
				).toMatchObject({ status: "collecting", public: true, candles: 0 });
			}
		for (const now of [
			start - 1,
			start + 60_001,
			start - 86_400_000,
			start + 2 * 86_400_000,
			NaN,
			start + 0.1,
		])
			expect(step(init(), { ...opening, now })).toMatchObject({
				status: "failed",
				candles: 0,
			});
		expect(
			step(init(), { ...opening, public: false } as unknown as Event).status,
		).toBe("failed");
		expect(step(init(), request).status).toBe("failed");
	});
	it("refuse les doublons, les réponses étrangères et les lots incomplets", () => {
		const pending = step(openingState, request),
			done = step(pending, received);
		for (const bad of [
			step(openingState, received),
			step(openingState, grid),
			step(openingState, { ...request, productId: "DOGE-USD" }),
			step(pending, request),
			step(pending, { ...received, slotAt: start }),
			step(pending, { ...received, ok: false }),
			step(done, request),
			step(done, received),
			step(pending, grid),
			step(pending, { ...received, now: start - 1 }),
		])
			expect(bad.status).toBe("failed");
		expect(step(pending, { ...received, now: start + 30000 }).received).toEqual(
			[id],
		);
		expect(step(pending, { ...received, now: start + 30001 }).code).toBe(
			"EXPIRED",
		);
		const latest = start + 60000;
		const admitted = step(init(), { ...opening, now: latest });
		expect(step(admitted, { ...request, now: latest }).candles).toBe(1);
		expect(step(admitted, { ...request, now: latest + 1 }).code).toBe(
			"EXPIRED",
		);
	});
	it("borne la publication à 45 s et aligne son premier créneau après une seconde entière", () => {
		expect(observing.firstSlotAt).toBe(slot);
		expect(
			step(computing, { ...publication, now: publication.now + 1 }).firstSlotAt,
		).toBe(slot + 5000);
		expect(step(computing, { ...publication, now: start + 45000 }).status).toBe(
			"observing",
		);
		expect(step(computing, { ...publication, now: start + 45001 }).code).toBe(
			"EXPIRED",
		);
		expect(
			step(prefix.slice(0, -1).reduce(step, init()), {
				...grid,
				hash: "invalid",
			}).code,
		).toBe("INVALID_SOURCE");
		for (const patch of [
			{ hash: "" },
			{ traceHash: "f" },
			{ checkpointHash: "A".repeat(64) },
			{ positions: {} },
			{ positions: { ...flat, unknown: null } },
		])
			expect(step(computing, { ...publication, ...patch }).code).toBe(
				"INVALID_STEP",
			);
		for (const patch of [
			{ quantity: 0 },
			{ stop: NaN },
			{ enteredAt: closeAt + 2 },
			{ enteredAt: closeAt - 12 * 300000 },
		])
			expect(observe({ ...long, ...patch }).code).toBe("INVALID_STEP");
	});
	it("impose les quatre diagnostics, même à plat, sans prix ni lecture supplémentaire", () => {
		expect(step(observing, end).status).toBe("failed");
		let s = observing;
		const batch = products.map((productId) => book(productId));
		for (const [e] of batch) s = step(s, e);
		expect(step(s, end).status).toBe("failed");
		for (const [, e] of batch) s = step(s, e);
		expect(s).toMatchObject({ valid: 4, l2: 4, missed: 0, contacts: {} });
		expect(due(s, id, slot + 5000)).toBe(false);
		expect(step(s, response).status).toBe("failed");
		expect(step(step(s, end), verified)).toMatchObject({
			status: "ended",
			coverage: "COMPLETE",
		});
	});
	it("partage le diagnostic avec la protection et ne relit pas une position touchée même sans profondeur", () => {
		for (const [side, stop] of [
			["LONG", 100],
			["SHORT", 101],
		] as const)
			for (const size of ["1", "2"]) {
				const initial = observe({ ...long, side, stop });
				const s = book(id, slot, size).reduce(step, initial);
				expect(s.contacts[id]).toEqual({
					slotAt: slot,
					bookAt: slot + 1,
					receivedAt: slot + 30,
					vwap: size === "1" ? null : stop,
				});
				expect(s.positions[id]).toEqual(initial.positions[id]);
				expect(due(s, id, slot + 5000)).toBe(false);
				expect(due(s, products[1], slot)).toBe(true);
			}
	});
	it("refuse un saut ou un second départ et distingue réservation, envoi et réception", () => {
		const first = observe(long);
		expect(due(first, id, slot + 5000)).toBe(false);
		expect(step(first, { ...reserve, now: slot - 1 }).status).toBe("failed");
		const pending = step(first, { ...reserve, now: slot + 500 });
		expect(pending.l2).toBe(1);
		expect(due(pending, id, slot + 5000)).toBe(false);
		expect(step(pending, { ...reserve, now: slot + 500 }).status).toBe(
			"failed",
		);
		const late = {
			...response,
			now: slot + 2500,
			sentAt: slot + 500,
			receivedAt: slot + 2000,
		};
		expect(step(pending, late).valid).toBe(1);
		expect(step(pending, { ...late, receivedAt: slot + 2001 }).missed).toBe(1);
		expect(step(pending, { ...late, sentAt: slot + 501 }).missed).toBe(1);
		for (const patch of [
			{ sentAt: slot + 499 },
			{ receivedAt: slot + 2501 },
			{ receivedAt: slot + 499 },
			{ slotAt: slot + 5000 },
		])
			expect(step(pending, { ...late, ...patch }).status).toBe("failed");
	});
	it("compte trames périmées, étrangères, en erreur ou non envoyées sans rattrapage", () => {
		const pending = step(observing, reserve);
		for (const raw of [
			null,
			{ ...response.raw, time: publication.now - 1 },
			{ ...response.raw, coin: "ETH" },
			{ ...response.raw, levels: [] },
		])
			expect(step(pending, { ...response, raw })).toMatchObject({
				valid: 0,
				missed: 1,
			});
		expect(
			step(pending, { ...reserve, type: "RESULT", ok: false }),
		).toMatchObject({ missed: 1, inFlight: [] });
		const miss = {
			type: "MISS",
			productId: id,
			slotAt: slot,
			now: slot + 501,
		} as const;
		expect(step(observing, { ...miss, now: slot + 500 }).status).toBe("failed");
		expect(step(observing, { ...reserve, now: slot + 501 }).code).toBe(
			"EXPIRED",
		);
		let s = observing;
		for (const productId of products) s = step(s, { ...miss, productId });
		expect(step(s, miss).status).toBe("failed");
		expect(step(step(s, end), verified)).toMatchObject({
			code: "MATCH",
			coverage: "PARTIAL",
			missed: 4,
			l2: 0,
		});
	});
	it("exige les deux égalités de rejeu indépendamment de la couverture", () => {
		let s = observing;
		for (const productId of products)
			s = step(s, { type: "MISS", slotAt: slot, now: slot + 501, productId });
		expect(step(s, verified).status).toBe("failed");
		const replay = step(s, end);
		for (const patch of [{ resumedHash: grid.hash }, { fullHash: grid.hash }])
			expect(step(replay, { ...verified, ...patch })).toMatchObject({
				status: "failed",
				code: "MISMATCH",
				coverage: "PARTIAL",
			});
	});
	it("bloque définitivement 429, arrêt, session interrompue et échec local", () => {
		for (const s of [
			init(),
			openingState,
			step(openingState, request),
			computing,
			step(observing, reserve),
		]) {
			for (const type of ["RATE_LIMIT", "STOP", "RECOVER"] as const) {
				const halted = step(s, { type, now: slot });
				expect(halted.status).toBe("halted");
				expect(step(halted, opening)).toBe(halted);
				expect(step(halted, response)).toBe(halted);
			}
			const bad = step(s, { type: "FAIL", code: "INVALID_JOURNAL", now: slot });
			expect(bad.status).toBe("failed");
			expect(step(bad, opening)).toBe(bad);
		}
	});
});
