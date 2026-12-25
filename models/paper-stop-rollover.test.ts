import { describe, expect, it } from "vitest";
import {
	rolloverStep as batch,
	rolloverSource as source,
} from "./paper-stop-rollover.fixture.js";
import {
	initialStopRollover as init,
	resolveStopRollover as step,
} from "./paper-stop-rollover.js";

const both = source("both"),
	ready = step(init(), both);
const [request, verified, save] = batch(ready);
const advancing = step(ready, request),
	saving = step(advancing, verified),
	committed = step(saving, save);
const restore = {
	type: "RESTORE",
	id: "both",
	revision: 17,
	hash: save.hash,
} as const;
describe("P2.1r V1 — reprise du lot et fenêtres UTC", () => {
	it("admet quatre lots et termine les trois parcours courts uniquement après sauvegarde", () => {
		for (const id of ["control", "eth", "xrp", "both"] as const) {
			const s = step(init(), source(id));
			expect(s).toMatchObject({ status: "ready", id, revision: 16 });
			expect(s.pockets).toHaveLength(4);
			const after = batch(s).reduce(step, s);
			expect(after.status).toBe(id === "both" ? "ready" : "ended");
			expect(after.revision).toBe(17);
		}
	});
	it("ne transfère aucun droit entre shallow et xrp malgré la même empreinte", () => {
		const shallow = source("shallow"),
			xrp = source("xrp");
		expect(shallow.hash).toBe(xrp.hash);
		const blocked = step(init(), shallow);
		expect(blocked).toMatchObject({
			status: "halted",
			code: "INSUFFICIENT_DEPTH",
		});
		expect(step(blocked, xrp)).toBe(blocked);
		for (const e of [
			{ ...xrp, source: shallow.source },
			{ ...shallow, source: xrp.source },
			{
				...xrp,
				source: {
					...shallow.source,
					id: "xrp" as const,
					status: "ended" as const,
					code: "ENDED" as const,
				},
			},
		])
			expect(step(init(), e).code).toBe("INVALID_SOURCE");
	});
	it("rejette substitution, preuve incomplète et bilan désynchronisé", () => {
		expect(step(init(), { ...both, hash: source("eth").hash }).code).toBe(
			"INVALID_SOURCE",
		);
		for (const patch of [
			{ balances: [] },
			{ exits: [] },
			{ risk: null },
			{ totals: null },
			{ fills: [] },
			{ hash15: null },
			{ totals: { ...both.source.totals!, fees: 0 } },
		])
			expect(
				step(init(), { ...both, source: { ...both.source, ...patch } }).code,
			).toBe("INVALID_SOURCE");
	});
	it("garde la dernière tête complète et déduplique sans multiplier les réservations", () => {
		expect(step(ready, source("both"))).toBe(ready);
		expect(step(advancing, request)).toBe(advancing);
		expect(step(saving, structuredClone(verified))).toBe(saving);
		expect(step(committed, save)).toBe(committed);
		expect(step(committed, restore)).toBe(committed);
		expect(saving.revision).toBe(16);
		expect(saving.pockets).toBe(ready.pockets);
		expect(saving.hash).toBe(both.hash);
		expect(saving.pending?.hash).toBe(save.hash);
		expect(Object.isFrozen(saving.pending?.pockets[0])).toBe(true);
		expect(committed.pending).toBeNull();
	});
	it("refuse trou, parent étranger, empreinte recyclée ou créneau décalé", () => {
		for (const patch of [
			{ revision: 18 },
			{ closeAt: request.closeAt + 1 },
			{ parent: save.hash },
		]) {
			expect(step(ready, { ...request, ...patch }).code).toBe("INVALID_STEP");
			expect(step(advancing, { ...verified, ...patch }).code).toBe(
				"INVALID_STEP",
			);
		}
		for (const hash of ["bad", both.hash])
			expect(step(advancing, { ...verified, hash }).code).toBe("INVALID_STEP");
	});
	it("refuse tout accusé concurrent ou restauration partielle", () => {
		for (const patch of [
			{ hash: ready.hash! },
			{ revision: 16 },
			{ id: "eth" as const },
		])
			expect(step(committed, { ...restore, ...patch }).code).toBe(
				"INVALID_JOURNAL",
			);
		for (const s of [advancing, saving, { ...committed, pockets: [] }])
			expect(step(s, restore).code).toBe("INVALID_JOURNAL");
		expect(step(saving, { ...save, hash: both.hash }).code).toBe(
			"INVALID_JOURNAL",
		);
		expect(step(saving, { ...verified, hash: "d".repeat(64) }).code).toBe(
			"INVALID_JOURNAL",
		);
	});
	it("contrôle horloges, identités et valorisations des quatre poches", () => {
		const rows = verified.pockets;
		expect(step(advancing, { ...verified, pockets: rows.slice(1) }).code).toBe(
			"INVALID_STEP",
		);
		for (const patch of [
			{ productId: "XRP-USD" },
			{ revision: 16 },
			{ closeAt: request.closeAt + 1 },
			{ equity: Infinity },
			{ exposure: -1 },
		])
			expect(
				step(advancing, {
					...verified,
					pockets: [{ ...rows[0]!, ...patch }, ...rows.slice(1)],
				}).code,
			).toBe("INVALID_STEP");
	});
	it("refuse le changement de jour prématuré, le mauvais mark de minuit et la réouverture au pas suivant", () => {
		let s = ready;
		for (let r = 17; r <= 157; r++) {
			const [req, v, ack] = batch(s, r === 156 ? -5 : 0);
			const a = step(s, req);
			if (r >= 155) {
				const p = v.pockets[1]!;
				for (const patch of [
					{ utcDayStart: p.utcDayStart + 86_400_000 },
					{ openingEquity: p.openingEquity + 1 },
					{ dailyPnl: NaN },
					{ dailyPnl: p.dailyPnl + 0.01 },
					...(r >= 156 ? [{ openingEquity: p.equity, dailyPnl: 0 }] : []),
				])
					expect(
						step(a, {
							...v,
							pockets: v.pockets.map((row, i) =>
								i === 1 ? { ...row, ...patch } : row,
							),
						}).code,
					).toBe("INVALID_WINDOW");
			}
			s = step(step(a, v), ack);
		}
		expect(s.pockets[1]?.dailyPnl).toBe(-5);
	});
	it("ferme sur séquence illégale, FAIL et HALT sans publier un pas incomplet", () => {
		for (const bad of [
			step(init(), request),
			step(ready, verified),
			step(advancing, save),
			step(saving, { type: "FAIL" }),
		]) {
			expect(bad.status).toBe("failed");
			expect(step(bad, both)).toBe(bad);
		}
		const stop = step(saving, { type: "HALT" });
		expect(stop).toMatchObject({
			status: "halted",
			revision: 16,
			pending: null,
		});
		expect(step(stop, save)).toBe(stop);
	});
});
