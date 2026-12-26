import { fork } from "node:child_process";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { createStopMarketRelayActor } from "@dodash/models";
import {
	relayFill,
	relayPublication,
	verifyRelay,
} from "./paper-stop-market-relay-engine.mjs";
import {
	relayDigest as hash,
	relayConnector,
	relayQuote,
	relayScenarios,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import { openMarketRelay } from "./paper-stop-market-relay-store.mjs";
import { marketWindowPrefix } from "./paper-stop-market-replay-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

function check(ok) {
	if (!ok) throw Error("INVALID_JOURNAL");
}
const clock = () => process.hrtime.bigint();
// hrtime is monotonic on the same host. Record both endpoints in the worker as
// well as IPC delivery: a busy parent cannot turn queued mail into overlap.
async function calculate(events, connector, observe) {
	const launched = clock();
	const child = fork(
		new URL("./paper-stop-market-relay-worker.mjs", import.meta.url),
		[],
		{
			execArgv: ["--no-experimental-fetch"],
			env: {},
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			timeout: 120000,
		},
	);
	const us = (t) => Number(t - launched) / 1000;
	let started, finished, received, step;
	const readings = [];
	const ready = Promise.withResolvers();
	const done = new Promise((resolve) => {
		child.on("error", () => {
			ready.resolve(false);
			resolve(false);
		});
		child.on("message", (m) => {
			const at = clock();
			if (m.started) {
				started = BigInt(m.started);
				ready.resolve(true);
			} else {
				received = at;
				finished = BigInt(m.finished);
				step = m.step;
			}
		});
		child.once("close", (code) => {
			ready.resolve(false);
			resolve(code === 0);
		});
	});
	try {
		child.send({ events, connector });
		if (!(await ready.promise)) throw Error("INVALID_STEP");
		if (!(await observe(readings))) return null;
		if (
			!(await done) ||
			!step ||
			!(launched <= started && started <= finished && finished <= received)
		)
			throw Error("INVALID_STEP");
		const overlap = readings.some(
			(r) => started <= r.reserve && r.receipt <= finished,
		);
		return {
			step,
			timing: {
				revision: step.book.revision,
				verdict: !readings.length ? "FLAT" : overlap ? "OVERLAP" : "NO_OVERLAP",
				startUs: us(started),
				finishUs: us(finished),
				deliveryUs: us(received),
				observations: readings.map((r) => ({
					slotMs: r.slotAt - T,
					reserveUs: us(r.reserve),
					receiptUs: us(r.receipt),
				})),
			},
		};
	} finally {
		if (child.exitCode === null) child.kill();
		await done;
	}
}
function startEvent(dir, name) {
	const {
		data,
		trace,
		expected: { bookHash, ...proof },
	} = marketWindowPrefix.evidence(dir);
	check(
		data.source.start === T + 60000 &&
			same(data.source.responses, windowCandles(T + 60000, 12)),
	);
	return {
		type: "START",
		sessionId: name,
		now: T + 73205,
		step: trace[11],
		hash: bookHash,
		...proof,
	};
}
function summary(store) {
	const state = store.read(),
		events = store.events();
	const select = (type) => events.filter((e) => e.type === type);
	const observations = select("BOOK"),
		results = select("RESULT"),
		published = select("PUBLISH");
	return {
		code: state.code,
		revision: state.revision,
		events: events.length,
		reservations: select("RESERVE").length,
		books: observations.length,
		relayBooks: [300000, 600000].map(
			(d) =>
				observations.filter(
					(e) => e.slotAt >= T + d && e.slotAt < T + d + 69264,
				).length,
		),
		sales: observations
			.filter((e) => e.fill)
			.map((e) => ({ revision: e.revision, slotMs: e.slotAt - T })),
		begins: select("BEGIN").length,
		steps: published.map((p, i) => {
			const candidate = results[i].step;
			const rejected = !same(candidate.book, p.book);
			return {
				revision: p.book.revision,
				rejected,
				candidateOperations: candidate.operations.length,
				effectiveNativeOperations: rejected ? 0 : candidate.operations.length,
				hash: p.hash,
			};
		}),
		verified: select("VERIFIED")[0]?.hash ?? null,
		journalHash: hash([events, store.payloads()]),
	};
}
export async function marketRelaySegment(dir, name, phase) {
	check(
		Object.hasOwn(relayScenarios, name) &&
			["direct", "cut", "resume"].includes(phase),
	);
	const first = startEvent(dir, name),
		resume = phase === "resume";
	const file = join(
		dir,
		`${name}-${phase === "direct" ? "direct" : "restart"}.sqlite`,
	);
	const store = openMarketRelay(file, { resume });
	const actor = createStopMarketRelayActor().start(),
		timings = [];
	let s = store.read();
	function parity() {
		const snap = actor.getSnapshot();
		check(snap.value === s.status && same(snap.context.control, s));
	}
	function send(event, payload = null) {
		s = store.append(event, payload);
		actor.send(event);
		parity();
	}
	async function observe(until, readings) {
		while (s.nextAt !== null && s.nextAt < until) {
			const {
				nextAt: slotAt,
				revision,
				generation,
				hash: parentHash,
				observer: { position },
			} = s;
			const key = {
				productId: position.productId,
				enteredAt: position.enteredAt,
				slotAt,
				revision,
				generation,
				parentHash,
			};
			const reserve = clock();
			send({ type: "RESERVE", now: slotAt, ...key });
			if (s.code !== "RESERVED") return false;
			const now = slotAt + 100;
			if (name === "gap" && slotAt === T + relayScenarios.gap * 1000) {
				send({ type: "MISS", now, ...key });
				return false;
			}
			const raw = relayQuote(name, slotAt, position);
			readings?.push({ reserve, receipt: clock(), slotAt });
			const quote = {
				type: "BOOK",
				...key,
				raw,
				sentAt: slotAt + 5,
				receivedAt: now,
				now,
			};
			send({ ...quote, fill: await relayFill(s, quote) });
			if (
				s.status === "halted" ||
				(phase === "cut" && s.code === "SOLD" && s.status === "watching")
			)
				return false;
		}
		return true;
	}
	try {
		if (resume) {
			const events = store.events();
			check(same(events[0], first));
			for (const e of events) actor.send(e);
			parity();
		} else send(first);
		while (s.status === "watching" || s.status === "ready") {
			const close = s.closeAt + 300000;
			if (s.status === "watching") {
				if (!(await observe(close + 60000))) break;
				const connector = relayConnector(name, s.revision + 1);
				send(
					{ type: "BEGIN", now: close + 60000, connectorHash: hash(connector) },
					connector,
				);
				if (s.status !== "computing") break;
				const result = await calculate(store.events(), connector, (readings) =>
					observe(close + 68000, readings),
				);
				if (!result) break;
				const { step, timing } = result;
				timings.push(timing);
				send({
					type: "RESULT",
					now: close + 68000,
					token: s.token,
					step,
					hash: hash(step),
				});
			}
			const now = close + 69264;
			if (!(await observe(now))) break;
			let book;
			try {
				book = relayPublication(store.events());
			} catch (e) {
				if (e.message !== "CONFLICT") throw e;
				book = s.candidate.book;
			}
			send({ type: "PUBLISH", now, token: s.token, book, hash: hash(book) });
			if (phase === "cut" && s.status === "watching") break;
		}
		if (s.status === "verifying") {
			const verified = await verifyRelay(dir, store.events(), store.payloads());
			send({ type: "VERIFIED", now: s.lastAt, hash: verified });
		}
		return {
			timings,
			report: summary(store),
			cut: s.status === "watching" ? s.code : null,
		};
	} catch (error) {
		if (!["ended", "failed", "halted"].includes(s.status)) {
			const code = [
				"MISMATCH",
				"INVALID_SOURCE",
				"INVALID_STEP",
				"INVALID_JOURNAL",
			].includes(error.message)
				? error.message
				: "INVALID_STEP";
			send({ type: "FAIL", now: s.lastAt, code });
		}
		throw error;
	} finally {
		actor.stop();
		store.close();
	}
}
