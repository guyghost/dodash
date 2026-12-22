import { describe, expect, it } from "vitest";
import {
	type AutonomyAttempt as Attempt,
	autonomyDeadline,
	isAutonomyControlConsistent as coherent,
	type PaperStopAutonomyEvent as Event,
	initialPaperStopAutonomy as initial,
	isAutonomyAttempt,
	resolvePaperStopAutonomy as step,
} from "./paper-stop-autonomy.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const due = grid.firstDueAt,
	products = grid.products;
const start = { type: "SIMULATE", now: due - 1 } as const;
function candle(i = 0, revision = 1): Attempt {
	const slotAt = due + (revision - 1) * 300000;
	return {
		kind: "CANDLE",
		productId: products[i]!,
		slotAt,
		sendAt: slotAt + 30,
		revision,
		shared: false,
	};
}
function read(slotAt = due + 5000, delay = 5, i = 0): Attempt {
	const sendAt = slotAt + delay;
	return {
		kind: "L2",
		productId: products[i]!,
		slotAt,
		sendAt,
		shared: slotAt % 15000 === 0,
		revision: Math.floor((sendAt - grid.startAt - 60001) / 300000),
	};
}
const reserve = (index: number, now: number) => ({
	type: "RESERVE" as const,
	index,
	now,
});
const result = (
	index: number,
	now: number,
	outcome: "OK" | "UNAVAILABLE" = "OK",
) => ({ type: "RESULT" as const, index, now, outcome });
const running = (plan: readonly Attempt[]) => step(initial(), start, plan);
const pending = (a: Attempt) => step(running([a]), reserve(0, a.sendAt), [a]);
function settle(a: Attempt, now: number, outcome: "OK" | "UNAVAILABLE" = "OK") {
	return step(pending(a), result(0, now, outcome), [a]);
}

describe("P2.1g V1 — admission du transport simulé", () => {
	it("refuse l’armement et borne SIMULATE avant la première échéance", () => {
		const p = [candle()];
		const idle = initial();
		expect(step(idle, { type: "ARM", now: due - 1 }, p)).toEqual({
			...idle,
			code: "NOT_AUTHORIZED",
		});
		expect(running(p).status).toBe("running");
		for (const now of [due, due + 1, -1, NaN, due - 0.1])
			expect(step(idle, { ...start, now }, p).status).toBe("failed");
		expect(running([]).code).toBe("INVALID_PLAN");
	});
	it("lie grille, famille, produit, partage et révision au départ réel", () => {
		const edge = due + 300000;
		for (const valid of [
			read(edge, 0),
			read(edge, 1),
			read(edge, 500),
			candle(3, 288),
		])
			expect(isAutonomyAttempt(valid)).toBe(true);
		expect(read(edge, 0).revision).toBe(1);
		expect(read(edge, 1).revision).toBe(2);
		const a = read();
		for (const invalid of [
			null,
			{},
			read(grid.endAt),
			read(edge, 501),
			read(due, 0),
			read(edge + 1),
			{ ...a, shared: true },
			{ ...a, productId: "DOGE-USD" },
			{ ...a, revision: 2 },
			{ ...candle(), revision: 2 },
			{ ...candle(), shared: true },
			{ ...candle(), sendAt: due - 1 },
			{ ...a, price: 100 },
		])
			expect(isAutonomyAttempt(invalid)).toBe(false);
	});
	it("impose le prochain indice, l’heure exacte et une seule résolution par réservation", () => {
		const a = candle(),
			p = [a],
			s = running(p),
			now = a.sendAt;
		for (const e of [
			reserve(1, now),
			reserve(0, now + 1),
			reserve(0, now - 1),
			result(0, now),
			{ type: "RATE_LIMIT", index: 0, now },
			{ type: "FINISH", now },
		] as const)
			expect(step(s, e, p).status).toBe("failed");
		const active = pending(a);
		for (const e of [
			reserve(0, now),
			result(0, now - 1),
			{ type: "FINISH", now },
			{ ...result(0, now), outcome: "UNKNOWN" },
		] as Event[])
			expect(step(active, e, p).status).toBe("failed");
		const complete = step(active, result(0, now), p);
		expect(step(complete, result(0, now), p).status).toBe("failed");
		const ended = step(complete, { type: "FINISH", now }, p);
		expect(ended.status).toBe("ended");
		expect(step(ended, { type: "RESET", now }, p)).toBe(ended);
	});
	it("permet huit vols et des résultats désordonnés, jamais deux vols par famille et produit", () => {
		const at = due + 300000;
		const p = [
			...products.map((_, i) => candle(i, 2)),
			...products.map((_, i) => read(at, 30, i)),
			read(at + 5000),
		];
		let state = running(p);
		for (let i = 0; i < 8; i++)
			state = step(state, reserve(i, p[i]!.sendAt), p);
		expect(state).toMatchObject({
			status: "running",
			cursor: 8,
			totals: { candles: 4, reads: 4, shared: 4 },
			inFlight: [0, 1, 2, 3, 4, 5, 6, 7],
		});
		expect(step(state, reserve(8, p[8]!.sendAt), p)).toMatchObject({
			status: "failed",
			code: "COLLISION",
			cursor: 8,
		});
		for (let i = 7; i >= 0; i--) state = step(state, result(i, at + 40), p);
		expect(state.totals.ok).toBe(8);
		expect(step(state, reserve(8, p[8]!.sendAt), p).code).toBe("RESERVED");
	});
	it("borne les bougies au départ +30 s, une indisponibilité arrête sans remboursement", () => {
		const a = candle(),
			end = a.sendAt + 30000;
		expect(autonomyDeadline(a)).toBe(end);
		expect(settle(a, end).totals.ok).toBe(1);
		for (const s of [settle(a, end + 1), settle(a, a.sendAt, "UNAVAILABLE")])
			expect(s).toMatchObject({
				status: "halted",
				inFlight: [],
				totals: { candles: 1, ok: 0, missing: 1 },
			});
	});
	it("borne le L2 au créneau +2 s et à la publication suivante exclusive ; un manque reste facturé", () => {
		const a = read(due + 15000, 500),
			end = a.slotAt + 2000;
		expect(autonomyDeadline(a)).toBe(end);
		expect(settle(a, end).totals.ok).toBe(1);
		const edge = read(due + 300000, 0);
		expect(autonomyDeadline(edge)).toBe(edge.slotAt);
		expect(settle(edge, edge.slotAt).totals.ok).toBe(1);
		for (const s of [
			settle(a, end + 1),
			settle(a, a.sendAt, "UNAVAILABLE"),
			settle(edge, edge.sendAt + 1),
		])
			expect(s).toMatchObject({
				status: "running",
				totals: { reads: 1, shared: 1, ok: 0, missing: 1 },
			});
	});
	it("saute à +501 ms seulement le L2, sans tentative ni rattrapage", () => {
		const a = read();
		const skip = (now: number) => ({ type: "SKIP" as const, index: 0, now });
		for (const [item, now] of [
			[a, a.slotAt + 500],
			[candle(), due + 501],
		] as const)
			expect(step(running([item]), skip(now), [item]).status).toBe("failed");
		const state = step(running([a]), skip(a.slotAt + 501), [a]);
		expect(state).toMatchObject({
			cursor: 1,
			totals: { reads: 0, shared: 0, skipped: 1, missing: 0 },
			inFlight: [],
		});
		expect(step(state, reserve(0, a.slotAt + 502), [a]).status).toBe("failed");
	});
	it("borne la minute glissante à 48 départs, sans créditer les trames manquantes", () => {
		const first = due + 5000;
		const p = Array.from({ length: 12 }, (_, i) =>
			products.map((_, j) => read(first + 5000 * i, 100, j)),
		).flat();
		let s = running(p);
		for (const [i, a] of p.entries()) {
			s = step(s, reserve(i, a.sendAt), p);
			s = step(s, result(i, a.sendAt, "UNAVAILABLE"), p);
		}
		expect(s.totals).toMatchObject({ reads: 48, shared: 16, missing: 48 });
		expect(s.recent.reads).toHaveLength(48);
		for (const delay of [99, 100]) {
			const last = read(first + 60000, delay);
			const next = step(s, reserve(48, last.sendAt), [...p, last]);
			if (delay === 99)
				expect(next).toMatchObject({
					status: "halted",
					code: "BUDGET",
					cursor: 48,
					totals: { reads: 48 },
				});
			else {
				expect(next.code).toBe("RESERVED");
				expect(next.recent.reads).toHaveLength(45);
			}
		}
	});
	it("distingue reprise propre, STOP, perte et 429 avec les autres vols visibles", () => {
		const p = [candle(), candle(1)],
			now = p[0]!.sendAt;
		const clean = step(running(p), { type: "RECOVER", now }, p);
		expect(clean.status).toBe("running");
		const active = step(step(clean, reserve(0, now), p), reserve(1, now), p);
		for (const [event, code] of [
			[{ type: "STOP", now }, "STOPPED"],
			[{ type: "RECOVER", now }, "LOST"],
			[{ type: "RATE_LIMIT", index: 1, now }, "RATE_LIMIT"],
		] as const) {
			const veto = step(active, event, p),
				limited = code === "RATE_LIMIT";
			expect(veto).toMatchObject({
				status: "halted",
				code,
				inFlight: limited ? [0] : [0, 1],
				totals: { candles: 2, missing: Number(limited) },
			});
			expect(step(veto, result(0, now), p)).toBe(veto);
			expect(step(veto, reserve(0, now), p)).toBe(veto);
			const reset = step(veto, { type: "RESET", now }, p);
			expect(step(reset, { type: "SIMULATE", now }, p).code).toBe(
				"JOURNAL_USED",
			);
		}
	});
	it("refuse les incohérences de progression et de compteurs", () => {
		const a = candle();
		const s = pending(a);
		const p = [a];
		expect(coherent(s, p)).toBe(true);
		for (const bad of [
			{ ...s, cursor: 0 },
			{ ...s, inFlight: [1] },
			{ ...s, inFlight: [0, 0] },
			{ ...s, lastAt: a.sendAt - 1 },
			{ ...s, totals: { ...s.totals, ok: 1 } },
			{ ...s, recent: { ...s.recent, candles: [a.sendAt + 1] } },
		]) {
			expect(coherent(bad, p)).toBe(false);
			expect(step(bad, result(0, a.sendAt), p).status).toBe("failed");
		}
	});
});
