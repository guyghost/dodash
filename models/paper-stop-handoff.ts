import { STOP_DAY } from "./paper-stop-day.js";

/** Planned dispatch in this fixture only. Never a grace period for late sends. */
export const STOP_HANDOFF_DELAY_MS = 5;
type Input = Readonly<{
	slotAt: number;
	publishedAt: number;
	renewed: boolean;
	// Only supplied for an attempt already made under the prior publication.
	receivedAt?: number | null;
}>;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function resolvePaperStopHandoff({
	slotAt,
	publishedAt,
	renewed,
	receivedAt,
}: Input) {
	const send = slotAt + STOP_HANDOFF_DELAY_MS;
	if (
		!time(slotAt) ||
		!time(send) ||
		slotAt % STOP_DAY.observers.FAST_5 !== 0 ||
		!time(publishedAt) ||
		typeof renewed !== "boolean" ||
		(receivedAt != null && (!time(receivedAt) || receivedAt < send))
	)
		return "INVALID_TIME";
	if (send >= STOP_DAY.endAt) return "CLOSED";
	if (send >= publishedAt) {
		if (receivedAt !== undefined) return "INVALID_TIME";
		return renewed ? "RENEW" : "CANCEL";
	}
	if (
		receivedAt === null ||
		(receivedAt !== undefined &&
			receivedAt >= Math.min(publishedAt, STOP_DAY.endAt))
	)
		return "MISS";
	return "BEFORE";
}
