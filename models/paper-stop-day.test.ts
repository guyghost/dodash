import { describe, expect, it } from "vitest";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { ABC_EXPERIMENT } from "./paper-abc-experiment.calendar.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import { STOP_CAMPAIGN } from "./paper-stop-campaign.js";
import {
	STOP_DAY as grid,
	initialPaperStopDay as init,
	preparePaperStopDay as prepare,
	resolvePaperStopDay as step,
} from "./paper-stop-day.js";

const start = Date.UTC(2027, 0, 31),
	end = Date.UTC(2027, 1, 1),
	d = 300000,
	due = start + d + 60000;
const runId = "LOCAL-STOP-C-20270131-v1";
const simulate = {
	type: "SIMULATE",
	runId,
	now: start - 1,
	revision: 0,
} as const;
const waiting = () => step(init(), simulate);
const tick = (revision = 1, now = due + (revision - 1) * d) => ({
	type: "TICK" as const,
	runId,
	now,
	revision,
});
const pending = () => step(waiting(), tick());
const commit = (revision = 1, reads = 0, shared = 0) => ({
	type: "COMMIT" as const,
	revision,
	closeAt: start + revision * d,
	publishedAt: start + revision * d + 60001,
	decisions: 4,
	reads,
	shared,
});

describe("P2.1e V1 — observation isolée de la journée C", () => {
	it("fige les paramètres C et réserve la première journée libre, échauffement et dernier réveil inclus", () => {
		expect(grid).toMatchObject({
			runId: "STOP-C-20270131-v1",
			localId: runId,
			mode: "PAPER_ONLY",
			transport: "SYNTHETIC_ONLY",
			arm: "C",
			strategy: ABC_CONTINUOUS.arms.C,
			broker: ABC_CONTINUOUS.broker,
			portfolioRisk: ABC_CONTINUOUS.portfolioRisk,
			initialUsdPerProduct: 10000,
			products: ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"],
			observers: { FAST_5: 5000, FAST_15: 15000 },
			startAt: start,
			endAt: end,
			firstClose: start + d,
			intervalMs: d,
			archiveStart: Date.UTC(2027, 0, 30, 7, 20),
			warmup: 200,
			count: 288,
			firstDueAt: due,
			lastDueAt: end + 60000,
			publicationDelayMs: 60001,
			lagLimitMs: d,
			maxFastPerBatch: 240,
			maxSlowPerBatch: 80,
		});
		for (const frozen of [grid, grid.products, grid.strategy, grid.observers])
			expect(Object.isFrozen(frozen)).toBe(true);
		for (const prior of [BREAKOUT_HOLDOUT, ABC_HOLDOUT, ABC_EXPERIMENT])
			expect(grid.archiveStart).toBeGreaterThanOrEqual(prior.endAt);
		for (const following of [ABC_CONTINUOUS, STOP_CAMPAIGN])
			expect(grid.lastDueAt).toBeLessThan(following.archiveStart);
		expect(grid.archiveStart - ABC_EXPERIMENT.endAt).toBe(26400000);
		expect(ABC_CONTINUOUS.archiveStart - grid.lastDueAt).toBe(26340000);
	});
	it("prépare un manifeste distinct, sans preuve ni autorisation, et chiffre les plafonds théoriques", () => {
		const report = prepare(start - 1);
		expect(report).toMatchObject({
			state: "blocked",
			code: "MISSING_EVIDENCE",
			runId: grid.runId,
			arm: "NOT_AUTHORIZED",
			missing: [
				"MANIFEST",
				"NUMERIC_PARITY",
				"WATCH",
				"STOP",
				"BUDGET",
				"APPROVAL",
			],
			volumes: {
				batches: 288,
				candlePosts: 1152,
				candleRows: 3100,
				decisions: 1152,
				l2Reads: 69120,
				slowSlots: 23040,
				totalPosts: 70272,
			},
		});
		expect(JSON.parse(report.candidate)).toEqual(grid);
		for (const state of [init(), waiting(), pending()])
			expect(step(state, { type: "ARM" })).toEqual({
				...state,
				code: "NOT_AUTHORIZED",
			});
		for (const now of [start, end, end + 1]) {
			expect(prepare(now).code).toBe("EXPIRED");
			expect(step(init(), { ...simulate, now }).code).toBe("EXPIRED");
		}
		for (const now of [NaN, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER]) {
			expect(prepare(now).code).toBe("INVALID_CONFIG");
			expect(step(init(), { ...simulate, now }).status).toBe("failed");
		}
	});
	it("parcourt les 288 échéances : quatre réservations, aucune lecture avant publication ni à partir de minuit", () => {
		let state = waiting();
		for (let r = 1; r <= 288; r++) {
			const event = tick(r);
			expect(state.dueAt).toBe(event.now);
			const early = step(state, tick(r, event.now - 1));
			expect(early.totals).toBe(state.totals);
			expect(early.status).toBe("waiting");
			const active = step(early, event);
			expect(active.status).toBe("pending");
			expect(active.totals.candlePosts).toBe(4 * r);
			expect(active.cursor).toBe(r - 1);
			if (r === 1)
				expect(step(active, commit(r, 1)).code).toBe("INVALID_BUDGET");
			if (r === 288) {
				expect(step(active, commit(r, 189, 60)).code).toBe("INVALID_BUDGET");
				expect(step(active, commit(r, 188, 61)).code).toBe("INVALID_BUDGET");
			}
			state = step(
				active,
				r === 1
					? commit()
					: r === 288
						? commit(r, 188, 60)
						: commit(r, 240, 80),
			);
			expect(state.cursor).toBe(r);
			expect(state.totals.candleRows).toBe(804 + (r - 1) * 8);
		}
		expect(state).toMatchObject({
			status: "ended",
			code: "ENDED",
			dueAt: null,
			cursor: 288,
			lastAt: end + 60001,
			totals: {
				decisions: 1152,
				candlePosts: 1152,
				candleRows: 3100,
				reads: 286 * 240 + 188,
				shared: 286 * 80 + 60,
			},
		});
		expect(step(state, tick(289))).toBe(state);
		expect(step(state, { type: "RESET" })).toBe(state);
	});
	it("rejette les compteurs impossibles par cadence, le dépassement et les totaux incohérents", () => {
		const reserved = step(step(pending(), commit()), tick(2));
		for (const [reads, shared] of [
			[-1, 0],
			[1, -1],
			[1, 2],
			[240, 79],
			[241, 80],
			[90, 81],
			[NaN, 0],
			[1.5, 0],
			[1, 0.5],
			[1, Infinity],
		] as const)
			expect(step(reserved, commit(2, reads, shared)).code).toBe(
				"INVALID_BUDGET",
			);
		for (const patch of [
			{ candlePosts: 4 },
			{ decisions: 5 },
			{ candleRows: 803 },
			{ reads: 1 },
			{ shared: 1 },
		])
			expect(
				step(
					{ ...reserved, totals: { ...reserved.totals, ...patch } },
					commit(2),
				).code,
			).toBe("INVALID_BUDGET");
	});
	it("arrête au retard d’un intervalle complet sans rembourser ni valider le lot", () => {
		expect(step(waiting(), tick(1, due + d))).toMatchObject({
			status: "halted",
			code: "LAG_LIMIT",
			totals: { candlePosts: 0 },
		});
		for (const publishedAt of [due, due + 2, due + d - 1])
			expect(step(pending(), { ...commit(), publishedAt }).code).toBe(
				"INVALID_TIME",
			);
		const late = step(waiting(), tick(1, due + d - 1));
		expect(late.status).toBe("pending");
		expect(step(late, { ...commit(), publishedAt: due + d })).toMatchObject({
			status: "halted",
			code: "LAG_LIMIT",
			cursor: 0,
			totals: { candlePosts: 4, candleRows: 0, decisions: 0 },
		});
	});
	it("refuse les erreurs d’identité, de séquence, d’heure, de clôture et de décisions", () => {
		for (const bad of [grid.runId, STOP_CAMPAIGN.localId, ""])
			expect(step(init(), { ...simulate, runId: bad }).code).toBe(
				"INVALID_IDENTITY",
			);
		expect(step(waiting(), commit()).code).toBe("INVALID_SEQUENCE");
		expect(step(waiting(), tick(2)).code).toBe("INVALID_REVISION");
		for (const event of [
			tick(),
			commit(2),
			{ ...commit(), publishedAt: due - 1 },
			{ ...commit(), closeAt: start },
			{ ...commit(), decisions: 3 },
			{ ...commit(), publishedAt: NaN },
		])
			expect(step(pending(), event).status).toBe("failed");
	});
	it.each([
		["STOP", "STOPPED"],
		["RATE_LIMIT", "RATE_LIMIT"],
		["RECOVER", "LOST"],
	] as const)(
		"maintient le veto %s en vol même à échéance dépassée",
		(type, code) => {
			const stopped = step(pending(), { ...tick(1, due + d), type });
			expect(stopped).toMatchObject({
				status: "halted",
				code,
				totals: { candlePosts: 4 },
			});
			expect(step(stopped, commit())).toBe(stopped);
			expect(step(stopped, { type: "ARM" })).toBe(stopped);
			const reset = step(stopped, { type: "RESET" });
			expect(reset.status).toBe("idle");
			expect(step(reset, { ...simulate, now: due + d }).code).toBe(
				"JOURNAL_USED",
			);
		},
	);
	it("reprend le préfixe confirmé sans réserver une deuxième fois", () => {
		const s = step(pending(), commit());
		const restored = step(s, { ...tick(2), type: "RECOVER" });
		expect(restored).toMatchObject({
			status: "waiting",
			cursor: 1,
			totals: { candlePosts: 4 },
		});
		expect(step(restored, tick(2)).totals.candlePosts).toBe(8);
		expect(step(waiting(), { ...tick(), type: "STOP" }).status).toBe("halted");
	});
});
