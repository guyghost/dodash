import { createHash } from "node:crypto";
import { frameDigest } from "./clock-cloud-wire.mjs";

// Fresh P2.1x synthetic control witnesses, reproduced in clock-cloud-store.test.
// Only the deterministic inputs/decisions are pinned. The sale, its timing and
// the published books are checked by the relay, never substituted from a pin.
const prefix = {
	source: "6b2166beab32a6edda14539e162211165af81531aa3c2d4eb1f92f4e8bb7d8cc",
	checkpoint:
		"8154902c3cf04aadf6186ac37902bda286a8dfc2411946ded2b2df32b9857648",
	step: "942780f514c817837ddee5d11e48a1672c63839e6ff2618048f28e90cb05517c",
	manifest: "74cb455257b43ead781641b6020cb90e9cc791e3bba6cfce12f9e08935a16ddb",
};
const connector = {
	13: "f3ba39d643949ed029a5b4edbb7dd0d122f889a1d112765ca0727d8f55e95cb3",
	14: "cf59a1579b8b84c3b83c5dab362e2ae60b1f1b3021eb0729e9044270e37f8e77",
};
const candidate = {
	13: "43000e95f2c9e0552207599a0f7ea08c5e683991af42ddebf5a0f79e65b00184",
	14: "5355889b77b459d6181e953c0d48dfe8eedeaeca5586c3ab8907d585e87487a2",
};
export const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function check(ok) {
	if (!ok) throw Error("INVALID_FRAME");
}
function keys(value, names) {
	check(
		value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.keys(value).length === names.length &&
			names.every((k) => Object.hasOwn(value, k)),
	);
}
const slot = [
	"productId",
	"enteredAt",
	"slotAt",
	"generation",
	"revision",
	"parentHash",
];
const shapes = {
	START: [
		"sessionId",
		"step",
		"hash",
		"sourceHash",
		"checkpointHash",
		"traceHash",
	],
	RESERVE: slot,
	BOOK: [...slot, "raw", "receivedAt", "sentAt", "fill"],
	MISS: slot,
	BEGIN: ["connectorHash"],
	RESULT: ["step", "hash", "token"],
	PUBLISH: ["book", "hash", "token"],
	VERIFIED: ["hash"],
};
function quote(relay, e) {
	// The shared Node fixture transitively imports worker_threads. Check the
	// fixed wire levels here, not the execution price or any indicator.
	const p = relay.observer.position;
	const hit = e.slotAt === Date.UTC(2026, 11, 26, 12) + 670000;
	const best = Math.floor(p.stop) + (hit ? 0 : 2);
	const level = (px, sz) => ({ px: String(px), sz: String(sz), n: 1 });
	check(
		digest(e.raw) ===
			digest({
				coin: p.productId.slice(0, -4),
				time: e.sentAt,
				levels: [[level(best, 1), level(best - 1, 20)], [level(best + 1, 20)]],
			}),
	);
	check(hit ? e.fill !== null : e.fill === null);
}
function relayData(state, data) {
	keys(data, ["event", "payload"]);
	const { event: e, payload } = data;
	check(Object.hasOwn(shapes, e.type));
	keys(e, ["type", "now", ...shapes[e.type]]);
	if (e.type === "BEGIN")
		check(
			e.connectorHash === connector[state.relay.revision + 1] &&
				digest(payload) === e.connectorHash,
		);
	else check(payload === null);
	if (e.type === "START")
		check(
			e.sessionId === `clock-${state.mode}` &&
				e.sourceHash === prefix.source &&
				e.checkpointHash === prefix.checkpoint &&
				e.traceHash ===
					"4a1cb477e725870ffe3df083241715fc59769d23e320dd971b8cae7d22fd6cf6" &&
				e.hash === prefix.step &&
				digest(e.step) === e.hash,
		);
	if (e.type === "RESULT")
		check(e.hash === candidate[e.token.revision] && digest(e.step) === e.hash);
	if (e.type === "PUBLISH") check(digest(e.book) === e.hash);
	if (e.type === "BOOK") quote(state.relay, e);
}
const timing = {
	ARM: ["event"],
	COMMIT: ["event"],
	WAKE: [],
	LAUNCH: ["launchedAt"],
	DELIVER: ["launchedAt", "workerAt", "startedAt", "finishedAt", "deliveredAt"],
};
function expand(state, frames, data) {
	keys(data, ["trace", "acks"]);
	const { trace, acks } = data;
	keys(trace, ["version", "mode", "journalHash", "events", "traceHash"]);
	const { traceHash, ...body } = trace;
	check(
		body.version === "P2.1w-v1" &&
			body.mode === state.mode &&
			digest(body) === traceHash,
	);
	check(
		frames.length === 249 &&
			Array.isArray(acks) &&
			acks.length === frames.length &&
			acks.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1200000),
	);
	const rows = frames.slice(1).map((f) => f.data);
	check(
		body.journalHash ===
			digest([rows.map((r) => r.event), rows.map((r) => r.payload)]),
	);
	let seq = 0;
	check(
		Array.isArray(body.events) &&
			body.events[0]?.type === "ARM" &&
			body.events.at(-1)?.event?.seq === 248,
	);
	const events = body.events.map((entry) => {
		check(Object.hasOwn(timing, entry.type));
		keys(entry, ["type", "now", "civil", ...timing[entry.type]]);
		if (entry.type !== "ARM" && entry.type !== "COMMIT") return entry;
		check((seq === 0) === (entry.type === "ARM"));
		const { event } = rows[seq++];
		keys(entry.event, ["seq", "digest"]);
		check(entry.event.seq === seq && entry.event.digest === digest(event));
		// Prefix ACK predates the clock origin. Each subsequent transport duration
		// must fit in the measured decision -> durable confirmation interval.
		check(acks[seq] <= entry.now - event.now);
		return { ...entry, event };
	});
	check(seq === rows.length);
	return events;
}
export function frameEvent(state, frames, frame, sealing) {
	try {
		keys(frame, [
			"session",
			"bootId",
			"seq",
			"previous",
			"kind",
			"data",
			"digest",
		]);
		const hash = frameDigest(frame);
		check(hash === frame.digest);
		if (sealing) {
			check(frame.kind === "SEAL");
			return {
				type: "SEAL",
				frame,
				digest: hash,
				events: expand(state, frames, frame.data),
				verified: true,
			};
		}
		if (frame.kind === "PREFIX") {
			keys(frame.data, Object.keys(prefix));
			for (const name of Object.keys(prefix))
				check(digest(frame.data[name]) === prefix[name]);
		} else {
			check(frame.kind === "RELAY");
			relayData(state, frame.data);
		}
		return { type: "FRAME", frame, digest: hash, verified: true };
	} catch {
		throw Error("INVALID_FRAME");
	}
}
