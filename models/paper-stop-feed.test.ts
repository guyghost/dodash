import { describe, expect, it } from "vitest";
import {
	initialPaperStopFeed as init,
	nextPaperStopFeedSlot as next,
	resolvePaperStopFeed as step,
} from "./paper-stop-feed.js";

const productId = "SOL-USD",
	id = { productId, sessionId: "LOCAL-STOP-SOL-USD" };
const close = 1801527000000,
	t = close + 90000;
const position = {
	side: "LONG" as const,
	quantity: 2,
	stop: 99,
	enteredAt: close + 1,
};
function publish(revision: number) {
	const closeAt = close + (revision - 12) * 300000;
	return {
		...id,
		type: "PUBLISH" as const,
		revision,
		closeAt,
		publishedAt: closeAt + 90000,
		position: revision === 12 ? position : null,
	};
}
const start = () => step(init(productId), { type: "START" });
const flat = () => step(step(start(), publish(10)), publish(11));
const open = () => step(flat(), publish(12));
const reserve = (slotAt = t) => ({
	...id,
	type: "RESERVE" as const,
	revision: 12,
	slotAt,
});
function book(slotAt = t, bid = 100, sz = "2") {
	const level = (p: number) => ({ px: String(p), sz, n: 1 });
	return {
		...reserve(slotAt),
		type: "BOOK" as const,
		sentAt: slotAt + 1,
		receivedAt: slotAt + 20,
		raw: {
			coin: "SOL",
			time: slotAt + 10,
			levels: [[level(bid)], [level(bid + 1)]],
		},
	};
}

describe("P2.1c V1 — flux ordonné par produit", () => {
	it("refuse identité, séquence, horloge et révision divergentes sans avancer le préfixe", () => {
		expect(init("DOGE-USD").status).toBe("failed");
		expect(step(init(productId), publish(10)).status).toBe("failed");
		const s = flat(),
			p = publish(12);
		for (const event of [
			publish(11),
			publish(13),
			{ ...p, sessionId: "LOCAL-STOP-OTHER" },
			{ ...p, productId: "XRP-USD" },
			{ ...p, closeAt: close + 1 },
			{ ...p, publishedAt: t + 1 },
			reserve(),
			{ type: "START" as const },
			{ type: "END" as const },
		]) {
			const rejected = step(s, event);
			expect(rejected).toMatchObject({ status: "failed", seq: 2 });
			expect(rejected.cloud).toBe(s.cloud);
		}
		expect(next(s)).toBeNull();
	});
	it("interdit un résultat sans réservation et toute deuxième lecture en vol", () => {
		const s = open(),
			pending = step(s, reserve());
		expect(step(s, book()).status).toBe("failed");
		expect(step(s, reserve(t + 5000)).status).toBe("failed");
		expect(pending).toMatchObject({
			status: "pending",
			seq: 4,
			cloud: { attempts: 1, sharedAttempts: 1 },
		});
		expect(next(pending)).toBeNull();
		for (const event of [
			reserve(),
			publish(13),
			book(t + 5000),
			{ ...book(), revision: 11 },
			{ ...book(), raw: {} },
			{ ...book(), receivedAt: t + 300000 },
		])
			expect(step(pending, event).status).toBe("failed");
	});
	it("partage la première trame, puis conserve les contacts distincts à +95 et +105 s", () => {
		let s = open();
		for (const [offset, bid] of [
			[0, 100],
			[5000, 97],
			[15000, 98],
		] as const) {
			const slot = t + offset;
			expect(next(s)).toBe(slot);
			s = step(step(s, reserve(slot)), book(slot, bid));
		}
		expect(s).toMatchObject({
			status: "ready",
			seq: 9,
			cloud: {
				attempts: 3,
				sharedAttempts: 2,
				relay: {
					fast: {
						samples: 2,
						misses: 0,
						contact: { requestAt: t + 5000, vwap: 97 },
					},
					slow: {
						samples: 2,
						misses: 0,
						contact: { requestAt: t + 15000, vwap: 98 },
					},
				},
			},
		});
		expect(next(s)).toBeNull();
		expect(step(s, reserve(t + 20000)).status).toBe("failed");
		const closed = step(s, publish(13));
		expect(closed.cloud.closed[0]?.fast).toEqual(s.cloud.relay.fast);
		const ended = step(closed, { type: "END" });
		expect(ended).toMatchObject({ status: "ended", seq: 10 });
		expect(ended.cloud).toBe(closed.cloud);
		expect(step(ended, reserve())).toBe(ended);
	});
	it("ne fabrique pas de prix en profondeur insuffisante", () => {
		const s = step(step(open(), reserve()), book(t, 98, "1"));
		for (const track of [s.cloud.relay.fast, s.cloud.relay.slow])
			expect(track.contact).toMatchObject({ requestAt: t, vwap: null });
		expect(next(s)).toBeNull();
		expect(s.cloud.attempts).toBe(1);
	});
	it("distingue trou, indisponibilité et trame périmée sans relire un créneau", () => {
		let s = step(open(), { ...reserve(), type: "MISS" });
		expect(s.cloud.attempts).toBe(0);
		const r = reserve(t + 5000);
		s = step(step(s, r), { ...r, type: "UNAVAILABLE" });
		const b = book(t + 10000, 98);
		s = step(step(s, reserve(b.slotAt)), {
			...b,
			raw: { ...b.raw, time: t - 1 },
		});
		expect(s.cloud).toMatchObject({
			attempts: 2,
			sharedAttempts: 0,
			relay: {
				fast: { misses: 3, samples: 0, contact: null },
				slow: { misses: 1 },
			},
		});
		expect(next(s)).toBe(t + 15000);
		expect(step(s, r).status).toBe("failed");
	});
	it("limite le témoin à 60 tentatives dont 20 partagées, priorité à la publication suivante", () => {
		let s = open();
		for (let i = 0; i < 60; i++) {
			const slot = t + i * 5000;
			expect(next(s)).toBe(slot);
			s = step(step(s, reserve(slot)), book(slot));
		}
		expect(next(s)).toBeNull();
		expect(step(s, reserve(t + 300000)).status).toBe("failed");
		const closed = step(s, publish(13));
		expect(closed.seq).toBe(124);
		expect(closed.cloud.closed[0]).toMatchObject({
			attempts: 60,
			sharedAttempts: 20,
			fast: { samples: 60, misses: 0 },
			slow: { samples: 20, misses: 0 },
		});
		expect(step(closed, publish(14)).status).toBe("failed");
	});
	it.each([
		["STOP", "STOPPED"],
		["RATE_LIMIT", "RATE_LIMIT"],
		["RECOVER", "LOST"],
	] as const)("arrête sur %s sans relance ni remboursement", (type, code) => {
		const s = step(step(open(), reserve()), { ...id, type, now: t + 50 });
		expect(s).toMatchObject({
			status: "halted",
			code,
			seq: 5,
			cloud: { attempts: 1, pending: null },
		});
		expect(step(s, book())).toBe(s);
		const reset = step(s, { type: "RESET" });
		expect(step(reset, { type: "START" }).code).toBe("SESSION_USED");
	});
	it("reprend sans réservation incertaine sans franchir la publication", () => {
		const s = step(open(), { ...id, type: "RECOVER", now: t + 1 });
		expect(s.cloud.attempts).toBe(0);
		expect(next(s)).toBe(t + 5000);
		expect(step(s, { ...id, type: "RECOVER", now: t + 300000 }).status).toBe(
			"failed",
		);
	});
});
