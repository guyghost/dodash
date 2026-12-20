import { describe, expect, it } from "vitest";
import type { ContinuousControl } from "./paper-abc-continuous.types.js";
import {
	resolvePaperAbcDispatch as dispatch,
	preparePaperAbcDispatch as prepare,
} from "./paper-abc-dispatch.js";
import {
	ABC_EXPERIMENT_LOCAL_ID,
	ABC_EXPERIMENT as manifest,
} from "./paper-abc-experiment.calendar.js";
import { resolvePaperAbcExperiment } from "./paper-abc-experiment.resolve.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";
import { experimentRequests } from "./paper-abc-pilot.market.js";

const firstDue = Date.UTC(2027, 0, 23, 0, 6);
const lastDue = Date.UTC(2027, 0, 30, 0, 1);
function waiting(cursor: number): ContinuousControl {
	return { state: "waiting", cursor, stopped: false };
}

describe("P1.9e V1 — échéances et préparation hors ligne", () => {
	it("borne chacun des 2 016 réveils à +60 s inclus et +15 min exclu, sans sauter de curseur", () => {
		let posts = 0,
			rows = 0;
		for (let cursor = 0; cursor < 2016; cursor++) {
			const dueAt = firstDue + cursor * 300_000;
			const control = Object.freeze(waiting(cursor));
			const wake = (now: number) => dispatch({ manifest, control, now });
			expect(wake(dueAt - 1)).toEqual({ code: "WAIT", dueAt });
			expect(wake(dueAt)).toEqual({ code: "FETCH_DUE", dueAt });
			expect(wake(dueAt + 839_999)).toEqual({ code: "FETCH_DUE", dueAt });
			expect(wake(dueAt + 840_000)).toEqual({ code: "LAG_LIMIT", dueAt: null });
			for (const { req } of experimentRequests(cursor)!) {
				posts++;
				rows += (req.endTime + 1 - req.startTime) / 300_000;
			}
		}
		expect({ posts, rows }).toEqual({ posts: 8064, rows: 16924 });
		expect(prepare(manifest, manifest.startAt - 1).volumes).toEqual({
			batches: 2016,
			posts,
			rows,
			decisions: 24192,
		});
	});
	it("décrit le candidat exact et les six absences, sans autorisation même avant la première borne", () => {
		const now = manifest.startAt - 1;
		const result = prepare(structuredClone(manifest), now);
		expect(JSON.parse(JSON.stringify(result))).toEqual(result);
		expect(result).toMatchObject({
			state: "blocked",
			code: "MISSING_EVIDENCE",
			arm: "NOT_AUTHORIZED",
			runId: manifest.runId,
			candidate: JSON.stringify(manifest),
			missing: [
				"MANIFEST",
				"NUMERIC_PARITY",
				"WATCH",
				"STOP",
				"BUDGET",
				"APPROVAL",
			],
			intervalMs: 300_000,
			archiveStart: Date.UTC(2027, 0, 22, 7, 20),
			startAt: Date.UTC(2027, 0, 23),
			endAt: Date.UTC(2027, 0, 30),
			firstDueAt: firstDue,
			lastDueAt: lastDue,
		});
		expect(dispatch({ manifest, control: waiting(0), now })).toEqual({
			code: "WAIT",
			dueAt: firstDue,
		});
		for (const state of ["idle", "blocked", "ready"] as const) {
			expect(
				resolvePaperAbcExperiment({
					manifest,
					control: { state, cursor: 0 },
					event: "ARM",
					now,
				}),
			).toMatchObject({ state, code: "NOT_AUTHORIZED", effect: "NONE" });
		}
		for (const now of [manifest.startAt, lastDue])
			expect(prepare(manifest, now).code).toBe("EXPIRED");
	});
	it("refuse preuve ajoutée, autre campagne, autre mode, configuration ou heure invalide", () => {
		for (const value of [
			null,
			ABC_PILOT,
			{ ...manifest, mode: "LIVE" },
			{ ...manifest, runId: ABC_EXPERIMENT_LOCAL_ID },
			{ ...manifest, receipts: ["untrusted"] },
			{ ...manifest, count: 2017 },
		]) {
			expect(prepare(value, firstDue).code).toBe("INVALID_CONFIG");
			expect(
				dispatch({ manifest: value, control: waiting(0), now: firstDue }),
			).toEqual({ code: "INVALID_CONFIG", dueAt: null });
		}
		for (const now of [
			-1,
			NaN,
			Infinity,
			firstDue + 0.5,
			8_640_000_000_000_001,
		]) {
			expect(prepare(manifest, now).code).toBe("INVALID_CONFIG");
			expect(dispatch({ manifest, control: waiting(0), now })).toEqual({
				code: "INVALID_CONFIG",
				dueAt: null,
			});
		}
	});
	it("aucune échéance après le veto, l’arrêt ou le dernier lot", () => {
		for (const control of [
			{ ...waiting(0), stopped: true },
			...(["idle", "failed", "halted"] as const).map((state) => ({
				state,
				cursor: 0,
				stopped: state !== "idle",
			})),
		]) {
			expect(dispatch({ manifest, control, now: firstDue })).toEqual({
				code: "DISABLED",
				dueAt: null,
			});
		}
		expect(
			dispatch({
				manifest,
				control: { state: "ended", cursor: 2016, stopped: false },
				now: lastDue,
			}),
		).toEqual({ code: "ENDED", dueAt: null });
	});
	it("rejette les curseurs incohérents et une horloge antérieure à la dernière clôture", () => {
		for (const control of [
			...[-1, 0.5, Infinity, NaN, 2016, 2017].map(waiting),
			{ state: "ended" as const, cursor: 2015, stopped: false },
			waiting(1),
		]) {
			expect(
				dispatch({ manifest, control, now: manifest.firstClose - 1 }),
			).toEqual({ code: "INVALID_GRID", dueAt: null });
		}
	});
});
