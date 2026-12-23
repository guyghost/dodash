import { describe, expect, it } from "vitest";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import {
	collectorDue as due,
	initialPaperStopCollector as init,
	resolvePaperStopCollector as step,
} from "./paper-stop-collector.js";
import type { PaperStopCollectorState as State } from "./paper-stop-collector.types.js";

const { products } = ABC_CONTINUOUS,
	id = products[0]!,
	T = Date.UTC(2026, 11, 23),
	start = T + 60000,
	slot = T + 350000,
	next = T + 360000,
	end = T + 410000;
const long = { side: "LONG", stop: 100, enteredAt: T, quantity: 1 } as const;
const positions = { ...init().positions, [id]: long };
const begin = (now = start) => step(init(), { type: "START", now });
function batch(s: State, revision: 12 | 13, now: number) {
	for (const productId of products) {
		for (const type of ["RESERVE_CANDLE", "RESULT_CANDLE"] as const)
			s = step(s, { type, revision, productId, now });
	}
	return s;
}
const publish = (
	revision: 12 | 13,
	now: number,
	data: State["positions"] = positions,
) =>
	({
		type: "PUBLISH",
		now,
		revision,
		positions: data,
		fingerprint: "a".repeat(64),
	}) as const;
const first = () => step(batch(begin(), 12, start), publish(12, start + 1));
const key = (slotAt = slot, revision: 12 | 13 = 12) => ({
	productId: id,
	slotAt,
	revision,
});
const reserve = (slotAt = slot, revision: 12 | 13 = 12) =>
	({ type: "RESERVE_L2", ...key(slotAt, revision), now: slotAt }) as const;
const book = (slotAt = slot, revision: 12 | 13 = 12) =>
	({
		type: "BOOK",
		...key(slotAt, revision),
		now: slotAt + 1,
		bookAt: slotAt,
		bid: 100,
		ask: 101,
	}) as const;
describe("P2.1i — collecteur", () => {
	it("fige la date et les bornes UTC du départ et exclut une fin à cheval sur minuit", () => {
		for (const now of [start, T + 120000])
			expect(begin(now)).toMatchObject({ status: "running", startAt: T });
		for (const now of [
			start - 1,
			T + 120001,
			start - 86400000,
			start + 86400000,
			start + 86100000,
			NaN,
		])
			expect(begin(now).status).toBe("failed");
	});
	it("réserve une seule fois et exige quatre résultats distincts sous 30 s", () => {
		const e = {
				type: "RESERVE_CANDLE",
				now: start,
				productId: id,
				revision: 12,
			} as const,
			s = step(begin(), e);
		expect(step(s, e).status).toBe("failed");
		expect(step(s, publish(12, start)).status).toBe("failed");
		expect(
			step(s, { ...e, type: "RESULT_CANDLE", now: start + 30000 }).received,
		).toEqual([id]);
		expect(
			step(s, { ...e, type: "RESULT_CANDLE", now: start + 30001 }).code,
		).toBe("EXPIRED");
		expect(step(begin(T + 120000), { ...e, now: T + 120001 }).status).toBe(
			"failed",
		);
	});
	it("valide la publication atomique, le délai de 45 s et la seconde échéance exclusive", () => {
		const s = batch(begin(), 12, start),
			e = publish(12, start + 45000);
		expect(step(s, e).revision).toBe(12);
		for (const bad of [
			{ ...e, now: e.now + 1 },
			{ ...e, fingerprint: "z".repeat(64) },
			{ ...e, positions: {} },
			publish(13, start),
			publish(12, start, { ...positions, [id]: { ...long, quantity: 0 } }),
		])
			expect(step(s, bad).status).toBe("failed");
		const s2 = batch(first(), 13, next + 500);
		expect(step(s2, publish(13, end - 1)).revision).toBe(13);
		expect(step(s2, publish(13, end)).code).toBe("EXPIRED");
		for (const t of [next - 1, next + 501])
			expect(batch(first(), 13, t).status).toBe("failed");
	});
	it("interdit hors grille, doublon, seconde lecture en vol et MISS trop précoce", () => {
		const s = first();
		for (const t of [slot - 5000, slot + 1, end])
			expect(due(s, id, t)).toBe(false);
		expect(due(s, products[1]!, slot)).toBe(false);
		const a = step(s, { ...reserve(), now: slot + 500 });
		expect(a.totals.reads).toBe(1);
		expect(due(a, id, slot + 5000)).toBe(false);
		expect(step(a, reserve(slot + 5000)).status).toBe("failed");
		const missed = { ...reserve(), type: "MISS", now: slot + 501 } as const;
		expect(step(s, { ...missed, now: slot + 500 }).status).toBe("failed");
		expect(step(s, missed).totals).toMatchObject({ missed: 1, reads: 0 });
		expect(step(s, { ...reserve(), now: slot + 501 }).status).toBe("failed");
		expect(due(step(a, { ...book(), now: slot + 600 }), id, slot)).toBe(false);
	});
	it("conserve le premier contact sur renouvellement, le second clôt les lectures", () => {
		const hit = step(step(first(), reserve()), book());
		expect(hit.contacts[id]).toEqual({ fast: slot, slow: null });
		expect(due(hit, id, slot + 5000)).toBe(false);
		const s = step(
			batch(hit, 13, next),
			publish(13, next, { ...positions, [id]: { ...long, stop: 101 } }),
		);
		expect(due(s, id, next)).toBe(true);
		const both = step(step(s, reserve(next, 13)), book(next, 13));
		expect(both.contacts[id]).toEqual({ fast: slot, slow: next });
		expect(due(both, id, next + 15000)).toBe(false);
		expect(both.totals.shared).toBe(0);
	});
	it("réinitialise une nouvelle entrée SHORT et mutualise la lecture au contact", () => {
		const hit = step(step(first(), reserve()), book()),
			s = step(
				batch(hit, 13, next),
				publish(13, next, {
					...positions,
					[id]: { ...long, side: "SHORT", stop: 101, enteredAt: T + 300001 },
				}),
			);
		const both = step(step(s, reserve(next, 13)), book(next, 13));
		expect(both.contacts[id]).toEqual({ fast: next, slow: next });
		expect(both.totals.shared).toBe(1);
	});
	it("écarte à égalité une réponse en vol après révocation sans réattribution", () => {
		const pending = step(batch(first(), 13, next), reserve(next));
		const flat = step(pending, publish(13, next + 1, init().positions));
		const done = step(flat, book(next));
		expect(done.code).toBe("DISCARDED");
		expect(done.inFlight).toHaveLength(0);
		expect(due(done, id, next + 5000)).toBe(false);
		expect(step(flat, { type: "END", now: end }).status).toBe("failed");
	});
	it("ne crée pas de trou rétroactif et refuse un carnet antérieur à la publication", () => {
		const s = batch(first(), 13, next);
		expect(due(step(s, publish(13, next + 501)), id, next)).toBe(false);
		const current = step(s, publish(13, next + 500));
		expect(due(current, id, next)).toBe(true);
		const pending = step(current, { ...reserve(next, 13), now: next + 500 });
		const b = { ...book(next, 13), now: next + 600 };
		expect(step(pending, b).code).toBe("DISCARDED");
		expect(step(pending, { ...b, bookAt: next + 500 }).code).toBe("BOOK");
	});
	it("écarte absence, retard, cotation croisée et péremption, accepte les 2 s incluses", () => {
		const s = step(first(), reserve());
		const b = { ...book(), now: slot + 2000 };
		expect(step(s, b).code).toBe("BOOK");
		for (const e of [
			{ ...b, now: b.now + 1 },
			{ ...b, bookAt: slot - 1 },
			{ ...b, ask: 100 },
			{ ...b, bookAt: b.now + 1 },
			{ ...key(), type: "UNAVAILABLE" as const, now: b.now },
		])
			expect(step(s, e).totals).toMatchObject({
				reads: 1,
				discarded: 1,
				books: 0,
			});
	});
	it("reprise locale seule, perte, arrêt, 429 et recul d’horloge stables", () => {
		const s = first();
		expect(step(s, { type: "RECOVER", now: slot }).code).toBe("RECOVERED");
		const remote = step(init(), { type: "START", now: start, public: true });
		expect(step(remote, { type: "RECOVER", now: start }).status).toBe("halted");
		for (const type of ["STOP", "RATE_LIMIT", "RECOVER"] as const) {
			const stopped = step(step(s, reserve()), { type, now: slot });
			expect(stopped.status).toBe("halted");
			expect(stopped.inFlight).toHaveLength(1);
			expect(step(stopped, book())).toBe(stopped);
		}
		const failed = step(s, { type: "RECOVER", now: start });
		expect(failed.status).toBe("failed");
		expect(step(failed, reserve())).toBe(failed);
	});
});
