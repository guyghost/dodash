import { expect, it } from "vitest";
import {
	initialPaperStopContinuity,
	resolveBoundedPaperStopContinuity,
	resolveDayStopContinuity,
} from "./paper-stop-continuity.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const productId = grid.products[0];
const init = () => initialPaperStopContinuity(productId);
function publication(revision: number) {
	const closeAt = grid.startAt + revision * grid.intervalMs;
	return {
		type: "PUBLISH" as const,
		productId,
		revision,
		closeAt,
		publishedAt: closeAt + grid.publicationDelayMs,
		position: {
			side: "LONG" as const,
			quantity: 1,
			enteredAt: grid.firstClose,
			stop: 95,
		},
	};
}
it("pins the day to its own grid without extending the two legacy cutoffs", () => {
	for (const n of [2, 4] as const) {
		let state = init();
		for (let i = 1; i <= n; i++)
			state = resolveBoundedPaperStopContinuity(state, publication(i), n);
		expect(state.status).toBe("watching");
		expect(
			resolveBoundedPaperStopContinuity(state, publication(n + 1), n).status,
		).toBe("failed");
		expect(resolveDayStopContinuity(state, publication(n + 1)).status).toBe(
			"failed",
		);
	}
	expect(resolveDayStopContinuity(init(), publication(2)).status).toBe(
		"failed",
	);
	expect(
		resolveDayStopContinuity(init(), {
			...publication(1),
			publishedAt: grid.firstDueAt,
		}).status,
	).toBe("failed");
});
it("settles the terminal publication without adding missed observations after midnight", () => {
	let state = init();
	for (let i = 1; i <= 288; i++)
		state = resolveDayStopContinuity(state, publication(i));
	expect(state).toMatchObject({
		revision: 288,
		endAt: grid.endAt,
		fast: { nextAt: null, misses: 287 * 60 - 13 },
		slow: { nextAt: null, misses: 287 * 20 - 5 },
	});
	expect(resolveDayStopContinuity(state, publication(289)).status).toBe(
		"failed",
	);
});
