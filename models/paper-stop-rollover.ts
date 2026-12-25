import { resolveDailyRiskWindow } from "./daily-risk.js";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	StopRolloverEvent as Event,
	StopRolloverPocket as Pocket,
	StopRolloverState as State,
	StopRolloverStep as Step,
} from "./paper-stop-rollover.types.js";
import {
	resolveStopSettlement,
	STOP_SETTLEMENT_HASH,
} from "./paper-stop-settlement.js";

// Octets complets à 16, d'après les cinq témoins locaux P2.1q. La décision reste indispensable.
const xrpHash =
	"3fcb31896d4035d824c860e4ee8ee85f78ea69180b916b4abc2abe4845d9129d";
export const STOP_ROLLOVER_HASH = Object.freeze({
	control: STOP_SETTLEMENT_HASH[16],
	eth: "ecba71fb67a4f6071b900dc1e92d6bc8d4c463fd5066cdf6611e326708b04fa6",
	xrp: xrpHash,
	both: "6c68bd6e90400c3cae1a3412253b81569fd89d4b03f3b946758f007ec9ef3e22",
	shallow: xrpHash,
});
const { products, intervalMs } = ABC_CONTINUOUS;
const close16 = Date.UTC(2026, 11, 23, 12, 20);
const closeFor = (revision: number) => close16 + (revision - 16) * intervalMs;
const last = (id: State["id"]) => (id === "both" ? 445 : 17);
const digest = (hash: string) =>
	typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);
const usd = (actual: number, expected: number) =>
	Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-9;
export function initialStopRollover(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		id: null,
		revision: 0,
		closeAt: null,
		hash: null,
		pockets: Object.freeze([]),
		pending: null,
	});
}
function fail(s: State, code: State["code"]): State {
	return Object.freeze({ ...s, status: "failed", code, pending: null });
}
function sourceVerified(
	s: State,
	e: Extract<Event, { type: "SOURCE_VERIFIED" }>,
): State {
	const { id, source, hash } = e;
	if (
		typeof id !== "string" ||
		!Object.hasOwn(STOP_ROLLOVER_HASH, id) ||
		hash !== STOP_ROLLOVER_HASH[id] ||
		source?.id !== id ||
		!source.risk ||
		!source.totals
	)
		return fail(s, "INVALID_SOURCE");
	// CHECK_RISK revalide PREPARE, SETTLE et les totaux ; ne pas accepter un indicateur de succès isolé.
	const verified = resolveStopSettlement(
		{ ...source, status: "settled", code: "SETTLED", risk: null },
		{ type: "CHECK_RISK", risk: source.risk },
	);
	if (
		verified.status !== (id === "shallow" ? "halted" : "ended") ||
		source.status !== verified.status ||
		source.code !== verified.code
	)
		return fail(s, "INVALID_SOURCE");
	if (s.status !== "idle")
		return s.id === id && s.revision === 16 && s.hash === hash
			? s
			: fail(s, "INVALID_JOURNAL");
	const pockets = Object.freeze(
		verified.balances.map(
			({ productId, equity, exposure, dailyPnl, openingEquity }) =>
				Object.freeze({
					productId,
					revision: 16,
					closeAt: close16,
					equity,
					exposure,
					dailyPnl,
					openingEquity,
					utcDayStart: Date.UTC(2026, 11, 23),
				}),
		),
	);
	const initial = { ...s, id, revision: 16, closeAt: close16, hash, pockets };
	return id === "shallow"
		? Object.freeze({
				...initial,
				status: "halted",
				code: "INSUFFICIENT_DEPTH",
			})
		: Object.freeze({ ...initial, status: "ready", code: "READY" });
}
// RESTORE confirme la tête après rejeu du journal par la coquille. Ne jamais restaurer une réservation.
function validHead(s: State) {
	const { id, revision, closeAt, hash, pockets } = s;
	if (
		!id ||
		!Object.hasOwn(STOP_ROLLOVER_HASH, id) ||
		id === "shallow" ||
		!Number.isSafeInteger(revision) ||
		revision < 16 ||
		revision >= last(id) ||
		closeAt !== closeFor(revision) ||
		!hash ||
		!digest(hash) ||
		(revision === 16 && hash !== STOP_ROLLOVER_HASH[id]) ||
		!Array.isArray(pockets) ||
		pockets.length !== products.length
	)
		return false;
	return products.every((productId, i) => {
		const p = pockets[i];
		if (
			!p ||
			p.productId !== productId ||
			p.revision !== revision ||
			p.closeAt !== closeAt ||
			!Number.isFinite(p.openingEquity) ||
			p.openingEquity < 0 ||
			!Number.isFinite(p.equity) ||
			p.equity < 0 ||
			!Number.isFinite(p.exposure) ||
			p.exposure < 0
		)
			return false;
		const risk = resolveDailyRiskWindow(p, closeAt + 1, p.equity);
		return (
			risk.window.utcDayStart === p.utcDayStart &&
			usd(p.dailyPnl, risk.dailyPnl)
		);
	});
}
function next(
	s: State,
	e: Extract<Event, { type: "STEP_REQUESTED" | "STEP_VERIFIED" }>,
) {
	return (
		validHead(s) &&
		e.revision === s.revision + 1 &&
		e.closeAt === closeFor(e.revision) &&
		e.parent === s.hash
	);
}
function validateStep(
	s: State,
	step: Step,
): Step | "INVALID_STEP" | "INVALID_WINDOW" {
	const { revision, closeAt, hash } = step;
	if (
		!digest(hash) ||
		hash === s.hash ||
		!Array.isArray(step.pockets) ||
		step.pockets.length !== products.length
	)
		return "INVALID_STEP";
	const pockets: Pocket[] = [];
	for (const [i, productId] of products.entries()) {
		const prev = s.pockets[i],
			p = step.pockets[i];
		if (
			!prev ||
			prev.productId !== productId ||
			!p ||
			p.productId !== productId ||
			p.revision !== revision ||
			p.closeAt !== closeAt ||
			!Number.isFinite(p.equity) ||
			p.equity < 0 ||
			!Number.isFinite(p.exposure) ||
			p.exposure < 0
		)
			return "INVALID_STEP";
		// OPEN se fonde sur le dernier mark, jamais sur le prix courant du premier pas du jour.
		const { window } = resolveDailyRiskWindow(prev, closeAt + 1, prev.equity);
		const { dailyPnl } = resolveDailyRiskWindow(window, closeAt + 1, p.equity);
		if (
			p.utcDayStart !== window.utcDayStart ||
			!usd(p.openingEquity, window.openingEquity) ||
			!usd(p.dailyPnl, dailyPnl)
		)
			return "INVALID_WINDOW";
		pockets.push(
			Object.freeze({
				productId,
				revision,
				closeAt,
				equity: p.equity,
				exposure: p.exposure,
				dailyPnl: p.dailyPnl,
				openingEquity: p.openingEquity,
				utcDayStart: p.utcDayStart,
			}),
		);
	}
	return Object.freeze({
		revision,
		closeAt,
		hash,
		pockets: Object.freeze(pockets),
	});
}
export function resolveStopRollover(s: State, e: Event): State {
	if (s.status === "ended" || s.status === "failed" || s.status === "halted")
		return s;
	switch (e.type) {
		case "SOURCE_VERIFIED":
			return sourceVerified(s, e);
		case "STEP_REQUESTED":
			if (s.status === "advancing" || s.status === "saving")
				return next(s, e) ? s : fail(s, "INVALID_JOURNAL");
			if (s.status !== "ready") return fail(s, "INVALID_SEQUENCE");
			return next(s, e)
				? Object.freeze({ ...s, status: "advancing", code: "ADVANCING" })
				: fail(s, "INVALID_STEP");
		case "STEP_VERIFIED": {
			if (s.status !== "advancing" && s.status !== "saving")
				return fail(s, "INVALID_SEQUENCE");
			if (!next(s, e)) return fail(s, "INVALID_STEP");
			const pending = validateStep(s, e);
			if (s.status === "saving")
				return JSON.stringify(pending) === JSON.stringify(s.pending)
					? s
					: fail(s, "INVALID_JOURNAL");
			if (typeof pending === "string") return fail(s, pending);
			return Object.freeze({ ...s, status: "saving", code: "SAVING", pending });
		}
		case "SAVED": {
			if (
				s.status === "ready" &&
				s.revision > 16 &&
				e.revision === s.revision &&
				e.hash === s.hash
			)
				return s;
			const step = s.pending;
			if (
				s.status !== "saving" ||
				!step ||
				step.hash !== e.hash ||
				step.revision !== e.revision ||
				step.revision !== s.revision + 1 ||
				step.closeAt !== closeFor(step.revision)
			)
				return fail(s, "INVALID_JOURNAL");
			const saved = validateStep(s, step);
			if (typeof saved === "string") return fail(s, "INVALID_JOURNAL");
			const committed = { ...s, ...saved, pending: null };
			return e.revision === last(s.id)
				? Object.freeze({ ...committed, status: "ended", code: "ENDED" })
				: Object.freeze({ ...committed, status: "ready", code: "READY" });
		}
		case "RESTORE":
			return s.status === "ready" &&
				s.code === "READY" &&
				validHead(s) &&
				s.pending === null &&
				e.id === s.id &&
				e.revision === s.revision &&
				e.hash === s.hash
				? s
				: fail(s, "INVALID_JOURNAL");
		case "HALT":
			return Object.freeze({
				...s,
				status: "halted",
				code: "HALTED",
				pending: null,
			});
		case "FAIL":
			return fail(s, "FAIL");
		default:
			return fail(s, "INVALID_SEQUENCE");
	}
}
