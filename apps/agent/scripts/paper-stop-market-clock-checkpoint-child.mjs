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

const [, , dir, mode] = process.argv;
function check(ok) {
	if (!ok) throw Error("MISMATCH");
}
async function open(start) {
	const proof = marketWindowPrefix.evidence(dir);
	const { bookHash, ...roots } = proof.expected;
	const sourceAt = T + 60000;
	check(
		same(proof.data.source, {
			start: sourceAt,
			responses: windowCandles(sourceAt, 12),
		}),
	);
	const expected = {
		type: "START",
		now: T + 73205,
		sessionId: `clock-${mode}`,
		step: proof.trace[11],
		hash: bookHash,
		...roots,
	};
	check(same(start, expected) && hash(start.step) === bookHash);
	const step = await replayMarketPrefix(proof);
	check(same(step, start.step));
	const verified = { ...expected, step };
	const state = resolveStopMarketRelay(initialStopMarketRelay(), verified);
	check(state.status === "watching" && state.revision === 12 && state.observer);
	return { start: verified, state, filesHash: hash(proof.files) };
}

// Only this child retains the recomputed C12. The producer's second copy of
// START must agree, but is never used as the economic parent of C13.
async function freeze(checkpoint, events, payloads) {
	check(
		Array.isArray(events) &&
			events.length === 247 &&
			Array.isArray(payloads) &&
			payloads.length === 247,
	);
	check(hash(marketWindowPrefix.evidence(dir).files) === checkpoint.filesHash);
	check(
		same(events[0], checkpoint.start) &&
			hash(events[0].step) === checkpoint.start.hash &&
			payloads[0] === null,
	);
	events[0] = checkpoint.start;
	let { state } = checkpoint;
	let candidate = null,
		books = 0,
		reservations = 0,
		sales = 0;
	for (let i = 1; i < events.length; i++) {
		const event = events[i],
			payload = payloads[i];
		if (event.type !== "BEGIN") check(payload === null);
		switch (event.type) {
			case "BEGIN": {
				const connector = relayConnector("control", state.revision + 1);
				check(
					same(payload, connector) && hash(connector) === event.connectorHash,
				);
				// Freeze the computation at BEGIN, before any intervening sale.
				candidate = await computeRelayCandidate(
					events.slice(0, i + 1),
					payload,
				);
				break;
			}
			case "RESERVE":
				reservations++;
				break;
			case "BOOK": {
				const { fill, ...quote } = event;
				check(
					same(
						event.raw,
						marketClockQuote(
							event.slotAt,
							state.observer.position,
							event.sentAt,
						),
					),
				);
				check(same(fill, await relayFill(state, quote)));
				if (fill !== null) sales++;
				books++;
				break;
			}
			case "RESULT":
				check(
					candidate &&
						same(candidate, event.step) &&
						hash(candidate) === event.hash &&
						hash(event.step) === event.hash,
				);
				candidate = null;
				break;
			case "PUBLISH": {
				const book = marketRelayPublication(state);
				check(
					book &&
						same(book, event.book) &&
						hash(book) === event.hash &&
						hash(event.book) === event.hash,
				);
				break;
			}
			default:
				throw Error("MISMATCH");
		}
		state = resolveStopMarketRelay(state, event);
		check(state.status !== "failed" && state.status !== "halted");
	}
	check(
		books === 120 &&
			reservations === 120 &&
			sales === 1 &&
			state.rejected &&
			state.fill &&
			state.status === "verifying" &&
			state.revision === 14 &&
			events.at(-1).type === "PUBLISH" &&
			Object.values(state.book.exposure).every((value) => value === 0),
	);
	return hash(state.book);
}

const abort = () => process.exit(1);
if (
	process.argv.length !== 4 ||
	!["INJECTED", "WALL"].includes(mode) ||
	!process.connected ||
	typeof globalThis.fetch !== "undefined" ||
	// Even with fork({env:{}}), CoreFoundation injects its encoding on macOS
	// and Node 22 --permission disables io_uring on Linux. No inherited config.
	!process.permission ||
	process.permission.has("fs.write") ||
	Object.keys(process.env).some((key) => {
		if (process.platform === "darwin") return key !== "__CF_USER_TEXT_ENCODING";
		return !(
			process.platform === "linux" &&
			key === "UV_USE_IO_URING" &&
			process.env[key] === "0"
		);
	})
)
	abort();
process.once("disconnect", abort);
process.once("error", abort);
let checkpoint,
	busy = false;
process.on("message", async (message, handle) => {
	if (busy || handle) abort();
	busy = true;
	try {
		const text = JSON.stringify(message);
		check(
			Buffer.byteLength(text) <= 40 * 1024 * 1024 &&
				same(JSON.parse(text), message),
		);
		if (!checkpoint) {
			check(same(message, { type: "OPEN", start: message.start }));
			checkpoint = await open(message.start);
			process.send(
				{ type: "CHECKPOINT", hash: checkpoint.start.hash },
				(error) => {
					if (error) abort();
					busy = false;
				},
			);
		} else {
			const { events, payloads } = message;
			check(same(message, { type: "FREEZE", events, payloads }));
			const digest = await freeze(checkpoint, events, payloads);
			process.send({ type: "CAUGHT_UP", hash: digest }, (error) =>
				process.exit(error ? 1 : 0),
			);
		}
	} catch {
		if (!process.connected) abort();
		process.send({ type: "VETO", code: "MISMATCH" }, abort);
	}
});
