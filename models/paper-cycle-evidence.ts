import type {
	AuditEvidence,
	ExecutionEvidence,
} from "./paper-execution-audit.js";
import type {
	PassiveAdmissionInput,
	PassiveControl,
} from "./paper-passive-runtime.types.js";

export type PaperEvidenceAuthor = {
	version: string | null;
	sha: string | null;
};
type Origin = {
	agent: string;
	session: string;
	productId: string;
	cycleId: string;
	at: number;
	author: PaperEvidenceAuthor;
	configuration: string | null;
	convention: "IMMEDIATE" | "NEXT_PRIMARY_CLOSE";
	history: "TRUNCATED" | "RESET";
};
type Decision = {
	author: PaperEvidenceAuthor;
	positionBefore: number;
	decisionClose: number | null;
	intervalMs: number;
	makerFeeBps: number;
	feeBps: number;
	slippageBps: number;
	priorStop?: { side: "LONG" | "SHORT"; stopLossPrice: number } | null;
	order: {
		clientOrderId: string;
		side: "BUY" | "SELL";
		type: "MARKET" | "LIMIT";
		quantity: number;
		limitPrice: number | null;
	} | null;
};
type Confirmation = {
	author: PaperEvidenceAuthor;
	clientOrderId: string;
	fillId: string;
	exchangeOrderId: string;
	quantity: number;
	price: number;
	fee: number;
	executedAt: number;
	positionAfter: number;
	realizedPnl: number | null;
};
type Completion = {
	author: PaperEvidenceAuthor;
	outcome: string;
	completedAt: number;
};
type Acceptance = {
	author: PaperEvidenceAuthor;
	acceptedAt: number;
	decisionId: string;
	clientOrderId: string;
};
type Settlement = {
	author: PaperEvidenceAuthor;
	reason: "LIMIT_NOT_CROSSED" | "PRIOR_STOP" | PassiveControl | null;
	candle: PaperEvidenceRow["candles"][number] | null;
	effectiveAt: number;
	revision: number;
};
export type PaperCycleEvidence = {
	state: "recording" | "pending" | "executed" | "sealed" | "conflict";
	origin: Origin;
	decision?: Decision;
	acceptance?: Acceptance;
	settlement?: Settlement;
	fill?: Confirmation;
	completion?: Completion;
};
export type PaperEvidenceEvent =
	| { type: "CYCLE_STARTED"; origin: Origin }
	| { type: "DECISION_RECORDED"; decision: Decision }
	| {
			type: "LIMIT_ACCEPTED";
			admission: PassiveAdmissionInput;
			author: PaperEvidenceAuthor;
			acceptedAt: number;
	  }
	| {
			type: "LIMIT_SETTLED";
			settlement: Settlement;
			completion: Completion;
			fill?: Confirmation;
	  }
	| { type: "FILL_RECORDED"; fill: Confirmation }
	| { type: "CYCLE_COMPLETED"; completion: Completion };
export type PaperEvidenceRow = {
	cycleId: string;
	evidence: PaperCycleEvidence | null;
	pruned: boolean;
	candles: readonly (ExecutionEvidence["candles"][number] & {
		observationId: string;
	})[];
};
type Diagnostic =
	| "LEGACY_CYCLE"
	| "CONFLICTING_EVIDENCE"
	| "INCOMPLETE_CYCLE"
	| "PRUNED"
	| "TRUNCATED"
	| "MISSING_CONFIGURATION"
	| "UNKNOWN_VERSION"
	| "VERSION_CONFLICT"
	| "MISSING_DECISION";
export type PaperAuditExport = AuditEvidence & {
	executions: ExecutionEvidence[];
	diagnostics: { cycleId: string; code: Diagnostic }[];
};

function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
	return (
		Object.keys(a).length === Object.keys(b).length &&
		Object.entries(a).every(
			([k, v]) => Object.hasOwn(b, k) && same(v, Reflect.get(b, k)),
		)
	);
}

// Un rejeu livre les faits originaux. Une lecture sous une autre version n'est pas une écriture.
export function reducePaperCycleEvidence(
	previous: PaperCycleEvidence | null,
	event: PaperEvidenceEvent,
): PaperCycleEvidence {
	if (!previous) {
		if (event.type !== "CYCLE_STARTED") throw new Error("MISSING_CYCLE_ORIGIN");
		return { state: "recording", origin: event.origin };
	}
	if (previous.state === "conflict") return previous;
	const conflict: PaperCycleEvidence = { ...previous, state: "conflict" };
	switch (event.type) {
		case "CYCLE_STARTED":
			return same(previous.origin, event.origin) ? previous : conflict;
		case "DECISION_RECORDED":
			if (previous.decision)
				return same(event.decision, previous.decision) ? previous : conflict;
			return previous.state === "recording"
				? { ...previous, decision: event.decision }
				: conflict;
		case "LIMIT_ACCEPTED": {
			const { admission: a, author, acceptedAt } = event;
			const { origin, decision: d } = previous;
			const o = a.order;
			if (
				origin.convention !== "NEXT_PRIMARY_CLOSE" ||
				origin.session !== a.session ||
				origin.cycleId !== a.cycleId ||
				origin.productId !== o.productId ||
				!d ||
				d.order?.type !== "LIMIT" ||
				d.order.clientOrderId !== o.clientOrderId ||
				d.order.quantity !== o.quantity ||
				d.order.limitPrice !== o.limitPrice ||
				d.order.side !== o.side ||
				d.intervalMs !== o.intervalMs ||
				d.decisionClose !== o.decisionClose ||
				d.positionBefore !== a.portfolio.positionQuantity ||
				!same(d.priorStop, o.priorStop) ||
				d.feeBps !== a.feeBps ||
				d.makerFeeBps !== a.makerFeeBps ||
				d.slippageBps !== a.slippageBps
			)
				return conflict;
			const acceptance = {
				author,
				acceptedAt,
				decisionId: a.decisionId,
				clientOrderId: o.clientOrderId,
			};
			if (previous.acceptance)
				return same(previous.acceptance, acceptance) ? previous : conflict;
			return previous.state === "recording"
				? { ...previous, state: "pending", acceptance }
				: conflict;
		}
		case "LIMIT_SETTLED": {
			const { settlement, completion, fill } = event;
			if (previous.settlement)
				return same(previous.settlement, settlement) &&
					same(previous.completion, completion) &&
					same(previous.fill, fill)
					? previous
					: conflict;
			const sealed: PaperCycleEvidence = {
				...previous,
				state: "sealed",
				settlement,
				completion,
				...(fill ? { fill } : {}),
			};
			return previous.state === "pending" && validSettlement(sealed)
				? sealed
				: conflict;
		}
		case "FILL_RECORDED": {
			if (previous.fill)
				return same(previous.fill, event.fill) ? previous : conflict;
			const order = previous.decision?.order;
			if (
				previous.state !== "recording" ||
				(previous.origin.convention === "NEXT_PRIMARY_CLOSE" &&
					order?.type === "LIMIT") ||
				!order ||
				order.clientOrderId !== event.fill.clientOrderId ||
				order.quantity !== event.fill.quantity
			)
				return conflict;
			return { ...previous, state: "executed", fill: event.fill };
		}
		case "CYCLE_COMPLETED":
			if (
				previous.state === "pending" ||
				event.completion.outcome === "ORDER_PENDING"
			)
				return conflict;
			if (previous.completion)
				return same(previous.completion, event.completion)
					? previous
					: conflict;
			if (
				(event.completion.outcome === "ORDER_CONFIRMED") !==
				Boolean(previous.fill)
			)
				return conflict;
			return { ...previous, state: "sealed", completion: event.completion };
	}
}

function validSettlement(e: PaperCycleEvidence): boolean {
	const {
		acceptance: a,
		settlement: s,
		completion: c,
		decision: d,
		fill: f,
	} = e;
	if (
		!s ||
		!c ||
		!a ||
		!d ||
		d.decisionClose === null ||
		d.order?.type !== "LIMIT" ||
		a.clientOrderId !== d.order.clientOrderId ||
		!same(c.author, s.author) ||
		c.completedAt < s.effectiveAt ||
		c.completedAt < a.acceptedAt
	)
		return false;
	const { reason, candle } = s;
	if (
		reason === "STOP_REQUESTED" ||
		reason === "KILL_SWITCH_ENGAGED" ||
		reason === "PERMISSION_REVOKED"
	)
		return c.outcome === "CANCELLED" && !f && s.effectiveAt >= a.acceptedAt;
	if (
		!candle ||
		candle.start !== d.decisionClose ||
		candle.productId !== e.origin.productId ||
		candle.intervalMs !== d.intervalMs ||
		s.effectiveAt !== d.decisionClose + d.intervalMs
	)
		return false;
	if (reason === "LIMIT_NOT_CROSSED")
		return c.outcome === "ORDER_EXPIRED" && !f;
	if (reason === "PRIOR_STOP") return c.outcome === "CANCELLED" && !f;
	return (
		reason === null &&
		c.outcome === "ORDER_CONFIRMED" &&
		!!f &&
		same(f.author, s.author) &&
		f.executedAt === s.effectiveAt &&
		f.clientOrderId === a.clientOrderId &&
		f.quantity === d.order.quantity
	);
}

function candlesFor(
	rows: PaperEvidenceRow["candles"],
	productId: string,
	decision: Decision,
	asOf: number,
) {
	if (
		decision.decisionClose === null ||
		decision.decisionClose + decision.intervalMs > asOf
	)
		return [];
	const unique = new Map<string, PaperEvidenceRow["candles"][number]>();
	for (const candle of rows) {
		if (
			candle.productId !== productId ||
			candle.start !== decision.decisionClose ||
			candle.intervalMs !== decision.intervalMs
		)
			continue;
		const prior = unique.get(candle.observationId);
		// Le journal peut aussi stocker le volume, absent de l'export OHLC.
		if (
			prior &&
			(prior.open !== candle.open ||
				prior.high !== candle.high ||
				prior.low !== candle.low ||
				prior.close !== candle.close)
		)
			return [prior, candle];
		unique.set(candle.observationId, candle);
	}
	return [...unique.values()];
}

function validTerminal(e: PaperCycleEvidence, completion: Completion): boolean {
	const { origin, decision, fill, acceptance } = e;
	if (acceptance) return validSettlement(e);
	const order = decision?.order;
	if (origin.convention === "NEXT_PRIMARY_CLOSE" && order?.type === "LIMIT") {
		// Une intention refusée ne devient jamais une limite admise.
		return (
			!fill &&
			![
				"ORDER_CONFIRMED",
				"ORDER_EXPIRED",
				"CANCELLED",
				"ORDER_PENDING",
			].includes(completion.outcome)
		);
	}
	if (!fill) return completion.outcome !== "ORDER_CONFIRMED";
	return (
		completion.outcome === "ORDER_CONFIRMED" &&
		!!order &&
		fill.clientOrderId === order.clientOrderId &&
		fill.quantity === order.quantity
	);
}

export function projectPaperAuditExport(
	rows: readonly PaperEvidenceRow[],
	asOf: number,
): PaperAuditExport {
	const cycles: AuditEvidence["cycles"][number][] = [],
		versions: AuditEvidence["versions"][number][] = [],
		executions: ExecutionEvidence[] = [],
		diagnostics: PaperAuditExport["diagnostics"] = [];
	const ordered = rows.toSorted(
		(a, b) =>
			(a.evidence?.origin.at ?? 0) - (b.evidence?.origin.at ?? 0) ||
			a.cycleId.localeCompare(b.cycleId),
	);
	for (const { cycleId, evidence: e, pruned, candles } of ordered) {
		const report = (code: Diagnostic) => diagnostics.push({ cycleId, code });
		if (!e) {
			report("LEGACY_CYCLE");
			continue;
		}
		const { origin, decision, completion, fill, acceptance, settlement } = e;
		if (origin.at > asOf) continue;
		if (pruned) report("PRUNED");
		if (origin.history === "TRUNCATED") report("TRUNCATED");
		if (e.state === "conflict" || origin.cycleId !== cycleId) {
			report("CONFLICTING_EVIDENCE");
			continue;
		}
		const { agent, productId, session, convention } = origin;
		const key = { agent, productId, session, cycleId };
		const order = decision?.order;
		const deferred =
			convention === "NEXT_PRIMARY_CLOSE" && order?.type === "LIMIT";
		if (acceptance && acceptance.acceptedAt > asOf) continue;
		const terminal =
			e.state === "sealed" &&
			completion &&
			completion.completedAt <= asOf &&
			(!fill || fill.executedAt <= asOf)
				? completion
				: null;
		if (
			(acceptance &&
				(!deferred ||
					acceptance.clientOrderId !== order.clientOrderId ||
					decision?.decisionClose == null ||
					order.limitPrice === null)) ||
			(settlement && !acceptance) ||
			(terminal && !validTerminal(e, terminal))
		) {
			report("CONFLICTING_EVIDENCE");
			continue;
		}
		// Une coupe antérieure au commit voit l'admission, jamais la résolution future.
		if (decision && order && (acceptance || (terminal && fill))) {
			const { decisionClose, intervalMs, priorStop, makerFeeBps } = decision;
			const visible = terminal ? settlement : undefined;
			let observed: ExecutionEvidence["observed"] = null;
			if (terminal && fill)
				observed = {
					kind: "FILL",
					clientOrderId: fill.clientOrderId,
					quantity: fill.quantity,
					price: fill.price,
					fee: fill.fee,
					executedAt: fill.executedAt,
				};
			else if (visible?.reason) {
				const proof = {
					clientOrderId: order.clientOrderId,
					executedAt: visible.effectiveAt,
				};
				observed =
					visible.reason === "LIMIT_NOT_CROSSED"
						? { ...proof, kind: "EXPIRE", reason: visible.reason }
						: { ...proof, kind: "CANCEL", reason: visible.reason };
			}
			executions.push({
				...key,
				asOf,
				convention,
				type: order.type,
				makerFeeBps,
				order:
					order.type === "LIMIT" &&
					order.limitPrice !== null &&
					decisionClose !== null
						? {
								clientOrderId: order.clientOrderId,
								productId,
								side: order.side,
								quantity: order.quantity,
								limitPrice: order.limitPrice,
								decisionClose,
								intervalMs,
								...(priorStop === undefined ? {} : { priorStop }),
							}
						: null,
				observed,
				candles: candlesFor(
					visible?.candle ? [visible.candle, ...candles] : candles,
					productId,
					decision,
					asOf,
				),
			});
		}
		if (!terminal) {
			if (
				!acceptance ||
				!decision ||
				decision.decisionClose === null ||
				asOf >= decision.decisionClose + decision.intervalMs
			)
				report("INCOMPLETE_CYCLE");
			continue;
		}
		if (!origin.configuration) report("MISSING_CONFIGURATION");
		const authors = [origin.author];
		if (decision) authors.push(decision.author);
		if (acceptance) authors.push(acceptance.author);
		if (settlement) authors.push(settlement.author);
		else if (fill) authors.push(fill.author);
		const missingDecision =
			!decision &&
			["NO_ACTION", "RISK_REJECTED", "ORDER_REJECTED"].includes(
				terminal.outcome,
			);
		if (missingDecision) report("MISSING_DECISION");
		if (missingDecision || authors.some((a) => !a.version))
			report("UNKNOWN_VERSION");
		else {
			const ids = new Set<string>();
			for (const { version, sha } of authors) {
				if (!version || ids.has(version)) continue;
				ids.add(version);
				versions.push({
					...key,
					worker: "dodash-paper-agent",
					version,
					...(sha ? { sha } : {}),
				});
			}
			if (ids.size > 1) report("VERSION_CONFLICT");
		}
		cycles.push({
			...key,
			at: origin.at,
			configuration: origin.configuration ?? `MISSING_CONFIGURATION:${cycleId}`,
			convention,
			fill:
				fill && order
					? {
							clientOrderId: fill.clientOrderId,
							fillId: fill.fillId,
							...(settlement ? { revision: settlement.revision } : {}),
							side: order.side,
							quantity: fill.quantity,
							price: fill.price,
							fee: fill.fee,
							executedAt: fill.executedAt,
							positionAfter: fill.positionAfter,
							realizedPnl: fill.realizedPnl,
						}
					: null,
		});
	}
	// Une confirmation n'est pas une valorisation : sans bornes indépendantes P0.2 reste PARTIAL.
	return { cycles, versions, executions, diagnostics, bounds: [] };
}
