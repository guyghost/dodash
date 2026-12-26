import { createHash } from "node:crypto";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

export const T = Date.UTC(2026, 11, 26, 12);
export const relayDigest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Times in seconds relative to the synthetic close of 12. A retained position
// must not lose the 14 slots between each close and the next publication.
export const relayScenarios = Object.freeze({
	control: null,
	native: null,
	before: 295,
	waiting: 330,
	maintain: 365,
	reversal: 365,
	renewed: 370,
	second: 665,
	gap: 305,
	thin: 365,
});
export function relayConnector(name, revision) {
	if (!Object.hasOwn(relayScenarios, name) || ![13, 14].includes(revision))
		throw Error("INVALID_SOURCE");
	const reversal = name === "native" || name === "reversal";
	const original = windowCandles(T + 60000, 13);
	function flat(last) {
		return {
			...last,
			t: last.t + 300000,
			T: last.T + 300000,
			o: last.c,
			h: last.c,
			l: last.c,
		};
	}
	return original.map(([prior, bar]) => {
		const next = reversal ? bar : flat(prior);
		return revision === 13 ? [prior, next] : [next, flat(next)];
	});
}
export function relayQuote(name, slotAt, position) {
	const hit = slotAt === T + relayScenarios[name] * 1000;
	const best = Math.floor(position.stop) + (hit ? 0 : 2);
	const level = (p, sz) => ({ px: String(p), sz: String(sz), n: 1 });
	return {
		coin: position.productId.slice(0, -4),
		time: slotAt + 30,
		levels: [
			[level(best, 1), level(best - 1, hit && name === "thin" ? 1 : 20)],
			[level(best + 1, 20)],
		],
	};
}
