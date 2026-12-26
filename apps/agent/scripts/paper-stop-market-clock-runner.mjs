import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { createStopMarketClockActor } from "@dodash/models";
import { checkpointSupervisor } from "./paper-stop-market-clock-checkpoint.mjs";
import { marketClockQuote } from "./paper-stop-market-clock-fixture.mjs";
import { marketClockEffects } from "./paper-stop-market-clock-time.mjs";
import {
	readClockTrace,
	writeClockTrace,
} from "./paper-stop-market-clock-trace.mjs";
import {
	relayFill,
	relayPublication,
	verifyRelay,
} from "./paper-stop-market-relay-engine.mjs";
import {
	relayDigest as hash,
	relayConnector,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";
import { marketWindowPrefix } from "./paper-stop-market-replay-engine.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const database = (dir) => join(dir, "relay.sqlite");
const running = (s) => ["running", "verifying"].includes(s.status);
function check(ok) {
	if (!ok) throw Error("INVALID_JOURNAL");
}
function confirmedRows(dir, relay) {
	const db = openMarketRelay(database(dir), { readOnly: true });
	let events, payloads;
	try {
		check(same(db.read(), relay));
		events = db.events();
		payloads = db.payloads();
	} finally {
		db.close();
	}
	return { events, payloads };
}
async function recheck(dir, relay, signal) {
	const { events, payloads } = confirmedRows(dir, relay);
	if (events.at(-1)?.type === "VERIFIED") {
		events.pop();
		payloads.pop();
	}
	return verifyRelay(dir, events, payloads, signal);
}
export async function verifyClockRun(dir, signal) {
	const trace = readClockTrace(dir);
	if (trace.state.status === "ended") {
		const verified = await recheck(dir, trace.state.relay, signal);
		if (
			verified !== trace.state.relay.hash ||
			readClockTrace(dir).traceHash !== trace.traceHash
		)
			throw Error("MISMATCH");
	}
	return trace;
}

// Only the wall entry point creates the monotonic origin. Injected effects can
// never produce a WALL session, even with a fully authenticated native replay.
export function runMarketClock(dir, signal) {
	return startMarketClock(dir, signal);
}
export function runDurableMarketClock(dir, signal, mirror) {
	check(typeof mirror === "function");
	return startMarketClock(dir, signal, mirror);
}
async function startMarketClock(dir, signal, mirror, early) {
	check(typeof globalThis.fetch === "undefined");
	mkdirSync(dir, { mode: 0o700 });
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), dir);
	signal.throwIfAborted();
	return session(dir, "WALL", marketClockEffects, signal, mirror, early);
}
export function runInjectedMarketClock(
	dir,
	effects,
	signal = new AbortController().signal,
	mirror,
) {
	return session(dir, "INJECTED", () => effects, signal, mirror);
}
async function checkpointRun(options, run) {
	const early = checkpointSupervisor(options);
	try {
		const proof = await run(early);
		check(proof.state.code === "PASS");
		return { proof, checkpoint: early.result() };
	} finally {
		await early.close();
	}
}
export function runCheckpointMarketClock(dir, signal, mirror, identity) {
	const progress = (event, at) => console.log(JSON.stringify({ event, at }));
	return checkpointRun(
		{ dir, signal, mirror, identity, mode: "WALL", now: Date.now, progress },
		(early) => startMarketClock(dir, early.signal, early.confirm, early),
	);
}
export function runInjectedCheckpointMarketClock(
	dir,
	effects,
	signal,
	mirror,
	identity,
	progress = () => {},
) {
	return checkpointRun(
		{
			dir,
			signal,
			mirror,
			identity,
			mode: "INJECTED",
			now: () => effects.sample().now,
			progress,
		},
		(early) =>
			session(
				dir,
				"INJECTED",
				() => effects,
				early.signal,
				early.confirm,
				early,
			),
	);
}
async function session(dir, mode, makeEffects, signal, mirror, early) {
	const {
		data,
		files,
		trace,
		expected: { bookHash, ...proof },
	} = marketWindowPrefix.evidence(dir);
	check(
		data.source.start === T + 60000 &&
			same(data.source.responses, windowCandles(T + 60000, 12)),
	);
	const start = {
		type: "START",
		sessionId: `clock-${mode}`,
		now: T + 73205,
		step: trace[11],
		hash: bookHash,
		...proof,
	};
	// Prefix preparation and transfer do not consume the first observation slot.
	if (mirror) {
		await mirror("PREFIX", files);
		signal.throwIfAborted();
	}
	const store = openMarketRelay(database(dir));
	const actor = createStopMarketClockActor().start(),
		events = [],
		jobs = [];
	let job,
		delivery,
		candidate,
		s = actor.getSnapshot().context.control;
	const clock = makeEffects();
	const sample = () => clock.sample();
	function send(event) {
		events.push(event);
		actor.send(event);
		const snap = actor.getSnapshot();
		s = snap.context.control;
		check(snap.value === s.status);
	}
	let uncertain = false;
	async function commit(event, payload = null) {
		const relay = store.append(event, payload);
		if (mirror) {
			// Only the durable ACK is a confirmation. Never send another frame if
			// the journal may already have advanced without an acknowledgement.
			uncertain = true;
			await mirror("RELAY", { event, payload });
			uncertain = false;
		}
		send({
			type: event.type === "START" ? "ARM" : "COMMIT",
			...sample(),
			event,
		});
		if (running(s) || s.status === "ended") check(same(s.relay, relay));
	}
	function wake() {
		send({ type: "WAKE", ...sample() });
	}
	async function startJob() {
		const { revision, closeAt } = s.relay,
			connector = relayConnector("control", revision + 1);
		await commit(
			{ type: "BEGIN", now: closeAt + 360000, connectorHash: hash(connector) },
			connector,
		);
		if (!running(s) || signal.aborted) return;
		const frozen = store.events();
		if (sample().now > closeAt + 360500) {
			send({ type: "FAIL", code: "EXPIRED", ...sample() });
			return;
		}
		job = clock.launch(frozen, connector);
		jobs.push(job);
		job.done.then(
			(value) => {
				delivery = value;
			},
			() => {
				delivery = { ok: false };
			},
		);
		send({ type: "LAUNCH", launchedAt: job.launchedAt, ...sample() });
	}
	async function observe() {
		const {
			nextAt: slotAt,
			observer: { position },
			hash: parentHash,
			generation,
			revision,
		} = s.relay;
		const key = {
			productId: position.productId,
			enteredAt: position.enteredAt,
			slotAt,
			parentHash,
			generation,
			revision,
		};
		await commit({ type: "RESERVE", ...key, now: s.lastAt });
		if (!running(s) || signal.aborted) return;
		const sentAt = sample().now;
		if (sentAt > slotAt + 500) {
			await commit({ type: "MISS", ...key, now: sentAt });
			return;
		}
		const raw = marketClockQuote(slotAt, position, sentAt);
		if (clock.transport) await clock.transport(slotAt);
		const receivedAt = sample().now;
		if (signal.aborted) return;
		const quote = {
			type: "BOOK",
			...key,
			sentAt,
			receivedAt,
			now: receivedAt,
			raw,
		};
		const fill = await relayFill(s.relay, quote);
		if (!signal.aborted) await commit({ ...quote, fill, now: sample().now });
	}
	async function publish() {
		const book = relayPublication(store.events()),
			digest = hash(book);
		// Recheck the next slot *after* rebuilding the publication. If it is now
		// overdue, the old parent must serve it and this proposed merge is discarded.
		wake();
		if (s.action === "PUBLISH")
			await commit({
				type: "PUBLISH",
				now: s.lastAt,
				token: s.relay.token,
				book,
				hash: digest,
			});
	}
	async function step() {
		if (signal.aborted) {
			send({ type: "STOP", ...sample() });
			return;
		}
		if (delivery) {
			const { ok, step: result, ...timing } = delivery;
			delivery = null;
			job = null;
			if (!ok) {
				send({ type: "FAIL", code: "UNCERTAIN", ...sample() });
				return;
			}
			candidate = result;
			send({ type: "DELIVER", ...timing, ...sample() });
			if (!running(s)) return;
		}
		wake();
		if (!running(s)) return;
		switch (s.action) {
			case "WAIT":
				return clock.wait(s.dueAt, job, signal);
			case "BEGIN":
				return startJob();
			case "RESERVE":
				return observe();
			case "RESULT": {
				const digest = hash(candidate);
				await commit({
					type: "RESULT",
					now: sample().now,
					token: s.relay.token,
					step: candidate,
					hash: digest,
				});
				candidate = null;
				return;
			}
			case "PUBLISH":
				return publish();
			case "VERIFY": {
				const verified = early
					? await early.verify(() => confirmedRows(dir, s.relay))
					: await recheck(dir, s.relay, signal);
				if (!signal.aborted)
					await commit({ type: "VERIFIED", now: sample().now, hash: verified });
				return;
			}
			default:
				throw Error("INVALID_SEQUENCE");
		}
	}
	try {
		await commit(start);
		try {
			while (running(s)) await step();
		} catch (error) {
			if (uncertain) throw Error("UNCERTAIN");
			if (signal.aborted) send({ type: "STOP", ...sample() });
			else {
				const code = [
					"INVALID_JOURNAL",
					"INVALID_SEQUENCE",
					"MISMATCH",
				].includes(error.message)
					? error.message
					: "INVALID_STEP";
				send({ type: "FAIL", code, ...sample() });
			}
		}
		const durable = store.read();
		if (!["ended", "failed", "halted"].includes(durable.status)) {
			const now = Math.max(durable.lastAt, sample().now);
			await commit(
				s.status === "halted"
					? { type: "STOP", now }
					: {
							type: "FAIL",
							now,
							code: s.code === "INVALID_TRACE" ? "INVALID_JOURNAL" : s.code,
						},
			);
		}
	} finally {
		actor.stop();
		store.close();
		await Promise.all(jobs.map((j) => j.cancel()));
	}
	writeClockTrace(dir, mode, events);
	return readClockTrace(dir);
}
