import { describe, expect, it } from "vitest";
import {
	initialPaperStopContinuity as initial,
	nextPaperStopContinuitySlot as next,
	type PaperStopContinuityPosition as Position,
	resolvePaperStopContinuity as step,
} from "./paper-stop-continuity.js";

const productId = "BTC-USD",
	t = Date.UTC(2026, 11, 22, 23, 55),
	boundary = t + 300000;
const idle = () => initial(productId);
const long = { side: "LONG", quantity: 2, stop: 99, enteredAt: t } as const;
const short = { ...long, side: "SHORT", stop: 101 } as const;
function publish(
	publishedAt = t,
	position: Position | null = long,
	revision = 12,
) {
	return {
		type: "PUBLISH" as const,
		productId,
		revision,
		closeAt: revision === 12 ? t : boundary,
		publishedAt,
		position,
	};
}
const miss = (slotAt: number, revision = 12) => ({
	type: "MISS" as const,
	productId,
	revision,
	slotAt,
});
function book(slotAt: number, bid = 100, revision = 12, size = "3") {
	const level = (price: number) => ({ px: String(price), sz: size, n: 1 });
	return {
		type: "BOOK" as const,
		productId,
		revision,
		slotAt,
		sentAt: slotAt + 1,
		receivedAt: slotAt + 30,
		raw: {
			coin: "BTC",
			time: slotAt + 5,
			levels: [[level(bid)], [level(bid + 1)]],
		},
	};
}
describe("V1 — relais borné des protections publiées", () => {
	it.each([long, short])(
		"conserve le stop $side après minuit, remplace au créneau libre sans antidater",
		(position) => {
			const bid = position === long ? 100 : 99;
			const opening = publish(boundary - 1, position);
			const first = step(idle(), opening);
			expect(next(first)).toBe(boundary);
			const prior = step(first, book(boundary, bid));
			expect(prior.fast.contact).toBeNull();
			expect(prior.slow.samples).toBe(1);
			const updated = step(
				prior,
				publish(boundary + 15000, { ...position, stop: 100 }, 13),
			);
			expect(updated.fast.misses).toBe(2);
			expect(updated.slow.misses).toBe(0);
			expect(next(updated)).toBe(boundary + 15000);
			const touched = step(updated, book(boundary + 15000, bid, 13));
			expect(next(touched)).toBeNull();
			for (const track of [touched.fast, touched.slow])
				expect(track.contact).toMatchObject({
					stop: 100,
					revision: 13,
					requestAt: boundary + 15000,
					vwap: 100,
					misses: track.misses,
				});
			expect(prior.position?.stop).toBe(position.stop);
		},
	);
	it("accepte à la frontière un carnet récent daté avant la clôture, mais après la publication effective", () => {
		const state = step(idle(), publish(boundary - 1000));
		const frame = book(boundary, 98);
		frame.raw.time = boundary - 1;
		const hit = step(state, frame);
		expect(hit.fast.contact).toMatchObject({
			revision: 12,
			stop: 99,
			bookAt: boundary - 1,
		});
		expect(hit.slow.contact).toEqual(hit.fast.contact);
	});
	it("conserve le premier contact trop mince sans le remplacer au changement de révision", () => {
		const start = step(idle(), publish(boundary - 5000));
		const thin = step(start, book(boundary - 5000, 99, 12, "1"));
		expect(thin.fast.contact).toMatchObject({
			stop: 99,
			revision: 12,
			vwap: null,
		});
		expect(next(thin)).toBe(boundary);
		const revised = step(
			thin,
			publish(boundary + 1, { ...long, stop: 100 }, 13),
		);
		expect(next(revised)).toBe(boundary + 15000);
		const hit = step(revised, book(boundary + 15000, 100, 13));
		expect(hit.fast.contact).toBe(thin.fast.contact);
		expect(hit.fast.misses).toBe(0);
		expect(hit.slow.contact).toMatchObject({
			misses: 1,
			revision: 13,
			stop: 100,
			vwap: 100,
		});
		expect(next(hit)).toBeNull();
	});
	it("sous-échantillonne la même profondeur et consomme chaque créneau au plus une fois", () => {
		const state = step(idle(), publish());
		const frame = book(t, 99, 12, "1");
		frame.raw.levels[0]!.push({ px: "97", sz: "2", n: 1 });
		const hit = step(state, frame);
		expect(hit.fast.contact?.vwap).toBe(98);
		expect(hit.slow.contact?.vwap).toBe(98);
		expect(next(hit)).toBeNull();
		expect(step(hit, frame).status).toBe("failed");
		const past = step(step(idle(), publish(boundary - 1)), miss(boundary));
		const updated = step(past, publish(boundary, long, 13));
		expect(next(updated)).toBe(boundary + 5000);
		expect(updated.slow.nextAt).toBe(boundary + 15000);
		expect(updated.fast.misses).toBe(1);
	});
	it("distingue une trame périmée, absente, croisée, trop lente ou antérieure à la publication", () => {
		const start = step(idle(), publish());
		const q = book(t, 98);
		for (const event of [
			miss(t),
			{ ...q, raw: null },
			{ ...q, raw: { ...q.raw, time: t - 1 } },
			{ ...q, raw: { ...q.raw, time: t - 2001 } },
			{ ...q, raw: { ...q.raw, levels: [q.raw.levels[1], q.raw.levels[0]] } },
			{ ...q, receivedAt: t + 2001 },
			{ ...q, sentAt: t + 501, receivedAt: t + 600 },
		]) {
			const s = step(start, event);
			expect(s.code).toBe("MISSED");
			expect(next(s)).toBe(t + 5000);
			for (const track of [s.fast, s.slow])
				expect(track).toMatchObject({ samples: 0, misses: 1, contact: null });
		}
		const newState = step(start, publish(boundary, long, 13));
		const stale = book(boundary, 98, 13);
		stale.raw.time = boundary - 1;
		expect(step(newState, stale).fast).toMatchObject({
			samples: 0,
			misses: 61,
			contact: null,
		});
	});
	it("réponse bloquée : aucun rattrapage ni régression de publication", () => {
		const first = step(idle(), publish(boundary - 5000));
		const slow = step(first, {
			...book(boundary - 5000),
			receivedAt: boundary + 10000,
		});
		expect(slow.fast.misses).toBe(3);
		expect(slow.slow.misses).toBe(1);
		expect(next(slow)).toBe(boundary + 10000);
		expect(step(slow, publish(boundary + 9999, long, 13)).code).toBe(
			"INVALID_TIME",
		);
		expect(step(slow, publish(boundary + 10000, long, 13)).status).toBe(
			"watching",
		);
	});
	it("compte les trous jusqu’à la révocation, ne raccroche aucune observation à la réouverture depuis flat", () => {
		const first = step(idle(), publish(boundary - 5000));
		const old = step(first, book(boundary - 5000, 99));
		const revoke = step(old, publish(boundary + 15000, null, 13));
		expect(revoke).toMatchObject({
			status: "flat",
			position: null,
			slow: { misses: 1 },
			fast: { contact: old.fast.contact },
		});
		expect(next(revoke)).toBeNull();
		const flat = step(idle(), publish(t, null));
		expect(next(flat)).toBeNull();
		const opened = step(
			flat,
			publish(boundary + 1, { ...short, enteredAt: boundary + 1 }, 13),
		);
		expect(opened.fast).toEqual({
			nextAt: boundary + 5000,
			samples: 0,
			misses: 0,
			contact: null,
		});
		expect(opened.slow.nextAt).toBe(boundary + 15000);
	});
	it("borne 120 et 40 créneaux et signale la publication manquante sans prolongation", () => {
		let state = step(idle(), publish());
		for (let i = 0; i < 120; i++) {
			const slot = t + i * 5000;
			expect(next(state)).toBe(slot);
			state = step(state, book(slot));
			expect(state.fast.samples).toBe(i + 1);
			expect(state.slow.samples).toBe(Math.floor(i / 3) + 1);
		}
		expect(next(state)).toBeNull();
		expect(state).toMatchObject({
			missingPublication: true,
			code: "MISSING_PUBLICATION",
			endAt: t + 600000,
		});
		expect(step(state, { type: "HALT" }).missingPublication).toBe(true);
		const renewed = step(state, publish(t + 599999, long, 13));
		expect(next(renewed)).toBeNull();
		expect(renewed).toMatchObject({
			missingPublication: false,
			code: "EXHAUSTED",
		});
		expect(
			step(renewed, { ...publish(t + 600000, long, 14), closeAt: t + 600000 })
				.status,
		).toBe("failed");
	});
	it("duplique sans effet mais refuse une divergence, une révision concurrente, une autre identité ou grille", () => {
		const input = publish();
		const s = step(idle(), input);
		const frame = book(t);
		const advanced = step(s, frame);
		expect(step(advanced, structuredClone(input))).toBe(advanced);
		expect(initial("EUR-USD").status).toBe("failed");
		for (const event of [
			publish(t + 1),
			publish(boundary, long, 14),
			{ ...input, productId: "SOL-USD" },
			miss(t, 13),
			miss(t + 5000),
			{ ...frame, productId: "ETH-USD" },
			{ ...frame, raw: { ...frame.raw, coin: "XRP" } },
			{ ...frame, sentAt: t - 1 },
			{ ...frame, receivedAt: t },
		])
			expect(step(s, event).status).toBe("failed");
		expect(step(advanced, frame).status).toBe("failed");
	});
	it("rejette les horloges non sûres, une entrée future ou une position non protégée", () => {
		const latest = Math.floor(Number.MAX_SAFE_INTEGER / 300000) * 300000;
		for (const event of [
			publish(t - 1),
			publish(boundary),
			publish(t + 0.5),
			publish(NaN),
			{ ...publish(), closeAt: t + 1 },
			{ ...publish(), closeAt: latest, publishedAt: latest },
			{ ...publish(), revision: 0 },
			{ ...publish(), revision: 1.5 },
			publish(t, { ...long, enteredAt: t + 1 }),
			publish(t + 5, { ...long, enteredAt: t + 2 }),
			publish(t, { ...long, quantity: Infinity }),
			publish(t, { ...long, quantity: -1 }),
			publish(t, { ...long, stop: 0 }),
		])
			expect(step(idle(), event).status).toBe("failed");
	});
	it.each([long, short])(
		"interdit le desserrement $side et toute substitution de position",
		(p) => {
			const s = step(idle(), publish(t, p));
			for (const patch of [
				{ quantity: 1 },
				{ enteredAt: boundary },
				{ side: p === long ? short.side : long.side },
				{ stop: p === long ? 98 : 102 },
			])
				expect(step(s, publish(boundary, { ...p, ...patch }, 13)).status).toBe(
					"failed",
				);
		},
	);
	it("fige les valeurs publiées, exige RESET après HALT ou erreur", () => {
		const mutable = { ...long, stop: 99 };
		const state = step(idle(), publish(t, mutable));
		mutable.stop = 1;
		expect(state.position?.stop).toBe(99);
		for (const stable of [
			step(state, { type: "HALT" }),
			step(state, miss(t + 5000)),
		]) {
			expect(next(stable)).toBeNull();
			expect(step(stable, book(t))).toBe(stable);
			expect(step(stable, { type: "RESET" })).toEqual(idle());
		}
	});
});
