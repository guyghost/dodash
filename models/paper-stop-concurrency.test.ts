import { describe, expect, it } from "vitest";
import {
	type PaperStopConcurrencyTrace,
	resolvePaperStopConcurrency as resolve,
} from "./paper-stop-concurrency.js";

const sol = "SOL-USD",
	eth = "ETH-USD";
function fixture() {
	const phases = [
		{ name: "BLOCK_5", startMs: 100, endMs: 5100 },
		{ name: "BLOCK_10", startMs: 5100, endMs: 15100 },
		{ name: "BLOCK_30", startMs: 15100, endMs: 45100 },
		{ name: "ENGINE", startMs: 45100, endMs: 60100 },
	] satisfies PaperStopConcurrencyTrace["phases"];
	const ticks = Array.from({ length: 19 }, (_, i) =>
		([sol, eth] as const).map((productId, k) => ({
			productId,
			slotMs: i * 5000,
			actualMs: i * 5000 + k + 0.25,
			read: true,
		})),
	).flat();
	for (const slotMs of [95000, 105000])
		ticks.push({ productId: sol, slotMs, actualMs: slotMs + 1.25, read: true });
	const tracks = [
		{
			productId: sol,
			flat: false,
			fast: { samples: 20, misses: 0, contactMs: 95000 },
			slow: { samples: 8, misses: 0, contactMs: 105000 },
		},
		{
			productId: eth,
			flat: true,
			fast: { samples: 19, misses: 0, contactMs: null },
			slow: { samples: 7, misses: 0, contactMs: null },
		},
	] satisfies PaperStopConcurrencyTrace["tracks"];
	return {
		cleaned: true,
		engineOk: true,
		phases,
		ticks,
		tracks,
		publishedMs: 90001.5,
		endedMs: 105005,
	} satisfies PaperStopConcurrencyTrace;
}
const invalid = { status: "INVALID_TRACE" };
describe("V1 — verdict de concurrence sur grille réelle", () => {
	it("rapproche les 38 départs, les deux contacts et les chevauchements sans modifier la trace", () => {
		const trace = fixture(),
			before = structuredClone(trace);
		expect(resolve(trace)).toEqual({
			status: "PASS",
			reads: 40,
			preReads: 38,
			postReads: 2,
			misses: 0,
			overlaps: { BLOCK_5: 2, BLOCK_10: 4, BLOCK_30: 12, ENGINE: 6 },
			publicationMisses: { fast: 0, slow: 0 },
			maxLagMs: 1.25,
			medianLagMs: 1.25,
		});
		expect(trace).toEqual(before);
	});
	it("accepte exactement 500 ms, utilise les deux valeurs centrales et compte une lecture partagée une seule fois", () => {
		const t = fixture();
		t.ticks[38]!.actualMs = 95000.25;
		t.ticks[39]!.actualMs = 105500;
		t.endedMs = 105501;
		expect(resolve(t)).toMatchObject({
			status: "PASS",
			maxLagMs: 500,
			medianLagMs: 0.75,
			reads: 40,
		});
		t.ticks[39]!.actualMs += 0.001;
		expect(resolve(t)).toEqual(invalid);
	});
	it("après 500 ms exige un MISS pour les deux cadences concernées, pas une lecture rétroactive", () => {
		const t = fixture();
		const tick = t.ticks[7]!;
		tick.actualMs = tick.slotMs + 500.1;
		tick.read = false;
		expect(resolve(t)).toEqual(invalid);
		const actor = t.tracks[1]!;
		for (const track of [actor.fast, actor.slow]) {
			track.samples--;
			track.misses++;
		}
		expect(resolve(t)).toMatchObject({
			status: "DEGRADED",
			reads: 39,
			misses: 1,
			preReads: 37,
			overlaps: { BLOCK_10: 3 },
		});
	});
	it("calcule sur les phases [début, fin) avec départs effectifs et non échéances théoriques", () => {
		const t = fixture();
		const engine = t.phases[3]!;
		engine.startMs = 50000.25;
		engine.endMs = 50001.25;
		expect(resolve(t)).toMatchObject({
			status: "PASS",
			overlaps: { ENGINE: 1 },
		});
		engine.startMs = 49999.75;
		engine.endMs = 50000.25;
		expect(resolve(t)).toMatchObject({
			status: "DEGRADED",
			overlaps: { ENGINE: 0 },
		});
	});
	it("tolère une milliseconde de minuterie mais refuse phases inversées, recouvrantes, manquantes ou trop courtes", () => {
		const t = fixture();
		t.phases[0]!.endMs = 5099;
		expect(resolve(t).status).toBe("PASS");
		t.phases[0]!.endMs -= 0.01;
		expect(resolve(t)).toEqual(invalid);
		for (const change of [
			{ startMs: 0 },
			{ startMs: NaN },
			{ endMs: 5101 },
			{ endMs: Infinity },
		]) {
			const trace = fixture();
			Object.assign(trace.phases[0]!, change);
			expect(resolve(trace)).toEqual(invalid);
		}
		const trace = fixture();
		trace.phases.reverse();
		expect(resolve(trace)).toEqual(invalid);
		expect(resolve({ ...trace, phases: [] })).toEqual(invalid);
		expect(resolve({ ...trace, phases: trace.phases.slice(1) })).toEqual(
			invalid,
		);
	});
	it("distingue moteur tardif, erreur du Worker, révocation absente, nettoyage incomplet et échéance", () => {
		const t = fixture();
		for (const endMs of [90000, 95001]) {
			const late = fixture();
			late.phases[3]!.endMs = endMs;
			expect(resolve(late).status).toBe("DEGRADED");
		}
		for (const change of [
			{ engineOk: false },
			{ cleaned: false },
			{ endedMs: 120000 },
			{ endedMs: 120002.5 },
			{ engineOk: false, phases: [] },
		])
			expect(resolve({ ...t, ...change }).status).toBe("DEGRADED");
		t.tracks[1]!.flat = false;
		expect(resolve(t).status).toBe("DEGRADED");
	});
	it("contrôle la garde de publication, son arrondi au ms supérieur et les créneaux sautés", () => {
		const t = fixture();
		for (const publishedMs of [NaN, 90000, 90001, 120000])
			expect(resolve({ ...t, publishedMs })).toEqual(invalid);
		t.ticks[37]!.actualMs = 90000.5;
		expect(resolve({ ...t, publishedMs: 90000.999 })).toEqual(invalid);
		expect(resolve({ ...t, publishedMs: 90001 }).status).toBe("PASS");
		t.publishedMs = 95000;
		expect(resolve(t).status).toBe("PASS");
		t.publishedMs += 0.001;
		expect(resolve(t)).toEqual(invalid);
		t.ticks[38]!.slotMs = 100000;
		t.ticks[38]!.actualMs = 100000.5;
		t.tracks[0]!.fast.contactMs = 100000;
		for (const actor of t.tracks) actor.fast.misses = 1;
		expect(resolve(t)).toMatchObject({
			status: "DEGRADED",
			publicationMisses: { fast: 1, slow: 0 },
		});
	});
	it("réessaye au prochain créneau seulement et partage le contact commun après deux retards", () => {
		const t = fixture();
		t.ticks[38]!.actualMs = 95501;
		t.ticks[38]!.read = false;
		t.ticks.splice(39, 0, {
			productId: sol,
			slotMs: 100000,
			actualMs: 100501,
			read: false,
		});
		const fast = t.tracks[0]!.fast;
		fast.misses = 2;
		fast.contactMs = 105000;
		expect(resolve(t)).toMatchObject({
			status: "DEGRADED",
			reads: 39,
			misses: 2,
			postReads: 1,
			maxLagMs: 501,
		});
		t.ticks.splice(39, 1);
		expect(resolve(t)).toEqual(invalid);
	});
	it("ne force pas une lecture à 120 s après le dernier contact lent manqué", () => {
		const t = fixture();
		t.ticks[39]!.actualMs = 105600;
		t.ticks[39]!.read = false;
		t.endedMs = 105602;
		Object.assign(t.tracks[0]!.slow, {
			samples: 7,
			misses: 1,
			contactMs: null,
		});
		expect(resolve(t)).toMatchObject({
			status: "DEGRADED",
			postReads: 1,
			misses: 1,
		});
		t.ticks.push({
			productId: sol,
			slotMs: 120000,
			actualMs: 120000,
			read: true,
		});
		t.endedMs = 120001;
		expect(resolve(t)).toEqual(invalid);
	});
	it("refuse les incohérences des relais, les grilles trouées, le désordre ou les départs après contact", () => {
		for (const mutate of [
			(t: ReturnType<typeof fixture>) => {
				t.tracks[0]!.fast.contactMs = 90000;
			},
			(t: ReturnType<typeof fixture>) => {
				t.tracks[1]!.slow.samples--;
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks.splice(12, 1);
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks.splice(2, 0, t.ticks[2]!);
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks[0]!.productId = eth;
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks[38]!.productId = eth;
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks[4]!.actualMs = 9999.99;
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks[5]!.actualMs = 10000.1;
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks[7]!.actualMs = NaN;
			},
			(t: ReturnType<typeof fixture>) => {
				t.ticks.push({ ...t.ticks[39]! });
			},
			(t: ReturnType<typeof fixture>) => {
				t.endedMs = 105000;
			},
		]) {
			const trace = fixture();
			mutate(trace);
			expect(resolve(trace)).toEqual(invalid);
		}
	});
	it("rejette avant toute soustraction un créneau non numérique, même Symbol ou bigint", () => {
		for (const slotMs of [Symbol(), 1n, null, "0", Infinity, NaN]) {
			const t = fixture();
			Object.assign(t.ticks[0]!, { slotMs });
			expect(resolve(t)).toEqual(invalid);
		}
	});
});
