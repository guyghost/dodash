import {
	type AutonomyAttempt,
	autonomyDeadline,
} from "./paper-stop-autonomy.js";
import { validateAutonomyPlan } from "./paper-stop-autonomy-plan.js";
import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

type Positions = Readonly<Record<string, Position | null>>;
type Row = Readonly<{
	revision: number;
	closeAt: number;
	positions: Positions;
}>;
type Result = Readonly<{
	index: number;
	now: number;
	outcome: "OK" | "UNAVAILABLE";
}>;
type Measurement = Readonly<{
	revision: number;
	indicatorsMs: number;
	portfolioMs: number;
	parityMs: number;
}>;
type Publication = Readonly<{
	revision: number;
	readyAt: number;
	publishedAt: number | null;
	positions: Positions;
}>;
type Input = Readonly<{
	plan: readonly AutonomyAttempt[];
	results: readonly Result[];
	measurements: readonly Measurement[];
	rows: readonly Row[];
}>;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const due = (i: number) => grid.firstDueAt + i * grid.intervalMs;
const exposed = (positions?: Positions) =>
	!!positions && grid.products.some((id) => positions[id] !== null);

function validPositions(
	positions: Positions,
	prior: Positions | undefined,
	closeAt: number,
) {
	if (
		!positions ||
		typeof positions !== "object" ||
		Array.isArray(positions) ||
		Object.keys(positions).length !== grid.products.length
	)
		return false;
	return grid.products.every((id) => {
		if (!Object.hasOwn(positions, id)) return false;
		const p = positions[id],
			old = prior?.[id];
		if (p === null) return true;
		if (
			!p ||
			!positive(p.quantity) ||
			!positive(p.stop) ||
			(p.side !== "LONG" && p.side !== "SHORT")
		)
			return false;
		if (!old) return p.enteredAt === closeAt || p.enteredAt === closeAt + 1;
		return (
			p.enteredAt === old.enteredAt &&
			p.side === old.side &&
			p.quantity === old.quantity &&
			(p.side === "LONG" ? p.stop >= old.stop : p.stop <= old.stop)
		);
	});
}
function snapshot(positions: Positions): Positions {
	const copy: Record<string, Position | null> = {};
	for (const id of grid.products) {
		const p = positions[id];
		copy[id] = p
			? Object.freeze({
					side: p.side,
					quantity: p.quantity,
					stop: p.stop,
					enteredAt: p.enteredAt,
				})
			: null;
	}
	return Object.freeze(copy);
}

// Le plan vérifié contient exactement une bougie par produit et par révision.
// La bijection des résultats garantit donc quatre réceptions distinctes par lot.
function readyTimes(plan: Input["plan"], results: Input["results"]) {
	if (!Array.isArray(results) || results.length !== plan.length) return null;
	const seen = new Set<number>(),
		ready = Array<number>(grid.count).fill(0);
	let previous = -1,
		previousIndex = -1,
		missing = 0;
	for (const r of results) {
		if (!r || !Number.isSafeInteger(r.index) || seen.has(r.index)) return null;
		const a = plan[r.index];
		if (
			!a ||
			!time(r.now) ||
			r.now < a.sendAt ||
			r.now > autonomyDeadline(a) ||
			r.now < previous ||
			(r.now === previous && r.index <= previousIndex)
		)
			return null;
		if (r.outcome === "UNAVAILABLE" && a.kind === "L2") missing++;
		else if (r.outcome !== "OK") return null;
		if (a.kind === "CANDLE") ready[a.revision - 1] = r.now;
		previous = r.now;
		previousIndex = r.index;
		seen.add(r.index);
	}
	return missing === 1 ? ready : null;
}

export function resolvePaperStopPublication({
	plan,
	results,
	measurements,
	rows,
}: Input) {
	if (
		!validateAutonomyPlan(plan) ||
		plan.length !== 2600 ||
		plan.filter((a) => a.shared).length !== 722
	)
		return { ok: false, code: "INVALID_PLAN" } as const;
	const ready = readyTimes(plan, results);
	if (!ready) return { ok: false, code: "INVALID_RESULTS" } as const;
	if (!Array.isArray(rows) || rows.length !== grid.count)
		return { ok: false, code: "INVALID_SEQUENCE" } as const;
	if (!Array.isArray(measurements))
		return { ok: false, code: "INVALID_MEASUREMENT" } as const;
	const calendar: Publication[] = [];
	let measured = 0;
	for (let i = 0; i < grid.count; i++) {
		const row: Row | undefined = rows[i],
			prior = calendar[i - 1]?.positions;
		if (
			!row ||
			row.revision !== i + 1 ||
			row.closeAt !== grid.firstClose + i * grid.intervalMs
		)
			return { ok: false, code: "INVALID_SEQUENCE" } as const;
		if (!validPositions(row.positions, prior, row.closeAt))
			return { ok: false, code: "INVALID_POSITION" } as const;
		const readyAt = ready[i]!;
		let publishedAt: number | null = null;
		if (exposed(prior) || exposed(row.positions)) {
			const m: Measurement | undefined = measurements[measured++];
			if (
				!m ||
				m.revision !== row.revision ||
				![m.indicatorsMs, m.portfolioMs, m.parityMs].every(positive)
			)
				return { ok: false, code: "INVALID_MEASUREMENT" } as const;
			publishedAt =
				readyAt + Math.ceil(m.indicatorsMs + m.portfolioMs + m.parityMs);
			if (!time(publishedAt) || publishedAt >= due(i + 1))
				return { ok: false, code: "INVALID_TIME" } as const;
		}
		calendar.push(
			Object.freeze({
				revision: row.revision,
				readyAt,
				publishedAt,
				positions: snapshot(row.positions),
			}),
		);
	}
	if (measured !== measurements.length)
		return { ok: false, code: "INVALID_MEASUREMENT" } as const;
	return { ok: true, calendar: Object.freeze(calendar) } as const;
}

function empty(code: "CLOSED" | "INVALID_TIME" | "INVALID_SEQUENCE") {
	return { code, revision: null, position: null } as const;
}
export function resolvePublishedStopAt({
	calendar,
	productId,
	sendAt,
	receivedAt,
}: {
	calendar: readonly Publication[];
	productId: string;
	sendAt: number;
	receivedAt: number | null;
}) {
	if (
		!time(sendAt) ||
		(receivedAt !== null && (!time(receivedAt) || receivedAt < sendAt))
	)
		return empty("INVALID_TIME");
	if (
		!Array.isArray(calendar) ||
		calendar.length !== grid.count ||
		!grid.products.some((id) => id === productId)
	)
		return empty("INVALID_SEQUENCE");
	let active: Publication | undefined,
		until = grid.endAt;
	for (let i = 0; i < grid.count; i++) {
		const p: Publication | undefined = calendar[i],
			prior = calendar[i - 1]?.positions;
		if (
			!p ||
			p.revision !== i + 1 ||
			!validPositions(p.positions, prior, grid.firstClose + i * grid.intervalMs)
		)
			return empty("INVALID_SEQUENCE");
		if (!time(p.readyAt) || p.readyAt < due(i) || p.readyAt > due(i) + 30500)
			return empty("INVALID_TIME");
		if ((p.publishedAt !== null) !== (exposed(prior) || exposed(p.positions)))
			return empty("INVALID_SEQUENCE");
		if (p.publishedAt === null) continue;
		if (
			!time(p.publishedAt) ||
			p.publishedAt <= p.readyAt ||
			p.publishedAt >= due(i + 1)
		)
			return empty("INVALID_TIME");
		if (p.publishedAt <= sendAt) active = p;
		else until = Math.min(until, p.publishedAt);
	}
	if (sendAt >= grid.endAt) return empty("CLOSED");
	const position = active?.positions[productId] ?? null,
		revision = active?.revision ?? null;
	if (!position) return { code: "FLAT", revision, position } as const;
	const code =
		receivedAt === null || receivedAt >= until ? "DISCARD" : "ACTIVE";
	return { code, revision, position } as const;
}
