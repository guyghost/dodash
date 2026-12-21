import { describe, expect, it } from "vitest";
import {
	ABC_EXPERIMENT as grid,
	ABC_EXPERIMENT_LOCAL_ID as runId,
} from "./paper-abc-experiment.calendar.js";
import type {
	ParityRow,
	ParitySettlement,
} from "./paper-replay-parity.types.js";
import {
	initialPaperStopBridge as init,
	nextPaperStopBridgeSlot as next,
	type PaperStopBridgeEvent,
	resolvePaperStopBridge as step,
} from "./paper-stop-bridge.js";

const productId = "BTC-USD",
	arm = "C";
const idle = () => init(productId);
const at = (revision: number) => grid.startAt + revision * grid.intervalMs;
type Publication = Extract<PaperStopBridgeEvent, { type: "PUBLISH" }>;
function publish(
	revision: number,
	changes: Partial<ParityRow> = {},
): Publication {
	const closeAt = at(revision);
	const row: ParityRow = {
		productId,
		closeAt,
		settlements: [],
		signals: [],
		order: null,
		admission: "NO_ACTION",
		rejection: null,
		reservation: 0,
		dueAt: null,
		cash: 10000,
		positionQuantity: 0,
		averagePrice: 0,
		equity: 10000,
		realizedPnl: 0,
		dailyPnl: 0,
		lastTradeAt: null,
		protection: null,
		grossExposure: null,
		...changes,
	};
	return {
		type: "PUBLISH",
		runId,
		arm,
		revision,
		row,
		close: 103,
		publishedAt: closeAt + 1000,
	};
}
function fill(revision: number, exit = false): ParitySettlement {
	return {
		clientOrderId: `fill-${revision}`,
		parentClose: at(revision),
		outcome: "FILLED",
		reason: null,
		executedAt: at(revision) + Number(exit),
		referencePrice: 100,
		price: exit ? 97 : 100,
		quantity: 2,
		fee: exit ? 0.087 : 0.02,
		protection: null,
	};
}
function open(
	revision = 1,
	short = false,
	entered = revision,
	stop = short ? 101 : 99,
) {
	const averagePrice = short ? 99.99 : 100.01,
		enteredAt = at(entered);
	const protection = {
		side: short ? ("SHORT" as const) : ("LONG" as const),
		averagePrice,
		enteredAt,
		extremePrice: averagePrice,
		stopLossPrice: stop,
		takeProfitPrice: short ? 95 : 105,
	};
	return publish(revision, {
		positionQuantity: short ? -2 : 2,
		averagePrice,
		protection,
		lastTradeAt: enteredAt,
		settlements:
			entered === revision ? [{ ...fill(revision), protection }] : [],
	});
}
function exit(revision: number) {
	return publish(revision, {
		settlements: [fill(revision, true)],
		lastTradeAt: at(revision) + 1,
	});
}
function book(revision: number, offset: number, bid = 98, sz = "3") {
	const slotAt = at(revision) + offset;
	const level = (price: number) => ({ px: String(price), sz, n: 1 });
	return {
		type: "BOOK" as const,
		runId,
		arm,
		revision,
		productId,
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

describe("V1 — projection du bras C sans exécution", () => {
	it("reste à plat pour une réservation, puis accepte le règlement et une nouvelle entrée après la clôture", () => {
		const flat = step(
			idle(),
			publish(1, {
				order: {
					clientOrderId: "fill-2",
					type: "LIMIT",
					side: "BUY",
					quantity: 2,
					limitPrice: 100,
				},
				admission: "APPROVED",
				dueAt: at(2),
				reservation: 200,
			}),
		);
		expect(flat.status).toBe("flat");
		expect(next(flat)).toBeNull();
		const entry = open(2);
		entry.row.settlements[0]!.parentClose = at(1);
		const opened = step(flat, entry);
		expect(opened.position).toMatchObject({
			side: "LONG",
			entryPrice: 100,
			entryFee: 0.02,
			quantity: 2,
			stop: 99,
		});
		expect(next(opened)).toBe(at(2) + 5000);
		const closed = step(opened, exit(3));
		expect(closed.status).toBe("flat");
		expect(next(closed)).toBeNull();
		expect(closed.summary?.fast).toMatchObject({
			samples: 0,
			misses: 59,
			complete: false,
			netDelta: null,
		});
		expect(closed.summary?.slow.misses).toBe(19);
		expect(step(closed, exit(3))).toBe(closed);
		expect(step(closed, open(4, true))).toMatchObject({
			status: "open",
			summary: null,
			position: {
				entryId: "fill-4",
				side: "SHORT",
				fast: { misses: 0, contact: null },
			},
		});
	});
	it.each([false, true])(
		"prix brut, premier contact, deux stops successifs, sortie réelle et frais (SHORT=%s)",
		(short) => {
			const first = step(idle(), open(1, short));
			const fast = step(first, book(1, 5000, short ? 101 : 98));
			expect(first.position?.fast.contact).toBeNull();
			expect(next(fast)).toBe(at(1) + 15000);
			const contact = fast.position!.fast.contact!;
			expect(contact).toMatchObject({
				stop: short ? 101 : 99,
				revision: 1,
				vwap: short ? 102 : 98,
			});
			expect(step(fast, open(1, short))).toBe(fast);
			const updated = step(fast, open(2, short, 1, 100));
			expect(updated.position?.fast.observer).toBeNull();
			expect(updated.position?.slow.misses).toBe(19);
			expect(next(updated)).toBe(at(2) + 15000);
			const both = step(updated, book(2, 15000, short ? 99 : 100));
			expect(next(both)).toBeNull();
			const summary = step(both, exit(3)).summary!;
			const signed = short ? -2 : 2;
			expect(summary.paperNet).toBeCloseTo(
				signed * (97 - 100) - 0.02 - 0.087,
				12,
			);
			expect(summary.fast.contact).toBe(contact);
			expect(summary.fast.netDelta).toBeCloseTo(
				signed * (contact.vwap! - 97) + 0.087 - 2 * contact.vwap! * 0.0006,
				12,
			);
			expect(summary.slow.contact).toMatchObject({
				revision: 2,
				stop: 100,
				vwap: 100,
			});
			expect(summary.slow.complete).toBe(false);
			expect(summary.slow.netDelta).toBeCloseTo(signed * 3 + 0.087 - 0.12, 12);
		},
	);
	it("partage le créneau commun après un trou, sans remplacer un contact trop peu profond", () => {
		let state = step(idle(), open());
		state = step(state, { ...book(1, 5000), type: "MISS" });
		state = step(state, book(1, 10000, 98, "1"));
		state = step(state, book(1, 15000));
		const passive = exit(2);
		passive.row.lastTradeAt = at(2);
		passive.row.settlements[0]!.executedAt = at(2);
		passive.row.settlements[0]!.parentClose = at(1);
		const summary = step(state, passive).summary!;
		expect(summary.fast).toMatchObject({
			samples: 1,
			misses: 1,
			contact: { requestAt: at(1) + 10000, vwap: null },
			complete: false,
			netDelta: null,
		});
		expect(summary.slow).toMatchObject({
			samples: 1,
			misses: 0,
			contact: { vwap: 98 },
			complete: true,
		});
		expect(summary.slow.netDelta).not.toBeNull();
	});
	it("ne chiffre jamais une observation dont la publication manque et conserve le registre paper", () => {
		const archive = step(idle(), { ...open(), publishedAt: null });
		expect(next(archive)).toBeNull();
		expect(step(archive, book(1, 5000)).status).toBe("failed");
		const held = step(archive, open(2, false, 1));
		const contact = step(held, book(2, 5000));
		expect(step(contact, exit(3)).summary).toMatchObject({
			missingPublication: true,
			fast: { contact: { vwap: 98 }, netDelta: null, complete: false },
		});
		expect(
			step(archive, { ...exit(2), publishedAt: null }).summary?.paperNet,
		).toBeCloseTo(-6.107, 12);
	});
	it("refuse le carnet concurrent, hors grille, antérieur ou étranger", () => {
		const opened = step(idle(), open());
		const sample = book(1, 5000);
		for (const event of [
			{ ...sample, arm: "B" },
			{ ...sample, productId: "ETH-USD" },
			{ ...sample, runId: grid.runId },
			{ ...sample, revision: 2 },
			book(1, 0),
			book(1, 10000),
			{ ...sample, sentAt: sample.slotAt + 501 },
			{ ...sample, raw: { ...sample.raw, coin: "SOL" } },
		])
			expect(step(opened, event).status).toBe("failed");
		expect(step(step(opened, open(2, false, 1)), sample).status).toBe("failed");
		const aligned = step(idle(), { ...open(), publishedAt: at(1) + 5000 });
		expect(
			step(aligned, {
				...sample,
				raw: { ...sample.raw, time: sample.slotAt - 1 },
			}).status,
		).toBe("failed");
	});
	it("contrôle la grille, le doublon intégral, la régression et les identités", () => {
		for (const id of grid.products) expect(init(id).status).toBe("flat");
		expect(init("LTC-USD").status).toBe("failed");
		const first = open();
		for (const e of [
			{ ...first, runId: grid.runId },
			{ ...first, arm: "A" },
			open(2),
			publish(0),
			publish(1, { productId: "SOL-USD" }),
			publish(1, { closeAt: at(1) + 1 }),
			{ ...first, publishedAt: at(2) },
			{ ...first, publishedAt: at(1) - 1 },
			{ ...first, close: Infinity },
		])
			expect(step(idle(), e).status).toBe("failed");
		const opened = step(idle(), first);
		expect(step(opened, structuredClone(first))).toBe(opened);
		first.row.cash++;
		expect(step(opened, first).status).toBe("failed");
		expect(step(step(opened, open(2, false, 1)), open()).status).toBe("failed");
	});
	it.each([false, true])(
		"rapproche le prix moyen net et la protection initiale sans figer le stop (SHORT=%s)",
		(short) => {
			const e = open(1, short);
			const s = e.row.settlements[0]!;
			const anchor = { ...s.protection!, stopLossPrice: short ? 102 : 98 };
			s.protection = anchor;
			expect(step(idle(), e).status).toBe("open");
			for (const patch of [
				{ enteredAt: at(1) + 1 },
				{ side: short ? ("LONG" as const) : ("SHORT" as const) },
				{ averagePrice: short ? 100 : 99 },
			]) {
				s.protection = { ...anchor, ...patch };
				expect(step(idle(), e).status).toBe("failed");
			}
			s.protection = null;
			s.fee = 0.03;
			expect(step(idle(), e).status).toBe("failed");
			s.fee = 0.02;
			s.price = 100 + Number.EPSILON * 100;
			expect(step(idle(), e).status).toBe("open");
			const close = exit(2);
			close.row.settlements[0]!.protection = anchor;
			expect(step(step(idle(), e), close).status).toBe("failed");
		},
	);
	it("refuse les règlements absents, multiples, partiels, non finis ou incohérents", () => {
		const f = fill(1);
		for (const settlements of [
			[],
			[f, f],
			...[
				{ quantity: 1 },
				{ price: 0 },
				{ fee: -1 },
				{ clientOrderId: "" },
				{ price: NaN },
				{ price: Number.MAX_VALUE },
				{ executedAt: at(1) + 2 },
			].map((change) => [{ ...f, ...change }]),
		]) {
			const entry = open();
			entry.row.settlements = settlements;
			expect(step(idle(), entry).status).toBe("failed");
		}
		const p = step(idle(), open());
		for (const patch of [
			{ quantity: 1 },
			{ fee: -1 },
			{ clientOrderId: "fill-1" },
			{ executedAt: at(2) + 2 },
			{ price: Number.MAX_VALUE },
		]) {
			const close = exit(2);
			close.row.settlements = [{ ...fill(2, true), ...patch }];
			expect(step(p, close).status).toBe("failed");
		}
		expect(step(p, publish(2)).status).toBe("failed");
	});
	it.each([false, true])(
		"interdit de changer de sens, taille, ancre ou desserrer le stop (SHORT=%s)",
		(short) => {
			const p = step(idle(), open(1, short));
			for (const event of [
				open(2, !short, 1),
				open(2, short, 1, short ? 102 : 98),
				open(2, short),
			])
				expect(step(p, event).status).toBe("failed");
			for (const patch of [
				{ positionQuantity: short ? -1 : 1 },
				{ averagePrice: 99 },
				{ lastTradeAt: at(2) },
				{ protection: null },
			]) {
				const held = open(2, short, 1);
				Object.assign(held.row, patch);
				expect(step(p, held).status).toBe("failed");
			}
		},
	);
	it("partage strictement les livres tous les 15 s et clôt une fenêtre complète sans contact", () => {
		let state = step(idle(), { ...open(), publishedAt: at(1) });
		for (let i = 0; i < 60; i++) {
			expect(next(state)).toBe(at(1) + i * 5000);
			state = step(state, book(1, i * 5000, 100));
			expect(state.position?.slow.samples).toBe(Math.floor(i / 3) + 1);
		}
		expect(next(state)).toBeNull();
		const summary = step(state, exit(2)).summary!;
		expect(summary.fast).toEqual({
			contact: null,
			misses: 0,
			samples: 60,
			complete: true,
			netDelta: null,
		});
		expect(summary.slow).toEqual({
			contact: null,
			misses: 0,
			samples: 20,
			complete: true,
			netDelta: null,
		});
	});
	it("HALT et échec restent stables sans RESET", () => {
		const p = step(idle(), open());
		for (const state of [step(p, { type: "HALT" }), step(p, exit(3))]) {
			expect(next(state)).toBeNull();
			expect(step(state, book(1, 5000))).toBe(state);
			expect(step(state, exit(2))).toBe(state);
			expect(step(state, { type: "RESET" })).toEqual(idle());
		}
	});
});
