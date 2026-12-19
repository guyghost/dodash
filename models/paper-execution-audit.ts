import {
	type PassiveObservation,
	type PassiveOrder,
	type PassiveResolution,
	resolvePassiveOrder,
} from "./paper-passive-order.js";
import type { PassiveControl } from "./paper-passive-runtime.types.js";

type Candle = Extract<PassiveObservation, { kind: "UNIQUE" }>["candle"];
type Identity = {
	agent: string;
	session: string;
	productId: string;
	cycleId: string;
};
type Proof = {
	clientOrderId: string;
	quantity: number;
	price: number;
	fee: number;
	executedAt: number;
};
export type ExecutionEvidence = Identity & {
	convention: string;
	type: "LIMIT" | "MARKET" | null;
	asOf: number;
	order:
		| (Omit<PassiveOrder, "priorStop"> & {
				priorStop?: PassiveOrder["priorStop"];
		  })
		| null;
	makerFeeBps: number | null;
	candles: readonly Candle[];
	observed:
		| ({ kind: "FILL" } & Partial<Proof>)
		| {
				kind: "EXPIRE";
				clientOrderId: string;
				executedAt: number;
				reason?: "LIMIT_NOT_CROSSED";
		  }
		| {
				kind: "CANCEL";
				clientOrderId: string;
				executedAt: number;
				reason?: "PRIOR_STOP" | PassiveControl;
		  }
		| null;
};
export type ExecutionCheck = {
	status: "OUT_OF_SCOPE" | "INCOMPLETE" | "PENDING" | "MATCH" | "MISMATCH";
	reason:
		| Extract<PassiveResolution, { kind: "FAIL" }>["reason"]
		| PassiveControl
		| "UNKNOWN_TYPE"
		| "UNKNOWN_STOP"
		| "MISSING_PROOF"
		| "OUTCOME_DIFFERS"
		| null;
	timing: "EARLY_CONFIRMATION" | null;
	expected: PassiveResolution["kind"] | null;
	contact: boolean | null;
};

export function comparePaperExecution(
	input: ExecutionEvidence,
): ExecutionCheck {
	const { type, order, asOf, observed, makerFeeBps } = input;
	const result: ExecutionCheck = {
		status: "INCOMPLETE",
		reason: null,
		expected: null,
		timing: null,
		contact: null,
	};
	if (type === "MARKET") return { ...result, status: "OUT_OF_SCOPE" };
	if (type !== "LIMIT") return { ...result, reason: "UNKNOWN_TYPE" };
	if (!order) return { ...result, reason: "MISSING_PROOF" };
	const end = order.decisionClose + order.intervalMs;
	if (order.productId !== input.productId)
		return { ...result, reason: "INVALID_ORDER" };
	if (
		observed?.kind === "CANCEL" &&
		observed.reason !== undefined &&
		observed.reason !== "PRIOR_STOP" &&
		observed.clientOrderId === order.clientOrderId &&
		observed.executedAt <= asOf
	)
		return { ...result, status: "OUT_OF_SCOPE", reason: observed.reason };
	if (
		observed?.kind === "FILL" &&
		observed.clientOrderId === order.clientOrderId &&
		observed.executedAt !== undefined &&
		observed.executedAt <= asOf &&
		observed.executedAt < end
	)
		result.timing = "EARLY_CONFIRMATION";
	const candidates =
		asOf < end
			? []
			: input.candles.filter(
					(c) =>
						c.productId === order.productId &&
						c.start === order.decisionClose &&
						c.intervalMs === order.intervalMs,
				);
	const [candle] = candidates;
	const observation: PassiveObservation = !candle
		? { kind: "MISSING" }
		: candidates.length > 1
			? { kind: "AMBIGUOUS" }
			: { kind: "UNIQUE", candle };
	// Isoler le contact OHLC du verdict de priorité : un stop inconnu interdit MATCH.
	const contact = resolvePassiveOrder(
		{ ...order, priorStop: null },
		observation,
		asOf,
	);
	if (contact.kind === "FAIL") return { ...result, reason: contact.reason };
	if (contact.kind === "WAIT")
		return { ...result, status: "PENDING", expected: "WAIT" };
	result.contact = contact.kind === "FILL";
	if (order.priorStop === undefined)
		return { ...result, reason: "UNKNOWN_STOP" };
	const expected = resolvePassiveOrder(
		{ ...order, priorStop: order.priorStop },
		observation,
		asOf,
	);
	if (expected.kind === "FAIL") return { ...result, reason: expected.reason };
	result.expected = expected.kind;
	if (
		!observed ||
		observed.executedAt === undefined ||
		observed.executedAt > asOf ||
		!observed.clientOrderId
	)
		return { ...result, reason: "MISSING_PROOF" };
	if (
		observed.kind !== expected.kind ||
		observed.clientOrderId !== order.clientOrderId
	)
		return { ...result, status: "MISMATCH", reason: "OUTCOME_DIFFERS" };
	if (observed.kind === "FILL" && expected.kind === "FILL") {
		if (
			observed.price === undefined ||
			observed.quantity === undefined ||
			observed.fee === undefined ||
			makerFeeBps === null ||
			!Number.isFinite(makerFeeBps) ||
			makerFeeBps < 0 ||
			makerFeeBps >= 10000
		)
			return { ...result, reason: "MISSING_PROOF" };
		const fee = expected.price * order.quantity * (makerFeeBps / 10000);
		if (
			observed.quantity !== order.quantity ||
			observed.price !== expected.price ||
			observed.executedAt !== expected.effectiveAt ||
			!Number.isFinite(observed.fee) ||
			Math.abs(observed.fee - fee) > 1e-10
		)
			return { ...result, status: "MISMATCH", reason: "INVALID_FILL_PROOF" };
	} else if (observed.executedAt !== end)
		return { ...result, status: "MISMATCH", reason: "OUTCOME_DIFFERS" };
	return { ...result, status: "MATCH" };
}

type Fill = Proof & {
	fillId?: string;
	revision?: number;
	side: "SELL" | "BUY";
	positionAfter: number;
	realizedPnl: number | null;
};
type Cycle = Identity & {
	at: number;
	configuration: string;
	convention: string;
	fill: Fill | null;
};
// Le cycle parent reste la preuve d’identité, pas la date de règlement différé.
const pnlAt = (c: Cycle) =>
	c.convention === "NEXT_PRIMARY_CLOSE" && c.fill ? c.fill.executedAt : c.at;
const pnlRevision = (c: Cycle) =>
	c.convention === "NEXT_PRIMARY_CLOSE" ? (c.fill?.revision ?? 0) : 0;
type Mark = { at: number; equity: number; unrealized: number };
type Bounds = Omit<Identity, "cycleId"> & {
	firstCycleId: string;
	opening: Mark;
	closing: Mark;
	external: number;
	internal: number;
	history: "COMPLETE" | "TRUNCATED" | "RESET" | "GAP";
};
export type AuditEvidence = {
	cycles: readonly Cycle[];
	versions: readonly (Identity & {
		worker: string;
		version: string;
		sha?: string;
	})[];
	bounds: readonly Bounds[];
};
const scope = (r: Omit<Identity, "cycleId">) => [
	r.agent,
	r.session,
	r.productId,
];
const cycleKey = (r: Identity) => JSON.stringify([...scope(r), r.cycleId]);
const fillKey = (r: Cycle) =>
	JSON.stringify([...scope(r), r.fill?.clientOrderId, r.fill?.fillId ?? null]);
const totals = (values: number[]) => {
	const gains = values.filter((v) => v > 0),
		losses = values.filter((v) => v < 0);
	const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
	const net = sum(values),
		closes = values.length;
	return {
		closes,
		wins: gains.length,
		losses: losses.length,
		neutral: closes - gains.length - losses.length,
		net,
		mean: closes ? net / closes : null,
		winRate: closes ? gains.length / closes : null,
		profitFactor: losses.length ? sum(gains) / -sum(losses) : null,
		reason: !closes ? "NO_CLOSES" : !losses.length ? "NO_LOSSES" : null,
	};
};
type Segment = {
	first: Cycle;
	last: Cycle;
	version: string;
	conflict: boolean;
	gap: boolean;
	fees: number;
	confirmations: number;
	notional: number;
	homogeneous: number[];
	inherited: number[];
};
function project(s: Segment, bounds: Bounds | undefined) {
	const { agent, session, productId, configuration, convention, cycleId } =
		s.first;
	const identity = {
		agent,
		session,
		productId,
		configuration,
		convention,
		firstCycleId: cycleId,
		lastCycleId: s.last.cycleId,
		version: s.version,
	};
	if (s.conflict)
		return { ...identity, status: "CONFLICTING_FILL" as const, stats: null };
	const all = totals([...s.homogeneous, ...s.inherited]);
	const stats = {
		confirmations: s.confirmations,
		notional: s.notional,
		fees: s.fees,
		all,
		homogeneous: totals(s.homogeneous),
		inherited: totals(s.inherited),
	};
	if (
		bounds?.history !== "COMPLETE" ||
		s.gap ||
		bounds.opening.at > pnlAt(s.first) ||
		bounds.closing.at < pnlAt(s.last)
	)
		return { ...identity, status: "PARTIAL" as const, stats };
	const change =
		bounds.closing.equity - bounds.opening.equity - bounds.external;
	const difference =
		change -
		(all.net +
			bounds.closing.unrealized -
			bounds.opening.unrealized +
			bounds.internal);
	return {
		...identity,
		status:
			Math.abs(difference) > 0.0100000001
				? ("UNRECONCILED" as const)
				: ("RECONCILED" as const),
		stats,
		change,
		difference,
	};
}
export type DeploymentReport = {
	segments: ReturnType<typeof project>[];
	coverage: {
		confirmed: number;
		attributed: number;
		notional: number;
		attributedNotional: number;
		conflicts: number;
	};
};

export function summarizePaperDeployments(
	input: AuditEvidence,
): DeploymentReport {
	const versions = new Map<string, Set<string>>();
	for (const proof of input.versions) {
		if (
			proof.worker !== "dodash-paper-agent" ||
			!proof.version.trim() ||
			["UNKNOWN", "UNKNOWN_VERSION", "VERSION_CONFLICT"].includes(
				proof.version.trim().toUpperCase(),
			)
		)
			continue;
		const key = cycleKey(proof),
			ids = versions.get(key) ?? new Set<string>();
		ids.add(proof.version);
		versions.set(key, ids);
	}
	// Des bornes concurrentes ne constituent pas une preuve unique de valorisation.
	const bounds = new Map<string, Bounds | undefined>();
	for (const b of input.bounds) {
		const key = cycleKey({ ...b, cycleId: b.firstCycleId });
		bounds.set(key, bounds.has(key) ? undefined : b);
	}
	const seen = new Map<string, string>(),
		conflicts = new Set<string>();
	const cycles = input.cycles
		.filter((c) => {
			const f = c.fill;
			if (!f) return true;
			const key = fillKey(c),
				signature = JSON.stringify([
					c.cycleId,
					c.configuration,
					c.convention,
					c.at,
					f.executedAt,
					pnlRevision(c),
					f.side,
					f.price,
					f.quantity,
					f.fee,
					f.positionAfter,
					f.realizedPnl,
				]);
			if (!seen.has(key)) {
				seen.set(key, signature);
				return true;
			}
			if (seen.get(key) !== signature) conflicts.add(key);
			return false;
		})
		.sort((a, b) => pnlAt(a) - pnlAt(b) || pnlRevision(a) - pnlRevision(b));
	const segments: Segment[] = [];
	const books = new Map<
		string,
		{ segment: Segment; quantity: number | null; origin: Segment | null }
	>();
	for (const c of cycles) {
		const key = JSON.stringify(scope(c)),
			ids = versions.get(cycleKey(c));
		const version = !ids
			? "UNKNOWN_VERSION"
			: ids.size > 1
				? "VERSION_CONFLICT"
				: (Array.from(ids)[0] ?? "UNKNOWN_VERSION");
		let book = books.get(key);
		if (
			!book ||
			book.segment.version !== version ||
			book.segment.first.configuration !== c.configuration ||
			book.segment.first.convention !== c.convention
		) {
			const segment: Segment = {
				first: c,
				last: c,
				version,
				conflict: false,
				gap: false,
				fees: 0,
				confirmations: 0,
				notional: 0,
				homogeneous: [],
				inherited: [],
			};
			if (book) {
				const previous = bounds.get(cycleKey(book.segment.first));
				const current = bounds.get(cycleKey(c));
				if (previous && previous.closing.at > pnlAt(c)) book.segment.gap = true;
				if (current && current.opening.at < pnlAt(book.segment.last))
					segment.gap = true;
			}
			segments.push(segment);
			book = {
				segment,
				quantity: book?.quantity ?? null,
				origin: book?.origin ?? null,
			};
			books.set(key, book);
		}
		const s = book.segment;
		s.last = c;
		const f = c.fill;
		if (!f) continue;
		if (conflicts.has(fillKey(c))) {
			s.conflict = true;
			book.origin = null;
			book.quantity = null;
			continue;
		}
		const delta = f.side === "BUY" ? f.quantity : -f.quantity;
		const before = f.positionAfter - delta;
		if (book.quantity !== null && Math.abs(before - book.quantity) > 1e-9) {
			s.gap = true;
			book.origin = null;
		}
		if (
			(before * delta < 0 && Math.abs(before) > 1e-12) !==
			(f.realizedPnl !== null)
		)
			s.gap = true;
		s.confirmations++;
		s.notional += f.price * f.quantity;
		s.fees += f.fee;
		if (f.realizedPnl !== null)
			(book.origin === s ? s.homogeneous : s.inherited).push(f.realizedPnl);
		if (f.positionAfter === 0) book.origin = null;
		else if (Math.abs(before) < 1e-12 || before * f.positionAfter < 0)
			book.origin = ids?.size === 1 ? s : null;
		book.quantity = f.positionAfter;
	}
	const coverage = {
		confirmed: 0,
		attributed: 0,
		notional: 0,
		attributedNotional: 0,
		conflicts: conflicts.size,
	};
	for (const s of segments) {
		if (s.conflict) continue;
		coverage.confirmed += s.confirmations;
		coverage.notional += s.notional;
		if (s.version !== "UNKNOWN_VERSION" && s.version !== "VERSION_CONFLICT") {
			coverage.attributed += s.confirmations;
			coverage.attributedNotional += s.notional;
		}
	}
	return {
		coverage,
		segments: segments.map((s) => project(s, bounds.get(cycleKey(s.first)))),
	};
}
