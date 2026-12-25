import { describe, expect, it } from "vitest";
import { resolveContainerTick } from "./paper-stop-container.js";
import { createStopInterlockActor } from "./paper-stop-interlock.machine.js";
import type { StopInterlockExit } from "./paper-stop-interlock.types.js";
import {
	interlockTrialEvents as events,
	resolveInterlockTick as tick,
	resolveInterlockTrial as verdict,
	resolveInterlockWake as wake,
} from "./paper-stop-interlock-cloud.js";
import {
	first,
	events as restoreEvents,
	second,
} from "./paper-stop-restore.fixture.js";
import {
	initialPaperStopRestore,
	resolvePaperStopRestore,
} from "./paper-stop-restore.js";
import {
	resolveRestoreTick,
	resolveRestoreWake,
} from "./paper-stop-restore-wake.js";

const t = Date.UTC(2026, 11, 25),
	config = String(t);
function offline(day: number) {
	return restoreEvents
		.slice(0, 3)
		.reduce(
			(s, e) => resolvePaperStopRestore(s, { ...e, now: day + e.now }),
			initialPaperStopRestore(),
		);
}
function project(id: "crossing" | "control") {
	const actor = createStopInterlockActor().start();
	let state = actor.getSnapshot().context.control,
		seq = 0;
	const exits: StopInterlockExit[] = [];
	for (const event of events(id)) {
		actor.send(event);
		const next = actor.getSnapshot().context.control;
		if (next !== state) seq++;
		if (!state.exit && next.exit) exits.push(next.exit);
		state = next;
	}
	actor.stop();
	return { state, seq, exits };
}
const crossing = project("crossing"),
	control = project("control");
const trace = {
	post: t,
	begin: t + 250,
	sync: t + 255,
	headers: t + 256,
	crossing,
	control,
};

describe("P2.1m V1 — preuve distincte de concurrence", () => {
	it("isole les trois minutes Cron sans élargir les admissions antérieures", () => {
		const days = [resolveContainerTick, resolveRestoreTick, tick];
		for (const [i, guard] of days.entries())
			for (const [j, day] of [23, 24, 25].entries()) {
				const at = Date.UTC(2026, 11, day, 23, 59);
				expect(guard(String(at), at, at + 59999)).toBe(
					i === j ? "ADMIT" : "INVALID_CONFIG",
				);
			}
		expect(tick(config, t, t)).toBe("ADMIT");
		expect(tick(undefined, t, t)).toBe("DISARMED");
		expect(tick(String(t + 86400000), t, t)).toBe("INVALID_CONFIG");
		expect(tick(config, t + 60000, t + 60000)).toBe("WRONG_TICK");
		expect(tick(config, t, t + 60000)).toBe("OUTSIDE_WINDOW");
	});
	it("réutilise l’alarme unique après arrêt confirmé sans confondre les 24 et 25", () => {
		for (const day of [t - 86400000, t]) {
			const state = offline(day),
				due = state.lastAt! + 120000,
				alarm = { scheduledTime: due, isRetry: false, retryCount: 0 };
			expect(resolveRestoreWake(String(day), state, alarm, due)).toBe(
				day === t ? "DISARMED" : "ADMIT",
			);
			expect(wake(String(day), state, alarm, due)).toBe(
				day === t ? "ADMIT" : "DISARMED",
			);
			if (day !== t) continue;
			expect(wake(config, state, alarm, due + 59999)).toBe("ADMIT");
			for (const now of [due - 1, due + 60000, due + 0.5])
				expect(wake(config, state, alarm, now)).toBe("OUTSIDE_WINDOW");
			expect(wake(config, state, { ...alarm, retryCount: 1 }, due)).toBe(
				"RETRY",
			);
			expect(
				wake(config, state, { ...alarm, scheduledTime: due + 1 }, due),
			).toBe("WRONG_ALARM");
			expect(wake(config, { ...state, first: null }, alarm, due)).toBe(
				"INVALID_STATE",
			);
		}
	});
	it.each(["crossing", "control"] as const)(
		"fixe %s sur les deux preuves SOL et le premier créneau du banc local",
		(id) => {
			const [publish, begin, book, result] = events(id),
				slotAt = Date.UTC(2026, 11, 23, 12, 5),
				bid = id === "crossing" ? 165 : 166;
			expect(publish).toEqual({
				type: "PUBLISH",
				productId: "SOL-USD",
				revision: 12,
				closeAt: slotAt - 300000,
				publishedAt: slotAt - 1,
				position: first.positions["SOL-USD"],
			});
			expect(begin).toEqual({ type: "BEGIN", now: slotAt });
			const level = (px: number) => [{ px: String(px), sz: "10", n: 1 }];
			expect(book).toEqual({
				type: "BOOK",
				productId: "SOL-USD",
				revision: 12,
				generation: 1,
				slotAt,
				sentAt: slotAt + 1,
				receivedAt: slotAt + 30,
				raw: {
					coin: "SOL",
					time: slotAt + 5,
					levels: [level(bid), level(bid + 1)],
				},
			});
			expect(result).toEqual({
				type: "RESULT",
				productId: "SOL-USD",
				token: { revision: 12, generation: 1 },
				revision: 13,
				closeAt: slotAt,
				publishedAt: slotAt + 3000,
				position: second.positions["SOL-USD"],
			});
		},
	);
	it("conserve une seule sortie à 12 ; seul le témoin accepte 13 à plat", () => {
		expect(crossing).toMatchObject({
			seq: 3,
			state: { status: "closed", relay: { revision: 12 } },
		});
		expect(crossing.exits).toEqual([crossing.state.exit]);
		expect(crossing.state.exit).toMatchObject({
			...first.positions["SOL-USD"],
			revision: 12,
			vwap: 165,
		});
		expect(control).toMatchObject({
			seq: 4,
			exits: [],
			state: { status: "flat", exit: null, relay: { revision: 13 } },
		});
		expect(verdict(JSON.parse(JSON.stringify(trace)))).toBe("MATCH");
	});
	it("accepte les bornes inclusives de traitement, pas une égalité avec les en-têtes", () => {
		expect(
			verdict({ ...trace, sync: trace.begin, headers: trace.begin + 1 }),
		).toBe("MATCH");
		for (const headers of [t, t + 249, trace.begin, trace.sync - 1, trace.sync])
			expect(verdict({ ...trace, headers })).toBe("NO_OVERLAP");
	});
	it("refuse la minuterie écourtée, les régressions et les horloges non entières sûres", () => {
		for (const bad of [
			{ begin: t + 249 },
			{ sync: t + 249 },
			{ headers: t - 1 },
			{ post: -1 },
		])
			expect(verdict({ ...trace, ...bad })).toBe("INVALID_TRACE");
		for (const key of ["post", "begin", "sync", "headers"] as const)
			for (const value of [
				undefined,
				trace[key] + 0.5,
				NaN,
				Infinity,
				Number.MAX_SAFE_INTEGER + 1,
			])
				expect(verdict({ ...trace, [key]: value })).toBe("INVALID_TRACE");
	});
	it("refuse tout écart de séquence, d’identité, de profondeur ou de sortie, même sans chevauchement", () => {
		const exit = crossing.exits[0]!,
			relay = crossing.state.relay!;
		for (const bad of [
			control,
			{ ...crossing, seq: 4 },
			{ ...crossing, extra: true },
			{ ...crossing, exits: [] },
			{ ...crossing, exits: [exit, exit] },
			{ ...crossing, exits: [{ ...exit, productId: "BTC-USD" }] },
			{
				...crossing,
				state: { ...crossing.state, exit: { ...exit, vwap: 166 } },
			},
			{
				...crossing,
				state: {
					...crossing.state,
					relay: { ...relay, fast: { ...relay.fast, samples: 2 } },
				},
			},
		])
			expect(verdict({ ...trace, crossing: bad, headers: t })).toBe(
				"INVALID_TRACE",
			);
		for (const bad of [
			crossing,
			{ ...control, seq: 3 },
			{ ...control, exits: [exit] },
			{ ...control, state: { ...control.state, generation: 1 } },
			{ ...control, state: { ...control.state, relay: null } },
		])
			expect(verdict({ ...trace, control: bad })).toBe("INVALID_TRACE");
	});
});
