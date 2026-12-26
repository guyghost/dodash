// Local C1→C14 witness only. The virtual P2.1w mirror persists a separate
// acknowledgement per event; no P2.1x/y session or transport is opened.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import {
	initialStopMarketRelay,
	marketRelayPublication,
	resolveStopMarketRelay,
} from "@dodash/models";
import { marketClockQuote } from "./paper-stop-market-clock-fixture.mjs";
import {
	computeRelayCandidate,
	relayFill,
} from "./paper-stop-market-relay-engine.mjs";
import {
	relayDigest as hash,
	relayConnector,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import {
	marketWindowPrefix,
	replayMarketPrefix,
} from "./paper-stop-market-replay-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";
export const injectedRoot = hash([
	"P2.1z-injected-v1",
	initialStopMarketRelay(),
]);
export const injectedManifest = hash([
	"P2.1z-injected-v1",
	T,
	"clock-INJECTED",
]);
function check(ok) {
	if (!ok) throw Error("MISMATCH");
}
export function readReplay({ file }, seq) {
	const lines = readFileSync(file, "utf8").split("\n");
	const rows = [];
	for (let i = 0; i < seq; i++) {
		if (!lines[i * 2]) throw Error("INCOMPLETE");
		const row = JSON.parse(lines[i * 2]);
		if (!lines[i * 2 + 1]) throw Error("UNCERTAIN");
		const receipt = JSON.parse(lines[i * 2 + 1]);
		check(receipt.seq === row.seq && receipt.head === row.head);
		rows.push({ ...row, ackAt: receipt.time });
	}
	const start = rows[0]?.event;
	if (start?.type === "START" && start.traceHash) {
		const { expected } = marketWindowPrefix.evidence(dirname(file));
		check(
			start.hash === expected.bookHash &&
				start.sourceHash === expected.sourceHash &&
				start.traceHash === expected.traceHash &&
				start.checkpointHash === expected.checkpointHash,
		);
	}
	if (rows.at(-1)?.event.type === "VERIFIED")
		check(lines.length === 2 * seq + 1 && lines.at(-1) === "");
	return rows;
}
export async function replayStep(previous, row, { file }) {
	const { event, payload, head } = row;
	const state = previous ?? {
		events: [],
		relay: initialStopMarketRelay(),
		candidate: null,
	};
	const { relay, events } = state;
	check(row.manifest === injectedManifest && row.generation === 1);
	if (event.type !== "BEGIN") check(payload === null);
	events.push(event);
	switch (event.type) {
		case "START": {
			const proof = marketWindowPrefix.evidence(dirname(file));
			const { bookHash, ...rest } = proof.expected;
			check(
				same(proof.data.source.responses, windowCandles(T + 60000, 12)) &&
					proof.data.source.start === T + 60000,
			);
			check(
				same(event, {
					type: "START",
					sessionId: "clock-INJECTED",
					now: T + 73205,
					step: await replayMarketPrefix(proof),
					hash: bookHash,
					...rest,
				}),
			);
			break;
		}
		case "BEGIN":
			check(same(payload, relayConnector("control", relay.revision + 1)));
			state.candidate = await computeRelayCandidate(events, payload);
			break;
		case "RESERVE":
			break;
		case "BOOK": {
			const { fill, ...quote } = event;
			check(
				same(
					quote.raw,
					marketClockQuote(quote.slotAt, relay.observer.position, quote.sentAt),
				),
			);
			check(same(fill, await relayFill(relay, quote)));
			break;
		}
		case "RESULT":
			check(
				same(state.candidate, event.step) && hash(event.step) === event.hash,
			);
			state.candidate = null;
			break;
		case "PUBLISH":
			check(
				same(marketRelayPublication(relay), event.book) &&
					hash(event.book) === event.hash,
			);
			break;
		case "VERIFIED":
			check(relay.revision === 14 && relay.hash === event.hash);
			break;
		default:
			throw Error("INVALID_JOURNAL");
	}
	state.relay = resolveStopMarketRelay(relay, event);
	check(!["failed", "halted"].includes(state.relay.status));
	return {
		state,
		head,
		bookHash: hash(
			state.relay.status === "verifying" || state.relay.status === "ended"
				? state.relay.book
				: (state.relay.settledBook ?? state.relay.book),
		),
		published: event.type === "PUBLISH",
		complete: state.relay.status === "ended" && state.relay.code === "MATCH",
	};
}
