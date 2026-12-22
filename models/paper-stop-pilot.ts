import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type { PaperStopCloudEvent } from "./paper-stop-cloud.types.js";
import {
	paperStopShadowRequests,
	resolvePaperStopShadow,
} from "./paper-stop-shadow.js";

// P2.0v impose déjà le départ à partir de +60 s et la préparation en 45 s.
function pilotWindow(now: number) {
	return (
		Number.isSafeInteger(now) &&
		now >= Date.UTC(2026, 11, 22) &&
		now < Date.UTC(2026, 11, 23) &&
		now % ABC_CONTINUOUS.intervalMs <= 120_000
	);
}
export function paperStopPilotRequests(now: number) {
	return pilotWindow(now) ? paperStopShadowRequests(now) : null;
}

export function resolvePaperStopPilot(
	input: Parameters<typeof resolvePaperStopShadow>[0],
) {
	if (!pilotWindow(input.now)) return "OUTSIDE_WINDOW";
	const plan = resolvePaperStopShadow(input);
	if (typeof plan === "string") return plan;
	const publications = ABC_CONTINUOUS.products.map((productId) => {
		const p = plan.positions.find(
			(position) => position.productId === productId,
		);
		return Object.freeze({
			type: "PUBLISH",
			sessionId: `LOCAL-STOP-${productId}`,
			productId,
			revision: 12,
			closeAt: plan.closeAt,
			publishedAt: input.publishedAt,
			position: p
				? Object.freeze({
						side: p.side,
						quantity: p.quantity,
						enteredAt: p.enteredAt,
						stop: p.stop,
					})
				: null,
		} satisfies Extract<PaperStopCloudEvent, { type: "PUBLISH" }>);
	});
	return Object.freeze({ ...plan, publications: Object.freeze(publications) });
}
