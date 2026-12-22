import { describe, expect, it } from "vitest";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { ABC_EXPERIMENT } from "./paper-abc-experiment.calendar.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";
import {
	type PaperStopCampaignCoverage as Coverage,
	STOP_CAMPAIGN as grid,
	initialPaperStopCampaign as idle,
	preparePaperStopCampaign as prepare,
	resolvePaperStopCampaign as step,
} from "./paper-stop-campaign.js";

const runId = "LOCAL-STOP-C-20270303-v1",
	start = Date.UTC(2027, 2, 3),
	end = Date.UTC(2027, 2, 10),
	due = start + 360_000;
const simulate = {
	type: "SIMULATE",
	runId,
	now: start - 1,
	revision: 0,
} as const;
const waiting = () => step(idle(), simulate);
const tick = (now = due, revision = 1) =>
	({ type: "TICK", runId, now, revision }) as const;
const pending = () => step(waiting(), tick());
const counts = (eligible: number, attempts = eligible, valid = attempts) => ({
	eligible,
	attempts,
	valid,
});
const flat = { fast: counts(0), slow: counts(0) };
const full = { fast: counts(240), slow: counts(80) };
const commit = (now = due, revision = 1, coverage: Coverage = flat) =>
	({ type: "COMMIT", runId, now, revision, coverage }) as const;

describe("V1 — campagne locale C, FAST_5 et FAST_15", () => {
	it("fige C seul et les deux observations après les quatre réservations, échauffements inclus", () => {
		expect(grid).toMatchObject({
			runId: "STOP-C-20270303-v1",
			localId: runId,
			mode: "PAPER_ONLY",
			arm: "C",
			strategy: ABC_CONTINUOUS.arms.C,
			broker: ABC_CONTINUOUS.broker,
			portfolioRisk: ABC_CONTINUOUS.portfolioRisk,
			initialUsdPerProduct: 10000,
			products: ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"],
			observers: { FAST_5: 5000, FAST_15: 15000 },
			warmup: 200,
			intervalMs: 300000,
			count: 2016,
			startAt: start,
			endAt: end,
			archiveStart: Date.UTC(2027, 2, 2, 7, 20),
			firstClose: start + 300000,
			firstDueAt: due,
			lastDueAt: end + 60000,
			maxL2PerMinute: 48,
		});
		expect(Object.isFrozen(grid)).toBe(true);
		expect(Object.isFrozen(grid.strategy)).toBe(true);
		for (const other of [
			BREAKOUT_HOLDOUT,
			ABC_HOLDOUT,
			ABC_EXPERIMENT,
			ABC_CONTINUOUS,
		])
			expect(grid.archiveStart).toBeGreaterThanOrEqual(other.endAt);
		expect(grid.archiveStart - ABC_CONTINUOUS.endAt).toBe(26_400_000);
	});
	it("prépare le candidat sans preuve transférée ni autorisation et ne reporte pas une campagne expirée", () => {
		const report = prepare(start - 1);
		expect(report).toMatchObject({
			state: "blocked",
			code: "MISSING_EVIDENCE",
			arm: "NOT_AUTHORIZED",
			runId: grid.runId,
			missing: [
				"MANIFEST",
				"NUMERIC_PARITY",
				"WATCH",
				"STOP",
				"BUDGET",
				"APPROVAL",
			],
			volumes: {
				batches: 2016,
				candlePosts: 8064,
				candleRows: 16924,
				decisions: 8064,
				l2Reads: 483840,
				slowSlots: 161280,
				totalPosts: 491904,
			},
		});
		expect(JSON.parse(report.candidate)).toEqual(grid);
		for (const now of [start, end, end + 1]) {
			expect(prepare(now).code).toBe("EXPIRED");
			expect(step(idle(), { ...simulate, now }).code).toBe("EXPIRED");
		}
		for (const now of [NaN, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER]) {
			expect(prepare(now).code).toBe("INVALID_CONFIG");
			expect(step(idle(), { ...simulate, now }).status).toBe("failed");
		}
		for (const state of [idle(), waiting(), pending()])
			expect(step(state, { type: "ARM" })).toEqual({
				...state,
				code: "NOT_AUTHORIZED",
			});
	});
	it("parcourt les 2 016 réveils sans saut, sans compter deux fois les lectures communes ni prolonger le L2", () => {
		let state = waiting();
		for (let revision = 1; revision <= 2016; revision++) {
			const now = start + revision * 300000 + 60000;
			expect(state.dueAt).toBe(now);
			const early = step(state, tick(now - 1, revision));
			expect(early.status).toBe("waiting");
			expect(early.totals).toBe(state.totals);
			const reserved = step(early, tick(now, revision));
			expect(reserved.status).toBe("pending");
			expect(reserved.cursor).toBe(revision - 1);
			expect(reserved.totals.candlePosts).toBe(revision * 4);
			expect(reserved.totals.decisions).toBe((revision - 1) * 4);
			state = step(reserved, commit(now + 1, revision, full));
			expect(state.cursor).toBe(revision);
			expect(state.totals.candleRows).toBe(804 + (revision - 1) * 8);
		}
		expect(state).toMatchObject({
			status: "ended",
			code: "ENDED",
			cursor: 2016,
			dueAt: null,
			lastAt: end + 60001,
			totals: {
				candlePosts: 8064,
				candleRows: 16924,
				decisions: 8064,
				fast: counts(483840),
				slow: counts(161280),
			},
		});
		expect(step(state, tick(end + 360000, 2017))).toBe(state);
		expect(step(state, { type: "RESET" })).toBe(state);
	});
	it("borne la réservation et la publication à échéance + 15 min exclue sans rembourser les POST", () => {
		const deadline = due + 900000;
		expect(step(waiting(), tick(deadline))).toMatchObject({
			status: "halted",
			code: "LAG_LIMIT",
			totals: { candlePosts: 0 },
		});
		const late = step(waiting(), tick(deadline - 1));
		expect(late).toMatchObject({ status: "pending", dueAt: due, cursor: 0 });
		expect(step(late, commit(deadline - 1))).toMatchObject({
			status: "waiting",
			cursor: 1,
			dueAt: due + 300000,
		});
		expect(step(late, commit(deadline))).toMatchObject({
			status: "halted",
			code: "LAG_LIMIT",
			cursor: 0,
			totals: { candlePosts: 4, candleRows: 0, decisions: 0 },
		});
	});
	it("sépare les absences des lectures échouées et accepte les lots à plat", () => {
		const coverage = { fast: counts(120, 105, 95), slow: counts(40, 34, 32) };
		const first = step(pending(), commit(due, 1, coverage));
		coverage.fast.valid = 0;
		const second = step(
			step(first, tick(due + 300000, 2)),
			commit(due + 300001, 2),
		);
		expect(second.totals).toEqual({
			fast: counts(120, 105, 95),
			slow: counts(40, 34, 32),
			candlePosts: 8,
			candleRows: 812,
			decisions: 8,
		});
		expect(Object.isFrozen(second.totals.fast)).toBe(true);
	});
	it("refuse les dépassements, fractions, compteurs inversés et chaque classe lente non incluse", () => {
		const current = pending();
		for (const coverage of [
			{ fast: counts(241), slow: counts(80) },
			{ fast: counts(240), slow: counts(81) },
			{ fast: counts(161), slow: counts(0) },
			{ fast: counts(0), slow: counts(1) },
			{ fast: counts(10, 9, 4), slow: counts(5) },
			{ fast: counts(10, 9, 8), slow: counts(5, 5, 3) },
			{ fast: counts(10, 9, 8), slow: counts(5, 3, 3) },
			{ fast: counts(1, 2), slow: counts(0) },
			{ fast: counts(2, 1, 2), slow: counts(0) },
			{ fast: counts(2, 1, -1), slow: counts(0) },
			{ fast: counts(2, 1, 0.5), slow: counts(0) },
			{ fast: counts(NaN), slow: counts(0) },
			{ fast: counts(1), slow: counts(Infinity) },
		]) {
			const failed = step(current, commit(due, 1, coverage));
			expect(failed).toMatchObject({
				status: "failed",
				code: "INVALID_COVERAGE",
				cursor: 0,
				dueAt: null,
			});
			expect(failed.totals).toBe(current.totals);
		}
	});
	it.each(["STOP", "LOST", "RATE_LIMIT"] as const)(
		"arrêt durable en vol (%s), aucun deuxième essai même après RESET",
		(type) => {
			const reserved = pending();
			const stopped = step(reserved, { ...tick(due + 900000), type });
			expect(stopped).toMatchObject({
				status: "halted",
				code: type === "STOP" ? "STOPPED" : type,
				cursor: 0,
				dueAt: null,
			});
			expect(stopped.totals).toBe(reserved.totals);
			expect(step(stopped, commit())).toBe(stopped);
			expect(step(stopped, tick())).toBe(stopped);
			const reset = step(stopped, { type: "RESET" });
			expect(reset.status).toBe("idle");
			expect(reset.totals.candlePosts).toBe(4);
			expect(step(reset, { ...simulate, now: reset.lastAt! }).code).toBe(
				"JOURNAL_USED",
			);
		},
	);
	it("STOP en attente reste prioritaire sur le retard même avant la première réservation", () => {
		const stopped = step(waiting(), { ...tick(due + 900001), type: "STOP" });
		expect(stopped).toMatchObject({
			code: "STOPPED",
			status: "halted",
			totals: { candlePosts: 0 },
		});
		const early = step(waiting(), { ...tick(start - 1), type: "STOP" });
		expect(step(step(early, { type: "RESET" }), simulate).code).toBe(
			"JOURNAL_USED",
		);
	});
	it("rejette identité distante, mauvaise révision, horloge régressive, double réservation et commit non réservé", () => {
		const state = waiting();
		for (const failed of [
			step(idle(), { ...simulate, runId: grid.runId }),
			step(idle(), { ...simulate, revision: 1 }),
			step(state, { ...tick(), runId: grid.runId }),
			step(state, tick(due, 2)),
			step(state, commit()),
			step(state, simulate),
			step(state, tick(start - 2)),
			step(pending(), tick()),
			step(pending(), commit(due - 1)),
			step(pending(), commit(due, 2)),
			step(state, { ...tick(), type: "LOST" }),
		]) {
			expect(failed.status).toBe("failed");
			expect(step(failed, simulate)).toBe(failed);
			expect(step(failed, { type: "RESET" }).status).toBe("idle");
		}
	});
	it("refuse un préfixe dont le curseur, la grille ou le budget cumulé sont incohérents", () => {
		const state = step(pending(), commit(due, 1, full));
		for (const patch of [
			{ candlePosts: 8064 },
			{ decisions: 0 },
			{ candleRows: 0 },
			{ fast: counts(241) },
			{ fast: counts(240, 240, 79) },
			{ slow: counts(80, 79, 79) },
		]) {
			expect(
				step(
					{ ...state, totals: { ...state.totals, ...patch } },
					tick(due + 300000, 2),
				).code,
			).toBe("INVALID_BUDGET");
		}
		expect(step({ ...state, dueAt: due }, tick(due + 300000, 2)).code).toBe(
			"INVALID_BUDGET",
		);
	});
});
