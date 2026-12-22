import { describe, expect, it } from "vitest";
import { buildAutonomyPlan } from "./paper-stop-autonomy-plan.js";
import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import {
	resolvePublishedStopAt as lookup,
	resolvePaperStopPublication as resolve,
} from "./paper-stop-publication.js";

// 722 créneaux partagés et 726 rapides, sans prix ni accès à la trace réelle.
function slot(productId: string, offset: number) {
	const slotAt = grid.firstDueAt + offset;
	return {
		productId,
		slotAt,
		revision: 1 + Math.floor(offset / grid.intervalMs),
		shared: offset % 15000 === 0,
	};
}
const plan = buildAutonomyPlan(
	Array.from({ length: 722 }, (_, i) => [
		slot("BTC-USD", i * 15000 + 5000),
		slot("ETH-USD", i * 15000 + 15000),
		...(i < 4 ? [slot("SOL-USD", i * 15000 + 10000)] : []),
	]).flat(),
);
const missing = plan.findIndex((a) => a.kind === "L2");
const results = plan
	.map((a, index) => ({
		index,
		now:
			index === missing
				? a.slotAt + 2000
				: a.kind === "CANDLE"
					? a.slotAt + (a.productId === "ETH-USD" ? 3000 : 1000)
					: a.sendAt + 75,
		outcome: index === missing ? ("UNAVAILABLE" as const) : ("OK" as const),
	}))
	.sort((a, b) => a.now - b.now || a.index - b.index);
const close = (revision: number) => grid.startAt + revision * grid.intervalMs;
const long: Position = {
	side: "LONG",
	enteredAt: close(2),
	stop: 98,
	quantity: 1,
};
const short: Position = {
	side: "SHORT",
	enteredAt: close(2) + 1,
	stop: 102,
	quantity: 2,
};
const measure = (revision: number) => ({
	revision,
	indicatorsMs: 2.25,
	portfolioMs: 0.5,
	parityMs: 0.5,
});
function fixture() {
	const rows = Array.from({ length: 288 }, (_, i) => {
		const positions: Record<string, Position | null> = Object.fromEntries(
			grid.products.map((id) => [id, null]),
		);
		return { revision: i + 1, closeAt: close(i + 1), positions };
	});
	rows[1]!.positions["BTC-USD"] = long;
	rows[1]!.positions["ETH-USD"] = short;
	rows[2]!.positions["BTC-USD"] = { ...long, stop: 99 };
	rows[2]!.positions["ETH-USD"] = { ...short, stop: 101 };
	rows[286]!.positions["BTC-USD"] = { ...long, enteredAt: close(287) };
	return {
		plan,
		results,
		rows,
		measurements: [2, 3, 4, 287, 288].map(measure),
	};
}
function valid() {
	const result = resolve(fixture());
	if (!result.ok) throw Error(result.code);
	return result.calendar;
}
const publication = (revision: number) => close(revision) + 63004;

describe("P2.1h V1 — publication causale de C", () => {
	it("attend la dernière des quatre réponses, arrondit une seule fois après parité et ignore les cycles à plat", () => {
		const input = fixture(),
			result = resolve(input);
		if (!result.ok) throw Error(result.code);
		expect(result.calendar).toHaveLength(288);
		for (const row of result.calendar) {
			expect(row.readyAt).toBe(close(row.revision) + 63000);
			expect(row.publishedAt).toBe(
				[2, 3, 4, 287, 288].includes(row.revision)
					? publication(row.revision)
					: null,
			);
		}
		input.rows[1]!.positions["BTC-USD"] = null;
		expect(result.calendar[1]!.positions["BTC-USD"]).toEqual(long);
		expect(Object.isFrozen(result.calendar[1]!.positions["BTC-USD"])).toBe(
			true,
		);
	});
	it("refuse plan incomplet, doublon produit, horloge régressive, résultats répétés ou absents et échec bougie même à plat", () => {
		const input = fixture();
		expect(resolve({ ...input, plan: plan.slice(1) })).toEqual({
			ok: false,
			code: "INVALID_PLAN",
		});
		expect(resolve({ ...input, plan: [plan[1]!, ...plan.slice(1)] }).ok).toBe(
			false,
		);
		const first = results[0]!;
		for (const malformed of [
			results.slice(1),
			[first, ...results.slice(0, -1)],
			[results[1]!, first, ...results.slice(2)],
			...[
				{ outcome: "UNAVAILABLE" as const },
				{ index: -1 },
				{ index: 2600 },
				{ now: NaN },
				{ now: plan[first.index]!.sendAt - 1 },
				{ now: first.now + 0.5 },
			].map((patch) => [{ ...first, ...patch }, ...results.slice(1)]),
		])
			expect(resolve({ ...input, results: malformed })).toEqual({
				ok: false,
				code: "INVALID_RESULTS",
			});
	});
	it("contrôle le délai de chaque résultat bougie et L2 aux bornes incluses", () => {
		for (const index of [0, missing]) {
			const a = plan[index]!,
				deadline = a.kind === "CANDLE" ? a.sendAt + 30000 : a.slotAt + 2000;
			for (const delay of [0, 1]) {
				const patched = results
					.map((r) => (r.index === index ? { ...r, now: deadline + delay } : r))
					.sort((a, b) => a.now - b.now || a.index - b.index);
				expect(resolve({ ...fixture(), results: patched }).ok).toBe(
					delay === 0,
				);
			}
		}
	});
	it("exige les trois phases positives pour chaque ouverture, renouvellement et révocation, dans l’ordre exact", () => {
		const input = fixture(),
			[a, b, ...rest] = input.measurements;
		for (const measurements of [
			[b!, a!, ...rest],
			[a!, a!, ...rest],
			input.measurements.slice(0, -1),
			[...input.measurements, measure(289)],
			[measure(1), ...input.measurements],
			...[
				{ indicatorsMs: 0 },
				{ portfolioMs: -0.001 },
				{ parityMs: NaN },
				{ parityMs: Infinity },
			].map((patch) => [{ ...a!, ...patch }, b!, ...rest]),
		])
			expect(resolve({ ...input, measurements })).toEqual({
				ok: false,
				code: "INVALID_MEASUREMENT",
			});
	});
	it("refuse la publication dès l’échéance suivante, y compris au dernier pas", () => {
		for (const i of [0, 4])
			for (const amount of [296999, 296999.1, 297000]) {
				const input = fixture();
				input.measurements[i]!.indicatorsMs = amount - 1;
				expect(resolve(input).ok).toBe(amount === 296999);
			}
	});
	it("rejette identité, temps, quantité et desserrement des deux sens, sans calendrier partiel", () => {
		const input = fixture();
		expect(resolve({ ...input, rows: input.rows.slice(1) }).ok).toBe(false);
		for (const patch of [
			{ closeAt: close(1) + 1 },
			{ revision: 2 },
			{ positions: {} },
		]) {
			const bad = fixture();
			Object.assign(bad.rows[0]!, patch);
			expect(resolve(bad).ok).toBe(false);
		}
		for (const [id, p] of [
			["BTC-USD", { ...long, stop: 97 }],
			["ETH-USD", { ...short, stop: 103 }],
			["BTC-USD", { ...long, quantity: 2 }],
			["BTC-USD", { ...long, stop: Infinity }],
			["BTC-USD", { ...long, enteredAt: close(3) }],
		] as const) {
			const bad = fixture();
			bad.rows[2]!.positions[id] = p;
			expect(resolve(bad)).toEqual({ ok: false, code: "INVALID_POSITION" });
		}
	});
	it("applique la publication à égalité, jamais à la date du règlement, et conserve l’identité de départ en vol", () => {
		const calendar = valid();
		for (const [productId, p, stop] of [
			["BTC-USD", long, 99],
			["ETH-USD", short, 101],
		] as const) {
			const at = (sendAt: number, receivedAt: number | null = sendAt) =>
				lookup({ calendar, productId, sendAt, receivedAt });
			const open = publication(2),
				renew = publication(3),
				revoke = publication(4);
			expect(at(open - 1, open)).toEqual({
				code: "FLAT",
				revision: null,
				position: null,
			});
			expect(at(open)).toEqual({ code: "ACTIVE", revision: 2, position: p });
			expect(at(renew - 1)).toEqual({
				code: "ACTIVE",
				revision: 2,
				position: p,
			});
			for (const t of [renew, renew + 1, null])
				expect(at(renew - 1, t)).toEqual({
					code: "DISCARD",
					revision: 2,
					position: p,
				});
			expect(at(renew)).toEqual({
				code: "ACTIVE",
				revision: 3,
				position: { ...p, stop },
			});
			expect(at(close(4) + 1).code).toBe("ACTIVE");
			expect(at(revoke - 1, revoke)).toEqual({
				code: "DISCARD",
				revision: 3,
				position: { ...p, stop },
			});
			expect(at(revoke)).toEqual({ code: "FLAT", revision: 4, position: null });
			expect(at(close(9))).toEqual({
				code: "FLAT",
				revision: 4,
				position: null,
			});
		}
	});
	it("rejette les séquences et horloges invalides et censure à minuit exclusif", () => {
		const calendar = valid(),
			sendAt = grid.endAt - 1;
		const input = {
			calendar,
			productId: "BTC-USD",
			sendAt,
			receivedAt: sendAt,
		};
		expect(lookup(input).code).toBe("ACTIVE");
		expect(lookup({ ...input, receivedAt: grid.endAt }).code).toBe("DISCARD");
		expect(lookup({ ...input, sendAt: grid.endAt, receivedAt: null })).toEqual({
			code: "CLOSED",
			revision: null,
			position: null,
		});
		for (const patch of [
			{ sendAt: -1 },
			{ receivedAt: sendAt - 1 },
			{ sendAt: NaN },
			{ receivedAt: sendAt + 0.25 },
		])
			expect(lookup({ ...input, ...patch }).code).toBe("INVALID_TIME");
		for (const patch of [
			{ calendar: calendar.slice(1) },
			{ calendar: [...calendar].reverse() },
			{ productId: "BTC" },
			{
				calendar: [
					{ ...calendar[0]!, publishedAt: publication(1) },
					...calendar.slice(1),
				],
			},
		])
			expect(lookup({ ...input, ...patch }).code).toBe("INVALID_SEQUENCE");
	});
});
