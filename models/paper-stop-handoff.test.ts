import { expect, it } from "vitest";
import { STOP_DAY } from "./paper-stop-day.js";
import { resolvePaperStopHandoff as decide } from "./paper-stop-handoff.js";

const slotAt = STOP_DAY.firstDueAt;
const input = { slotAt, publishedAt: slotAt + 1, renewed: true };
it("V1: a publication at dispatch or earlier owns only unsent slots", () => {
	for (const delay of [0, 1, 5]) {
		const event = { ...input, publishedAt: slotAt + delay };
		expect(decide(event)).toBe("RENEW");
		expect(decide({ ...event, renewed: false })).toBe("CANCEL");
		expect(decide({ ...event, receivedAt: slotAt + 75 })).toBe("INVALID_TIME");
	}
});
it("V1: retain a prior response only before publication, never resend a lost or late one", () => {
	const event = { ...input, publishedAt: slotAt + 76 };
	expect(decide(event)).toBe("BEFORE");
	expect(decide({ ...event, receivedAt: slotAt + 75 })).toBe("BEFORE");
	for (const receivedAt of [null, slotAt + 76, slotAt + 77])
		expect(decide({ ...event, receivedAt })).toBe("MISS");
});
it("V1: reject invalid clocks and stop at midnight", () => {
	for (const patch of [
		{ slotAt: slotAt + 1 },
		{ publishedAt: NaN },
		{ slotAt: -5000 },
		{ receivedAt: slotAt + 4 },
	])
		expect(decide({ ...input, ...patch })).toBe("INVALID_TIME");
	const end = STOP_DAY.endAt;
	expect(decide({ ...input, slotAt: end, publishedAt: end + 60001 })).toBe(
		"CLOSED",
	);
	expect(
		decide({
			...input,
			slotAt: end - 5000,
			publishedAt: end + 60001,
			receivedAt: end,
		}),
	).toBe("MISS");
});
