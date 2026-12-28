import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopAutonomous, STOP_DAY } from "@dodash/models";
import { isEarlyJournal } from "#early-journal";
import { isSignedJournal } from "#signed-journal";
import { autonomousBatch } from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	requireProof as check,
	createAccounts,
	digest,
	emptyBook,
	products,
	projectPositions,
	simulationPlan,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { settleAutonomousQuote } from "../../scripts/paper-stop-autonomous-quote.mjs";
import { createAutonomousTransport } from "../../scripts/paper-stop-autonomous-transport.mjs";
import { createReleaseControl } from "./control.mjs";
import { createReleaseWatch } from "./watch.mjs";

// Internal only. Bind the economic loop to a privately acquired journal, never
// a caller's event, date, allocation, or a switch on an HTTP request.
export function createEarlyRuntime(ports, binding, waitUntil) {
	check(isEarlyJournal(ports.journal, binding), "INVALID_CONFIG");
	const first = ports.journal.guard();
	const { state } = first;
	const { row } = ports.journal.confirmedRow(1);
	const { event, payload } = binding;
	const simulated = event.type === "SIMULATE";
	const config = simulated ? event : event.manifest;
	check(
		state.mode === "EARLY" &&
			state.simulated === simulated &&
			state.run === config.run &&
			state.hash === config.hash &&
			state.startAt === config.startAt &&
			same(row.event, event) &&
			same(row.payload, payload) &&
			same(ports.allocation, payload.allocation) &&
			!ports.collector &&
			typeof waitUntil === "function" &&
			typeof ports.request === "function" &&
			ports.audit,
		"INVALID_CONFIG",
	);
	return runtime(
		ports,
		{ startAt: config.startAt, delayMs: STOP_DAY.wakeDelayMs },
		first,
		waitUntil,
	);
}

// A single owner serializes durable changes; network I/O and the native decision
// run outside the queue so that neither can hold up the next L2 reservation.
export function createAutonomousRuntime(ports) {
	const plan = simulationPlan("DAY");
	const first = ports.journal.guard();
	const { state } = first;
	check(
		state.simulated && state.hash === digest(plan) && state.run === plan.run,
		"INVALID_CONFIG",
	);
	return runtime(ports, plan, first);
}

// Internal economic loop, never an admission endpoint. The signed coordinator
// owns the consumed grant and the authenticated journal. Check the acquired
// journal and its confirmed first row again before using any transport.
export function createSignedRuntime(ports, binding, waitUntil) {
	check(isSignedJournal(ports.journal, binding), "INVALID_CONFIG");
	const { manifest } = binding.event;
	const first = ports.journal.guard();
	const { state } = first;
	const { row } = ports.journal.confirmedRow(1);
	check(
		!state.simulated &&
			state.mode === "DAY" &&
			state.run === manifest.run &&
			state.hash === manifest.hash &&
			state.startAt === manifest.startAt &&
			same(row.event, binding.event) &&
			same(row.payload, binding.payload) &&
			same(ports.allocation, binding.payload.allocation) &&
			!ports.collector &&
			typeof waitUntil === "function" &&
			typeof ports.request === "function" &&
			ports.audit,
		"INVALID_CONFIG",
	);
	return runtime(
		ports,
		{ startAt: manifest.startAt, delayMs: STOP_DAY.wakeDelayMs },
		first,
		waitUntil,
	);
}

function runtime(
	{
		storage,
		journal,
		engine,
		now,
		allocation,
		request,
		collector,
		alert,
		replay,
		audit,
	},
	plan,
	first,
	waitUntil,
) {
	const { owner } = first;
	check(same(allocation, journal.allocation), "BUDGET");
	check(
		replay
			? same(replay.control, first.state) &&
					replay.engine === engine &&
					replay.head === first.root
			: first.seq === 1,
		"INVALID_CONFIG",
	);
	const ctx = replay ?? {
		accounts: createAccounts(),
		book: null,
		engine,
		prior: null,
	};
	let queue = Promise.resolve(),
		job,
		ready,
		reservation,
		failed;
	let raw = {},
		changed = Promise.withResolvers();
	function notify() {
		changed.resolve();
		changed = Promise.withResolvers();
	}
	function serial(fn) {
		const task = queue.then(fn).finally(notify);
		queue = task.catch(async (error) => {
			try {
				await control.stop(error.message);
			} catch {
				failed = true;
			}
		});
		return task;
	}
	const control = createReleaseControl({
		storage,
		read: journal.projection,
		now,
		veto: (code, at) =>
			journal.veto(
				code === "STOP" || code === "RATE_LIMIT"
					? { type: code, now: at }
					: { type: "HALT", code, now: at },
			),
		cancel: (code) => transport.close(code),
		destroy: () => Promise.all([engine.close(), audit?.close()]),
	});
	const supervisor = createReleaseWatch({
		read: journal.projection,
		alert,
		stop: control.stop,
		now,
		renew: (head, until, signal) =>
			serial(() => {
				signal.throwIfAborted();
				control.guard();
				return journal.renew(head, until);
			}),
	});
	function state() {
		const head = control.guard();
		return journal.guard(head).state;
	}
	async function send(input, payload = null) {
		state();
		const { state: next } = await journal.append(
			{ ...input, owner, now: now() },
			payload,
		);
		check(next.owner === owner, next.code);
		return next;
	}
	const transport = createAutonomousTransport({
		startAt: plan.startAt,
		now,
		allocation,
		request,
		collector,
		history: journal.history(),
		otherConnections: 2,
		reserve(group) {
			check(reservation && same(group, reservation.group), "INVALID_JOURNAL");
			reservation.commit = journal.reserveGroup(reservation.events, group);
			return reservation.commit;
		},
		check: (attempt) => state().inFlight.some((a) => same(a, attempt)),
		deliver: (attempt, quote) => serial(() => receive(attempt, quote)),
		halt: (code) =>
			journal.head().state.code === "COMPLETE" ? undefined : control.stop(code),
	});
	async function dispatch() {
		const before = state(),
			at = now();
		if (engine.matches) check(engine.matches(before), "CONFLICT");
		const events = [];
		if (
			["waiting", "watching"].includes(before.status) &&
			before.revision < STOP_DAY.count &&
			at >= before.closeAt + plan.delayMs
		)
			events.push({
				type: "RESERVE",
				revision: before.revision + 1,
				owner,
				now: at,
			});
		if (before.nextAt !== null && at >= before.nextAt)
			events.push({
				type: "RESERVE_L2",
				slotAt: before.nextAt,
				owner,
				now: at,
			});
		if (!events.length) return;
		const projected = events.reduce(resolvePaperStopAutonomous, before);
		check(projected.owner === owner, projected.code);
		const group = projected.inFlight.slice(before.inFlight.length);
		reservation = { events, group };
		try {
			transport.dispatch(group);
			check(reservation.commit, transport.reason() ?? "BUDGET");
			await reservation.commit;
		} finally {
			reservation = null;
		}
	}
	async function receive(attempt, quote) {
		const s = state();
		check(
			s.inFlight.some((a) => same(a, attempt)),
			"INVALID_JOURNAL",
		);
		if (attempt.family === "L2") {
			const thin = await settleAutonomousQuote(
				ctx,
				state,
				send,
				attempt,
				quote,
			);
			if (thin) await send(thin.event, thin.payload);
		} else {
			const { productId, sentAt, receivedAt } = quote;
			const revision = attempt.revision;
			const next = await send(
				{ type: "RESULT", revision, productId, sentAt, receivedAt, ok: true },
				{ raw: quote.raw },
			);
			raw[productId] = quote.raw;
			if (!next.inFlight.some((a) => a.family === "CANDLE")) {
				const inputs = products.map((id) => raw[id]);
				const batch = autonomousBatch(
					plan.startAt,
					revision,
					inputs,
					ctx.prior,
				);
				const { token } = await send({
					type: "GRID_VERIFIED",
					revision,
					hash: digest(batch),
				});
				const parent = engine.parent();
				check(token.parentHash === (parent ? digest(parent) : emptyBook));
				state();
				raw = {};
				ctx.prior = inputs;
				job = engine
					.candidate(batch)
					.then((step) => {
						const deliveredAt = now();
						return serial(async () => {
							check(same(state().token, token));
							ready = { step, token, deliveredAt };
							await publish();
						});
					})
					.catch((error) => control.stop(error.message))
					.catch(() => {
						failed = true;
					});
			}
		}
		await publish();
	}
	async function publish() {
		if (!ready || transport.reason()) return;
		const s = state();
		if (s.inFlight.length || (s.nextAt !== null && s.nextAt <= now())) return;
		const { step, token, deliveredAt } = ready;
		ready = null;
		await send(
			{ type: "CANDIDATE", token, hash: digest(step), deliveredAt },
			{ step },
		);
		const merged = state().late !== null;
		const book = await engine.publish(step);
		ctx.accounts.publication(step, book, merged);
		await send(
			{
				type: "PUBLISH",
				token,
				hash: digest(book),
				positions: projectPositions(book),
				decidedAt: now(),
				merged,
			},
			{ book },
		);
		ctx.book = book;
		if (audit)
			audit
				.checkpoint(journal.guard())
				.catch(() => control.stop("UNCERTAIN"))
				.catch(() => {
					failed = true;
				});
	}
	async function finish(signal, guard) {
		check(audit, "INCOMPLETE");
		await engine.close();
		guard();
		await send(
			{ type: "FINISH" },
			{ accounts: ctx.accounts.summary(ctx.book) },
		);
		const head = journal.guard();
		const early = await audit.checkpoint(head);
		// The signed verifier must close both readers inside the final proof.
		// Historical simulation instead closes its follower before cold startup.
		if (!waitUntil) await audit.close();
		guard();
		const { ackRoot, ...cold } = await audit.cold(signal);
		check(same(early, cold) && same(head, guard()), "MISMATCH");
		const result = await journal.append(
			{
				type: "RECONCILED",
				owner,
				verified: true,
				hash: cold.bookHash,
				now: now(),
			},
			{ early, cold, ackRoot, closed: true },
		);
		check(result.state.code === "COMPLETE", "UNCERTAIN");
		return null;
	}
	async function drain() {
		await transport.drain();
		await job;
		await queue;
		if (failed) throw Error("UNCERTAIN");
	}
	// Drive exactly one due group plus every L2 obligation while the group or
	// calculation is outstanding. Sleep only until a confirmed change or the
	// absolute next deadline. Yield the next safe point to a durable alarm.
	// A signed slice starts early. Supervision is driven by a separate port;
	// never spend a 500 ms dispatch window waiting for an alert receipt.
	const leadMs = 1000;
	async function work({ signal, guard, deadline }) {
		const { state: initial } = guard();
		if (!waitUntil) {
			check(
				["WAITING", "HEALTHY"].includes(await supervisor.pulse()),
				"WATCH_LOST",
			);
		} else if (initial.dueAt > now() && initial.dueAt <= now() + leadMs) {
			check(
				initial.dueAt < deadline,
				initial.dueAt === initial.watchUntil ? "WATCH_LOST" : "UNCERTAIN",
			);
			await waitUntil(initial.dueAt, signal);
			guard();
			check(now() >= initial.dueAt, "INVALID_TIME");
		}
		await serial(dispatch);
		for (;;) {
			await queue;
			const s = guard().state;
			if (!s.inFlight.length && ["waiting", "watching"].includes(s.status)) {
				if (s.revision === STOP_DAY.count) return finish(signal, guard);
				const at = now();
				if (s.dueAt > at) {
					const wake = waitUntil ? Math.max(at + 1, s.dueAt - leadMs) : s.dueAt;
					return Math.min(wake, at + 60000);
				}
			}
			if (s.nextAt !== null && s.nextAt <= now()) {
				await serial(dispatch);
				continue;
			}
			const ms = Math.min(deadline, s.dueAt) - now();
			check(ms >= 0, "INCOMPLETE");
			const wake = changed;
			const timer = setTimeout(wake.resolve, Math.max(1, ms));
			signal.addEventListener("abort", wake.resolve, { once: true });
			try {
				await wake.promise;
			} finally {
				clearTimeout(timer);
				signal.removeEventListener("abort", wake.resolve);
				if (changed === wake) notify();
			}
		}
	}
	return Object.freeze({
		supervisor,
		control,
		firstSlice: () => control.slice(1, work),
		alarm: () => control.alarm(work),
		...(waitUntil ? {} : { tick: () => serial(dispatch), drain }),
	});
}
