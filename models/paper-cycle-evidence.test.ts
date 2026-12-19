import { describe, expect, it } from "vitest";
import {
	type PaperCycleEvidence,
	type PaperEvidenceRow,
	projectPaperAuditExport as project,
	reducePaperCycleEvidence as reduce,
} from "./paper-cycle-evidence.js";
import {
	comparePaperExecution,
	summarizePaperDeployments,
} from "./paper-execution-audit.js";

const a = { version: "12345678-1234-4123-8123-123456789abc", sha: null };
const b = { version: "22345678-1234-4123-8123-123456789abc", sha: null };
const start = reduce(null, {
	type: "CYCLE_STARTED",
	origin: {
		agent: "paper",
		session: "s",
		productId: "BTC-USD",
		cycleId: "c",
		at: 11,
		author: a,
		configuration: "cfg",
		convention: "IMMEDIATE",
		history: "TRUNCATED",
	},
});
const decision = {
	author: a,
	decisionClose: 10,
	intervalMs: 5,
	positionBefore: 0,
	priorStop: null,
	feeBps: 6,
	slippageBps: 2,
	makerFeeBps: 1,
	order: {
		clientOrderId: "x",
		quantity: 1,
		side: "BUY" as const,
		type: "LIMIT" as const,
		limitPrice: 100,
	},
};
const pending = reduce(start, { type: "DECISION_RECORDED", decision });
const fill = {
	author: a,
	clientOrderId: "x",
	exchangeOrderId: "e",
	fillId: "f",
	executedAt: 11,
	price: 100,
	fee: 0.01,
	quantity: 1,
	positionAfter: 1,
	realizedPnl: null,
};
const executed = reduce(pending, { type: "FILL_RECORDED", fill });
const completion = { author: b, outcome: "ORDER_CONFIRMED", completedAt: 12 };
const sealed = reduce(executed, { type: "CYCLE_COMPLETED", completion });
const candle = {
	observationId: "obs",
	productId: "BTC-USD",
	start: 10,
	intervalMs: 5,
	open: 100,
	high: 102,
	low: 99,
	close: 100,
};
const row = (
	evidence: PaperCycleEvidence | null,
	candles: PaperEvidenceRow["candles"] = [],
): PaperEvidenceRow => ({ cycleId: "c", evidence, pruned: false, candles });

describe("Registre paper", () => {
	it("C4 relivraison, contradiction et conservation de la preuve initiale", () => {
		expect(reduce(sealed, { type: "FILL_RECORDED", fill })).toBe(sealed);
		expect(reduce(sealed, { type: "CYCLE_COMPLETED", completion })).toBe(
			sealed,
		);
		expect(reduce(pending, { type: "DECISION_RECORDED", decision })).toBe(
			pending,
		);
		const conflict = reduce(sealed, {
			type: "FILL_RECORDED",
			fill: { ...fill, price: 99 },
		});
		expect(conflict).toMatchObject({ state: "conflict", fill });
		expect(reduce(conflict, { type: "CYCLE_COMPLETED", completion })).toBe(
			conflict,
		);
		expect(reduce(start, { type: "FILL_RECORDED", fill }).state).toBe(
			"conflict",
		);
		expect(reduce(pending, { type: "CYCLE_COMPLETED", completion }).state).toBe(
			"conflict",
		);
		expect(project([row(conflict)], 20).cycles).toEqual([]);
	});
	it("C5 simple clôture sous B après exécution sous A : A, même sans SHA", () => {
		const output = project([row(sealed)], 20);
		expect(output.versions.map((v) => v.version)).toEqual([a.version]);
		expect(summarizePaperDeployments(output)).toMatchObject({
			coverage: { confirmed: 1, attributed: 1 },
			segments: [{ status: "PARTIAL", version: a.version }],
		});
		expect(output.executions.map(comparePaperExecution)).toMatchObject([
			{ timing: "EARLY_CONFIRMATION", reason: "MISSING_EXECUTION_CANDLE" },
		]);
	});
	it("C5 attribution partagée, inconnue ou configuration manquante", () => {
		const split = project(
			[row({ ...sealed, fill: { ...fill, author: b } })],
			20,
		);
		expect(summarizePaperDeployments(split).segments[0]?.version).toBe(
			"VERSION_CONFLICT",
		);
		const missing = project(
			[
				row({
					...sealed,
					origin: {
						...sealed.origin,
						configuration: null,
						author: { version: null, sha: "deadbee" },
					},
				}),
			],
			20,
		);
		expect(missing.diagnostics.map((d) => d.code)).toContain(
			"MISSING_CONFIGURATION",
		);
		expect(summarizePaperDeployments(missing).segments[0]?.version).toBe(
			"UNKNOWN_VERSION",
		);
	});
	it("C5 pas de fill terminal anticipé, anciennes lignes et purge signalées", () => {
		for (const e of [start, pending, executed, sealed])
			expect(project([row(e)], 11).cycles).toEqual([]);
		const out = project([row(null), { ...row(sealed), pruned: true }], 20);
		expect(out.diagnostics.map((d) => d.code)).toEqual([
			"LEGACY_CYCLE",
			"PRUNED",
			"TRUNCATED",
		]);
	});
	it("C5 bougie à échéance, relivraison identique ou ambiguë", () => {
		const check = (candles: PaperEvidenceRow["candles"], asOf = 15) =>
			project([row(sealed, candles)], asOf).executions.map(
				comparePaperExecution,
			)[0];
		expect(check([candle], 14)?.status).toBe("PENDING");
		expect(check([candle, candle])?.contact).toBe(true);
		expect(check([candle, { ...candle, high: 103 }])?.reason).toBe(
			"INVALID_EXECUTION_CANDLE",
		);
		expect(check([candle, { ...candle, observationId: "other" }])?.reason).toBe(
			"INVALID_EXECUTION_CANDLE",
		);
	});
	it("C3 cycle NO_ACTION et refus sans fill", () => {
		for (const outcome of ["NO_ACTION", "RISK_REJECTED", "ORDER_REJECTED"]) {
			const noFill = reduce(
				outcome === "NO_ACTION"
					? reduce(start, {
							type: "DECISION_RECORDED",
							decision: { ...decision, order: null },
						})
					: pending,
				{ type: "CYCLE_COMPLETED", completion: { ...completion, outcome } },
			);
			const output = project([row(noFill)], 20);
			expect(output.cycles[0]?.fill).toBeNull();
			expect(output.executions).toEqual([]);
			expect(output.versions[0]?.version).toBe(a.version);
		}
	});
});

describe("PR5 — règlement différé", () => {
	const intended: PaperCycleEvidence = {
		...pending,
		origin: { ...start.origin, convention: "NEXT_PRIMARY_CLOSE" },
	};
	const admission = {
		session: "s",
		cycleId: "c",
		decisionId: "d",
		order: {
			...decision.order,
			productId: "BTC-USD",
			decisionClose: 10,
			intervalMs: 5,
			priorStop: null,
		},
		portfolio: { cash: 200, positionQuantity: 0, averagePrice: 0 },
		mark: 100,
		makerFeeBps: 1,
		feeBps: 6,
		slippageBps: 2,
		approved: true,
		canTrade: true,
		availableExposure: 200,
		pending: false,
		allowShort: false,
	};
	const event = {
		type: "LIMIT_ACCEPTED" as const,
		admission,
		author: a,
		acceptedAt: 12,
	};
	const accepted = reduce(intended, event);
	const settlement = {
		author: b,
		candle,
		effectiveAt: 15,
		revision: 3,
		reason: null,
	};
	const confirmed = {
		type: "LIMIT_SETTLED" as const,
		settlement,
		completion: { ...completion, completedAt: 19 },
		fill: { ...fill, author: b, executedAt: 15 },
	};
	const settled = reduce(accepted, confirmed);
	it("n'exporte pas un refus ; ne dévoile pas la bougie, l'auteur ou le fill avant commit", () => {
		const refused = reduce(intended, {
			type: "CYCLE_COMPLETED",
			completion: { ...completion, outcome: "ORDER_REJECTED" },
		});
		expect(project([row(refused)], 20).executions).toEqual([]);
		expect(project([row(settled)], 11).executions).toEqual([]);
		for (const e of [accepted, settled]) {
			for (const cut of [14, 15, 18]) {
				const out = project([row(e)], cut);
				expect(out.executions).toMatchObject([{ observed: null, candles: [] }]);
				expect(out.executions.map(comparePaperExecution)[0]?.status).toBe(
					cut < 15 ? "PENDING" : "INCOMPLETE",
				);
				expect(out.versions).toEqual([]);
				expect(out.cycles).toEqual([]);
			}
		}
		const result = project([row(settled, [candle])], 19);
		expect(result.versions.map((v) => v.version)).toEqual([
			a.version,
			b.version,
		]);
		expect(result.diagnostics.map((d) => d.code)).toContain("VERSION_CONFLICT");
		expect(result.executions.map(comparePaperExecution)).toMatchObject([
			{ status: "MATCH" },
		]);
		expect(result.cycles[0]?.fill).toMatchObject({
			revision: 3,
			executedAt: 15,
		});
	});
	it("relivraison neutre, règlement ou identité contradictoire isolés", () => {
		expect(reduce(settled, event)).toBe(settled);
		expect(reduce(settled, confirmed)).toBe(settled);
		expect(
			reduce(settled, {
				...confirmed,
				settlement: { ...settlement, revision: 4 },
			}),
		).toMatchObject({ state: "conflict", settlement });
		expect(
			reduce(intended, {
				...event,
				admission: { ...admission, session: "other" },
			}).state,
		).toBe("conflict");
		expect(
			reduce(accepted, {
				...confirmed,
				fill: { ...confirmed.fill, executedAt: 11 },
			}).state,
		).toBe("conflict");
	});
	it("expiration sans frais, avec auteur du règlement et bougie intégrée", () => {
		const expired = reduce(accepted, {
			type: "LIMIT_SETTLED",
			settlement: {
				...settlement,
				reason: "LIMIT_NOT_CROSSED",
				candle: { ...candle, low: 101, open: 101, close: 102 },
			},
			completion: { author: b, outcome: "ORDER_EXPIRED", completedAt: 19 },
		});
		const out = project([row(expired)], 19);
		expect(out.executions.map(comparePaperExecution)).toMatchObject([
			{ status: "MATCH", expected: "EXPIRE" },
		]);
		expect(summarizePaperDeployments(out)).toMatchObject({
			coverage: { confirmed: 0 },
			segments: [{ version: "VERSION_CONFLICT", stats: { fees: 0 } }],
		});
	});
	it("priorité du stop sans confirmation ni débit", () => {
		const priorStop = { side: "SHORT" as const, stopLossPrice: 101 };
		const protectedOrder = reduce(
			{ ...intended, decision: { ...decision, positionBefore: -1, priorStop } },
			{
				...event,
				admission: {
					...admission,
					portfolio: {
						...admission.portfolio,
						positionQuantity: -1,
						averagePrice: 99,
					},
					order: { ...admission.order, priorStop },
				},
			},
		);
		const cancelled = reduce(protectedOrder, {
			type: "LIMIT_SETTLED",
			settlement: { ...settlement, reason: "PRIOR_STOP" },
			completion: { author: b, outcome: "CANCELLED", completedAt: 19 },
		});
		const out = project([row(cancelled)], 19);
		expect(out.cycles[0]?.fill).toBeNull();
		expect(out.executions.map(comparePaperExecution)).toMatchObject([
			{ status: "MATCH", expected: "CANCEL" },
		]);
	});
});
