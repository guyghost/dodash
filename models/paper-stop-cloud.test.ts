import { describe, expect, it } from "vitest";
import {
	initialPaperStopCloud as init,
	nextPaperStopCloudSlot as next,
	type PaperStopCloudState as State,
	resolvePaperStopCloud as step,
} from "./paper-stop-cloud.js";
import {
	initialPaperStopContinuity,
	type PaperStopContinuityPosition as Position,
	resolvePaperStopContinuity,
} from "./paper-stop-continuity.js";

const productId = "SOL-USD",
	sessionId = "LOCAL-STOP-SOL-USD";
const id = { productId, sessionId };
const t = Date.UTC(2026, 11, 22),
	d = 300000,
	end = t + 4 * d;
const long = { side: "LONG", stop: 99, quantity: 2, enteredAt: t } as const;
const idle = () => init(sessionId, productId);
function publish(i = 0, position: Position | null = long, delay = 0) {
	const closeAt = t + i * d;
	return {
		...id,
		type: "PUBLISH" as const,
		closeAt,
		publishedAt: closeAt + delay,
		revision: 12 + i,
		position,
	};
}
const start = () => step(idle(), publish());
const reserve = (slotAt: number, revision = 12) => ({
	...id,
	type: "RESERVE" as const,
	slotAt,
	revision,
});
function book(slotAt: number, revision = 12, bid = 100, size = "3") {
	const level = (p: number) => ({ px: String(p), sz: size, n: 1 });
	return {
		...reserve(slotAt, revision),
		type: "BOOK" as const,
		sentAt: slotAt + 1,
		receivedAt: slotAt + 50,
		raw: {
			coin: "SOL",
			time: slotAt + 10,
			levels: [[level(bid)], [level(bid + 1)]],
		},
	};
}
const pending = (state = start()) =>
	step(state, reserve(next(state)!, state.relay.revision));
const finish = (state: State) => step(state, { ...id, type: "END", now: end });

describe("P2.1a V1 — relais technique isolé", () => {
	it("conserve le premier contact à travers trois relais et ne change pas la limite historique", () => {
		const opening = publish(0, long, 1);
		let state = step(idle(), opening);
		expect(state.relay.endAt).toBe(end);
		expect(next(state)).toBe(t + 5000);
		const historical = resolvePaperStopContinuity(
			initialPaperStopContinuity(productId),
			opening,
		);
		expect(historical.endAt).toBe(t + 2 * d);
		const second = resolvePaperStopContinuity(historical, publish(1));
		expect(resolvePaperStopContinuity(second, publish(2)).status).toBe(
			"failed",
		);
		state = step(pending(state), book(t + 5000, 12, 99, "1"));
		const contact = state.relay.fast.contact;
		expect(contact).toMatchObject({ revision: 12, stop: 99, vwap: null });
		for (let i = 1; i <= 3; i++) {
			state = step(state, publish(i, { ...long, stop: 99 + i }));
			expect(state.relay.fast.contact).toBe(contact);
			expect(state.relay.endAt).toBe(end);
		}
		const hit = step(pending(state), book(t + 3 * d, 15, 101));
		expect(hit.relay.slow.contact).toMatchObject({
			revision: 15,
			stop: 102,
			vwap: 101,
			misses: 59,
		});
		expect(next(hit)).toBeNull();
		expect(step(hit, publish(4)).status).toBe("failed");
		const done = finish(hit);
		expect(done.status).toBe("ended");
		expect(done.relay.position?.stop).toBe(102);
		expect(step(done, { type: "RESET" })).toBe(done);
	});
	it("partage au maximum 240 réservations et 80 observations lentes, sans clé réutilisée", () => {
		let state = idle();
		const keys = new Set<string>();
		for (let i = 0; i < 4; i++) {
			state = step(state, publish(i));
			for (let j = 0; j < 60; j++) {
				const slot = t + i * d + j * 5000;
				expect(next(state)).toBe(slot);
				const attempt = pending(state);
				expect(attempt.status).toBe("pending");
				expect(next(attempt)).toBeNull();
				keys.add(attempt.pending!.key);
				state = step(attempt, book(slot, 12 + i));
			}
		}
		expect(keys.size).toBe(240);
		expect(finish(state)).toMatchObject({
			status: "ended",
			attempts: 240,
			sharedAttempts: 80,
			relay: {
				fast: { samples: 240, misses: 0 },
				slow: { samples: 80, misses: 0 },
			},
		});
	});
	it("distingue réservation, trou non payé et indisponibilité payée", () => {
		const skipped = step(start(), { ...reserve(t), type: "MISS" });
		expect(skipped.attempts).toBe(0);
		const attempt = pending(skipped);
		const result = step(attempt, { ...reserve(t + 5000), type: "UNAVAILABLE" });
		expect(result).toMatchObject({
			attempts: 1,
			sharedAttempts: 0,
			pending: null,
			relay: { fast: { misses: 2 }, slow: { misses: 1 } },
		});
		expect(next(result)).toBe(t + 10000);
		expect(step(result, book(t + 5000)).status).toBe("failed");
	});
	it("annule une réservation à égalité, ignore ses retours tardifs même pendant une autre lecture", () => {
		const first = publish(0, long, d - 1);
		const attempt = pending(step(idle(), first));
		expect(step(attempt, first)).toBe(attempt);
		const replacement = publish(1, { ...long, stop: 100 });
		const updated = step(attempt, replacement);
		expect(updated).toMatchObject({
			status: "watching",
			pending: null,
			attempts: 1,
			relay: { fast: { misses: 1 }, slow: { misses: 1 } },
		});
		expect(next(updated)).toBe(t + d + 5000);
		const current = pending(updated);
		expect(step(current, book(t + d, 12, 98))).toBe(current);
		expect(step(current, { ...reserve(t + d), type: "UNAVAILABLE" })).toBe(
			current,
		);
		expect(step(current, replacement)).toBe(current);
		expect(
			step(current, book(t + d + 5000, 13)).relay.fast.contact,
		).toMatchObject({ stop: 100, revision: 13 });
	});
	it("sépare le bilan de clôture et les tentatives de chaque position", () => {
		const first = step(pending(), book(t, 12, 98));
		const flat = step(first, publish(1, null));
		expect(flat.status).toBe("flat");
		expect(next(flat)).toBeNull();
		expect(flat.closed[0]).toMatchObject({
			position: long,
			attempts: 1,
			sharedAttempts: 1,
			fast: { contact: { vwap: 98 } },
		});
		const position = {
			...long,
			side: "SHORT" as const,
			stop: 101,
			enteredAt: t + 2 * d,
		};
		const opened = step(flat, publish(2, position));
		expect(opened.relay.fast.contact).toBeNull();
		const hit = step(pending(opened), book(t + 2 * d, 14));
		const closed = step(hit, publish(3, null));
		expect(closed.closed).toHaveLength(2);
		expect(closed.closed[0]).toBe(flat.closed[0]);
		expect(closed.closed[1]).toMatchObject({
			position,
			attempts: 1,
			sharedAttempts: 1,
			slow: { contact: { revision: 14, vwap: 101 } },
		});
		expect(finish(closed)).toMatchObject({ status: "ended", attempts: 2 });
	});
	it("compte un seul manque pour une révocation pendant la lecture", () => {
		const attempt = pending(step(idle(), publish(0, long, d - 1)));
		const revoked = step(attempt, publish(1, null));
		expect(revoked.closed[0]).toMatchObject({
			attempts: 1,
			fast: { misses: 1 },
			slow: { misses: 1 },
		});
		expect(step(revoked, book(t + d))).toBe(revoked);
		expect(step(revoked, reserve(t + d, 13)).status).toBe("failed");
	});
	it("arrête au deuxième passage de frontière sans publication, sans inventer des trous au-delà", () => {
		const first = start();
		for (const stopped of [
			finish(first),
			step(first, publish(2)),
			step(first, { ...id, type: "RECOVER", now: t + 2 * d }),
		]) {
			expect(stopped).toMatchObject({
				status: "halted",
				code: "MISSING_PUBLICATION",
				attempts: 0,
				relay: {
					missingPublication: true,
					fast: { misses: 120 },
					slow: { misses: 40 },
				},
			});
			expect(next(stopped)).toBeNull();
			expect(step(stopped, publish(1))).toBe(stopped);
		}
	});
	it("borne les manques d’un carnet reçu après deux frontières, sans rembourser la réservation", () => {
		const stopped = step(pending(), { ...book(t), receivedAt: t + 3 * d });
		expect(stopped).toMatchObject({
			status: "halted",
			code: "MISSING_PUBLICATION",
			pending: null,
			attempts: 1,
			sharedAttempts: 1,
			relay: { fast: { misses: 120 }, slow: { misses: 40 } },
		});
	});
	it("reprend un préfixe sans inventer de lecture, puis compte les derniers créneaux à END uniquement", () => {
		const restored = step(start(), { ...id, type: "RECOVER", now: t + 6000 });
		expect(restored).toMatchObject({
			attempts: 0,
			relay: { fast: { misses: 2 }, slow: { misses: 1 } },
		});
		expect(next(restored)).toBe(t + 10000);
		let state = restored;
		for (let i = 1; i < 4; i++) state = step(state, publish(i));
		expect(step(state, { ...id, type: "END", now: end - 1 }).status).toBe(
			"failed",
		);
		expect(finish(state)).toMatchObject({
			status: "ended",
			attempts: 0,
			relay: { fast: { misses: 240 }, slow: { misses: 80 } },
		});
	});
	it.each(["STOP", "RATE_LIMIT", "RECOVER"] as const)(
		"veto %s avec réservation incertaine sans remboursement ni réemploi",
		(type) => {
			const halted = step(pending(), { ...id, type, now: t + 1 });
			expect(halted).toMatchObject({
				status: "halted",
				attempts: 1,
				sharedAttempts: 1,
				pending: null,
				relay: { fast: { misses: 1 }, slow: { misses: 1 } },
			});
			expect(step(halted, book(t))).toBe(halted);
			const reset = step(halted, { type: "RESET" });
			expect(reset.status).toBe("idle");
			expect(step(reset, publish()).code).toBe("SESSION_USED");
		},
	);
	it("refuse les identités, révisions et séquences incompatibles, les doublons divergents et tout desserrement", () => {
		for (const session of [
			"LOCAL-STOP-",
			"LOCAL-STOP-../X",
			"prod",
			`LOCAL-STOP-${"X".repeat(54)}`,
		])
			expect(init(session, productId).status).toBe("failed");
		const state = start();
		for (const event of [
			book(t),
			reserve(t + 5000),
			reserve(t, 13),
			{ ...reserve(t), sessionId: "LOCAL-STOP-ABC" },
			{ ...reserve(t), productId: "XRP-USD" },
			publish(0, { ...long, stop: 100 }),
			publish(1, { ...long, quantity: 1 }),
			publish(1, { ...long, stop: 98 }),
		])
			expect(step(state, event).status).toBe("failed");
		const attempt = pending(state);
		for (const event of [
			reserve(t),
			{ ...reserve(t), type: "MISS" as const },
			book(t + 5000),
			book(t, 13),
			{ ...book(t), raw: {} },
			{ ...book(t), receivedAt: t - 1 },
		])
			expect(step(attempt, event).status).toBe("failed");
		expect(step({ ...state, attempts: 240 }, reserve(t)).code).toBe(
			"INVALID_BUDGET",
		);
	});
	it("un ancien carnet compte comme manque, une réponse lente interdit toute réservation rétroactive", () => {
		const frame = book(t, 12, 98);
		const stale = step(pending(), {
			...frame,
			raw: { ...frame.raw, time: t - 1 },
		});
		expect(stale).toMatchObject({
			status: "watching",
			attempts: 1,
			relay: { fast: { misses: 1, contact: null } },
		});
		const slow = step(pending(), { ...frame, receivedAt: t + 6000 });
		expect(next(slow)).toBe(t + 10000);
		expect(step(slow, reserve(t + 5000)).status).toBe("failed");
		expect(step(slow, { ...id, type: "STOP", now: t + 5999 }).status).toBe(
			"failed",
		);
	});
});
