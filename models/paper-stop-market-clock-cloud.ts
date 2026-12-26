import {
	initialStopMarketClock,
	resolveStopMarketClock,
} from "./paper-stop-market-clock.js";
import type {
	StopMarketClockCloudAck as Ack,
	StopMarketClockCloudEvent as Event,
	StopMarketClockCloudFailure as Failure,
	StopMarketClockCloudFrame as Frame,
	StopMarketClockCloudState as State,
} from "./paper-stop-market-clock-cloud.types.js";
import {
	relayClose,
	sameJson,
	snapshot,
} from "./paper-stop-market-relay.book.js";
import {
	initialStopMarketRelay,
	resolveStopMarketRelay,
} from "./paper-stop-market-relay.js";

const genesis = "0".repeat(64),
	protocol = "P2.1x-v1";
const hash = (v: unknown): v is string =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== genesis;
const record = (o: unknown): o is Record<string, unknown> =>
	!!o && typeof o === "object" && !Array.isArray(o);
const exact = (o: unknown, ...keys: string[]) =>
	record(o) &&
	Object.keys(o).length === keys.length &&
	keys.every((k) => Object.hasOwn(o, k));
export function initialStopMarketClockCloud(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		mode: null,
		session: "",
		bootId: "",
		seq: 0,
		digest: genesis,
		ack: null,
		relay: initialStopMarketRelay(),
		saleSeq: null,
		prefix: null,
	});
}
function change(
	s: State,
	status: State["status"],
	code: State["code"],
	patch: Partial<State> = {},
): State {
	return Object.freeze({ ...s, ack: null, ...patch, status, code });
}
const fail = (s: State, code: Failure = "INVALID_SEQUENCE") =>
	change(s, "failed", code);
function ready(s: State, e: Extract<Event, { type: "READY" }>) {
	if (s.status !== "reserved") return fail(s);
	if (
		e.protocol !== protocol ||
		typeof e.bootId !== "string" ||
		!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			e.bootId,
		) ||
		typeof e.node !== "string" ||
		!/^22\.\d+\.\d+$/.test(e.node) ||
		!["linux", "darwin"].includes(e.platform) ||
		!["x64", "arm64"].includes(e.arch) ||
		(s.mode === "WALL" &&
			(e.node !== "22.23.3" || e.platform !== "linux" || e.arch !== "x64"))
	)
		return fail(s, "INVALID_FRAME");
	return change(s, "running", "READY", { bootId: e.bootId });
}
function matches(s: State, a: Ack) {
	return (
		a.session === s.session &&
		a.bootId === s.bootId &&
		a.seq === s.seq &&
		a.digest === s.digest
	);
}
function envelope(s: State, e: Extract<Event, { type: "FRAME" | "SEAL" }>) {
	const f = e.frame;
	return (
		e.verified === true &&
		exact(
			f,
			"session",
			"bootId",
			"seq",
			"previous",
			"kind",
			"data",
			"digest",
		) &&
		s.session === f.session &&
		s.bootId === f.bootId &&
		f.seq === s.seq + 1 &&
		f.previous === s.digest &&
		hash(f.digest) &&
		f.digest !== s.digest &&
		e.digest === f.digest
	);
}
// La coquille authentifie les empreintes ; conserver le pas attendu seulement jusqu'au START.
function prefix(s: State, f: Extract<Frame, { kind: "PREFIX" }>) {
	if (f.seq !== 1 || !exact(f.data, "source", "checkpoint", "step", "manifest"))
		return fail(s, "INVALID_FRAME");
	const { source, checkpoint, step, manifest: m } = f.data;
	if (
		!record(source) ||
		source.start !== relayClose + 60000 ||
		!record(checkpoint) ||
		!record(step) ||
		!record(m) ||
		!hash(m.sourceHash) ||
		!hash(m.bookHash) ||
		!hash(m.traceHash) ||
		!hash(m.checkpointHash) ||
		checkpoint.sourceHash !== m.sourceHash
	)
		return fail(s, "INVALID_FRAME");
	const expected = snapshot({
		type: "START",
		sessionId: `clock-${s.mode}`,
		now: relayClose + 73205,
		step,
		sourceHash: m.sourceHash,
		hash: m.bookHash,
		traceHash: m.traceHash,
		checkpointHash: m.checkpointHash,
	} as State["prefix"]);
	return expected
		? change(s, "pending", "PENDING", {
				prefix: expected,
				seq: f.seq,
				digest: f.digest,
			})
		: fail(s, "INVALID_FRAME");
}
function frame(s: State, e: Extract<Event, { type: "FRAME" }>) {
	if (s.status !== "running" || s.seq >= 249) return fail(s);
	const f = e.frame;
	if (!envelope(s, e)) return fail(s, "INVALID_FRAME");
	if (f.kind === "PREFIX") return prefix(s, f);
	if (f.kind !== "RELAY" || f.seq < 2 || !exact(f.data, "event", "payload"))
		return fail(s, "INVALID_FRAME");
	const { event: r, payload } = f.data;
	if (
		!r ||
		(f.seq === 2 ? !sameJson(r, s.prefix) : r.type === "START") ||
		(r.type === "VERIFIED") !== (f.seq === 249) ||
		![
			"START",
			"RESERVE",
			"BOOK",
			"MISS",
			"BEGIN",
			"RESULT",
			"PUBLISH",
			"VERIFIED",
		].includes(r.type) ||
		(r.type === "BEGIN"
			? !Array.isArray(payload) || payload.length !== 4
			: payload !== null)
	)
		return fail(s, "INVALID_FRAME");
	const relay = resolveStopMarketRelay(s.relay, r);
	if (relay.status === "failed")
		return fail(
			s,
			relay.code === "EXPIRED" ||
				relay.code === "MISMATCH" ||
				relay.code === "INVALID_TIME"
				? relay.code
				: "INVALID_FRAME",
		);
	if (relay.status === "halted")
		return relay.code === "INCOMPLETE"
			? change(s, "halted", "INCOMPLETE", { relay })
			: fail(s, "INVALID_FRAME");
	if (r.type === "START" && !relay.observer?.position)
		return fail(s, "INVALID_FRAME");
	const sold = relay.code === "SOLD";
	if (
		sold &&
		(s.saleSeq !== null ||
			r.type !== "BOOK" ||
			r.slotAt !== relayClose + 670000 ||
			r.revision !== 13)
	)
		return fail(s, "INVALID_FRAME");
	return change(s, "pending", "PENDING", {
		prefix: null,
		seq: f.seq,
		digest: f.digest,
		relay,
		saleSeq: sold ? f.seq : s.saleSeq,
	});
}
function seal(s: State, e: Extract<Event, { type: "SEAL" }>) {
	if (
		s.status !== "running" ||
		s.seq !== 249 ||
		!s.ack ||
		!matches(s, s.ack) ||
		s.saleSeq === null ||
		s.relay.code !== "MATCH"
	)
		return fail(s);
	const f = e.frame;
	if (!envelope(s, e) || f.kind !== "SEAL" || !exact(f.data, "trace", "acks"))
		return fail(s, "INVALID_FRAME");
	const { trace, acks } = f.data;
	if (
		!Array.isArray(acks) ||
		acks.length !== 249 ||
		!acks.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1200000)
	)
		return fail(s, "INVALID_TIME");
	if (
		!record(trace) ||
		trace.mode !== s.mode ||
		trace.version !== "P2.1w-v1" ||
		!hash(trace.traceHash) ||
		!hash(trace.journalHash) ||
		!Array.isArray(trace.events) ||
		!Array.isArray(e.events) ||
		trace.events.length !== e.events.length
	)
		return fail(s, "INVALID_JOURNAL");
	let clock = initialStopMarketClock(),
		n = 0;
	for (const [i, event] of e.events.entries()) {
		const row = trace.events[i];
		if (
			!record(row) ||
			!event ||
			clock.status === "ended" ||
			event.type === "RESET"
		)
			return fail(s, "INVALID_JOURNAL");
		if (event.type === "ARM" || event.type === "COMMIT") {
			const ref = row.event;
			if (
				!record(ref) ||
				!exact(ref, "seq", "digest") ||
				ref.seq !== ++n ||
				!hash(ref.digest) ||
				!sameJson(row, { ...event, event: ref }) ||
				!event.event
			)
				return fail(s, "INVALID_JOURNAL");
			// Le premier accusé précède ARM ; celui de chaque événement est inclus dans sa confirmation.
			if (n > 248 || acks[n]! > event.now - event.event.now)
				return fail(s, "INVALID_TIME");
		} else if (!sameJson(event, row)) return fail(s, "INVALID_JOURNAL");
		clock = resolveStopMarketClock(clock, event);
		if (clock.status === "failed")
			return fail(
				s,
				clock.code === "INVALID_TIME" || clock.code === "EXPIRED"
					? clock.code
					: "MISMATCH",
			);
		if (clock.status === "halted") return change(s, "halted", "INCOMPLETE");
		if (
			clock.relay.code === "SOLD" &&
			event.type === "COMMIT" &&
			s.saleSeq !== n + 1
		)
			return fail(s, "MISMATCH");
	}
	if (n !== 248 || clock.code !== "PASS" || !sameJson(clock.relay, s.relay))
		return fail(s, "MISMATCH");
	return change(s, "sealed", "SEALED", { seq: f.seq, digest: f.digest });
}
export function resolveStopMarketClockCloud(s: State, e: Event): State {
	if (["ended", "failed", "halted"].includes(s.status)) return s;
	switch (e.type) {
		case "RESERVE":
			if (s.status !== "idle") return s;
			if (
				!["WALL", "INJECTED"].includes(e.mode) ||
				e.session !== (e.mode === "WALL" ? protocol : "P2.1x-injected-v1")
			)
				return fail(s, "INVALID_FRAME");
			return change(s, "reserved", "RESERVED", {
				mode: e.mode,
				session: e.session,
			});
		case "READY":
			return ready(s, e);
		case "FRAME":
			return frame(s, e);
		case "SYNCED":
			if (s.status !== "pending") return fail(s);
			if (!matches(s, e)) return fail(s, "INVALID_JOURNAL");
			return change(s, "running", "SYNCED", {
				ack: Object.freeze({
					session: s.session,
					bootId: s.bootId,
					seq: s.seq,
					digest: s.digest,
				}),
			});
		case "SEAL":
			return seal(s, e);
		case "STOPPED":
			if (s.status !== "sealed") return fail(s);
			if (e.destroyed !== true) return fail(s, "SHUTDOWN_FAILED");
			return e.verified === true
				? change(s, "ended", "MATCH")
				: fail(s, "INVALID_JOURNAL");
		case "STOP":
			return change(s, "halted", "STOP");
		case "RECOVER":
			return s.status === "idle" ? s : change(s, "halted", "UNCERTAIN");
		case "HALT":
			return change(s, "halted", "INCOMPLETE");
		case "FAIL":
			return fail(
				s,
				[
					"INVALID_SEQUENCE",
					"INVALID_FRAME",
					"INVALID_JOURNAL",
					"INVALID_TIME",
					"EXPIRED",
					"MISMATCH",
					"SHUTDOWN_FAILED",
				].includes(e.code)
					? e.code
					: "INVALID_SEQUENCE",
			);
		case "RESET":
			return s.status === "idle" ? s : fail(s);
		default:
			return fail(s);
	}
}
