import {
	ABC_CONTINUOUS,
	type ContinuousBatch,
} from "./paper-abc-continuous.js";
import {
	decodePublicPilot,
	publicPilotRequests,
} from "./paper-abc-pilot.market.js";
import { normalizePaperPositionProtection } from "./paper-position-protection.js";
import type { ParityRow } from "./paper-replay-parity.types.js";

const { products, warmup, intervalMs } = ABC_CONTINUOUS;
const steps = 12;
const historyMs = (steps - 1) * intervalMs;

export function paperStopShadowRequests(now: number) {
	const requests = publicPilotRequests(now);
	if (!requests) return null;
	const { startTime, endTime } = requests[0]!.req;
	const age = now - (endTime + 1);
	if (age < 60_000 || age > 180_000 || startTime < historyMs) return null;
	return requests.map(({ type, req }) => ({
		type,
		req: { ...req, startTime: startTime - historyMs },
	}));
}

/** Décaler l'horloge du décodeur, jamais les timestamps des bougies. */
export function decodePaperStopShadow(
	now: number,
	responses: readonly unknown[],
):
	| ContinuousBatch[]
	| "OUTSIDE_WINDOW"
	| "INVALID_GRID"
	| "SOURCE_UNAVAILABLE" {
	if (!paperStopShadowRequests(now)) return "OUTSIDE_WINDOW";
	if (!Array.isArray(responses) || responses.length > products.length)
		return "INVALID_GRID";
	for (const raw of responses) {
		if (raw != null && (!Array.isArray(raw) || raw.length > warmup + steps))
			return "INVALID_GRID";
	}
	const batches: ContinuousBatch[] = [];
	for (let i = 0; i < steps; i++) {
		const window = responses.map((raw) => raw?.slice(i, i + warmup + 1));
		const batch = decodePublicPilot(now - historyMs + i * intervalMs, window);
		if (batch === "INVALID_GRID") return batch;
		if (batch !== "SOURCE_UNAVAILABLE") batches.push(batch);
	}
	return batches.length === steps ? batches : "SOURCE_UNAVAILABLE";
}

type Position = Readonly<{
	productId: string;
	side: "LONG" | "SHORT";
	quantity: number;
	enteredAt: number;
	stop: number;
}>;
export function resolvePaperStopShadow({
	now,
	publishedAt,
	rows,
}: {
	now: number;
	publishedAt: number;
	rows: readonly ParityRow[];
}) {
	const requests = paperStopShadowRequests(now);
	if (!requests) return "OUTSIDE_WINDOW";
	const closeAt = requests[0]!.req.endTime + 1;
	if (
		!Number.isSafeInteger(publishedAt) ||
		publishedAt < now ||
		publishedAt - now > 45_000 ||
		closeAt + intervalMs - publishedAt < 60_000
	)
		return "EXPIRED";
	if (!Array.isArray(rows) || rows.length !== products.length)
		return "INVALID_STEP";
	const positions: Position[] = [];
	for (const [i, productId] of products.entries()) {
		const row: ParityRow | undefined = rows[i];
		if (row?.productId !== productId || row.closeAt !== closeAt)
			return "INVALID_STEP";
		const { positionQuantity, averagePrice, lastTradeAt } = row;
		if (positionQuantity === 0) {
			if (row.protection !== null || averagePrice !== 0)
				return "INVALID_POSITION";
			continue;
		}
		const protection = normalizePaperPositionProtection(row.protection);
		const side = positionQuantity > 0 ? "LONG" : "SHORT";
		if (
			!Number.isFinite(positionQuantity) ||
			!protection ||
			protection.side !== side ||
			averagePrice !== protection.averagePrice ||
			lastTradeAt === null ||
			lastTradeAt !== protection.enteredAt ||
			lastTradeAt < closeAt - historyMs ||
			lastTradeAt > closeAt + 1 ||
			lastTradeAt % intervalMs > 1
		)
			return "INVALID_POSITION";
		positions.push(
			Object.freeze({
				productId,
				side,
				quantity: Math.abs(positionQuantity),
				enteredAt: lastTradeAt,
				stop: protection.stopLossPrice,
			}),
		);
	}
	return {
		status: positions.length ? "OBSERVE" : "FLAT",
		closeAt,
		positions: Object.freeze(positions),
	} as const;
}
