import { isDeepStrictEqual as same, types } from "node:util";
import {
	createAutonomousNetworkActor,
	inspectAutonomousNetwork,
	resolveAutonomousNetwork,
	STOP_DAY,
	verifyAutonomousNetworkDeparture,
} from "@dodash/models";
import {
	autonomousMarketBody,
	autonomousMarketUrl,
	decodeAutonomousMarketBytes,
	readAutonomousMarketBytes,
	validateAutonomousMarketResult,
} from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	requireProof as check,
	digest,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createNetworkStore } from "./network-store.mjs";

const failures = new Set([
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"MISMATCH",
	"EXPIRED",
]);
const halts = new Set([
	"STOP",
	"RATE_LIMIT",
	"WATCH_LOST",
	"BUDGET",
	"UNCERTAIN",
	"INCOMPLETE",
]);
const reason = (code) =>
	failures.has(code) || halts.has(code) ? code : "UNCERTAIN";
function monotone(clock) {
	let last = 0;
	return () => {
		const t = clock();
		check(
			Number.isSafeInteger(t) && t >= last && t <= 8640000000000000,
			"INVALID_TIME",
		);
		last = t;
		return t;
	};
}
function transition(actor, event, expected) {
	actor.send(event);
	const state = actor.getSnapshot().context.control;
	check(state.phase === expected, state.code);
	return state;
}

// Local capability channel only. A link can delay or lose a command/receipt but
// cannot mint either: both identities are scoped to one call. This models an
// authenticated exchange, not authentication for a remote deployment.
async function exchange(link, command, signal, execute) {
	let entered = false,
		closed = false,
		receipt,
		reply;
	async function accept(value) {
		signal.throwIfAborted();
		check(!entered && !closed && value === command, "MISMATCH");
		entered = true;
		reply = await execute();
		receipt = Object.freeze({
			keyHash: command.keyHash,
			routeHash: command.routeHash,
			sentAt: reply.sentAt,
		});
		return receipt;
	}
	const lost = Promise.withResolvers();
	const cancel = () => lost.reject(Error("STOP"));
	signal.addEventListener("abort", cancel, { once: true });
	try {
		signal.throwIfAborted();
		const result = await Promise.race([
			link(command, accept, signal),
			lost.promise,
		]);
		check(receipt && receipt === result, "MISMATCH");
		return reply;
	} finally {
		closed = true;
		signal.removeEventListener("abort", cancel);
	}
}

// Neither a listener nor a default request port. The target and observations
// come from the test harness, never from a market command or receipt.
export function createNetworkCollector({
	db,
	proof,
	target,
	observe,
	now,
	collectorNow,
	checkOwner,
	link,
	request,
}) {
	check(
		[observe, now, collectorNow, checkOwner, link, request].every(
			(fn) => typeof fn === "function",
		),
		"INVALID_CONFIG",
	);
	const clock = monotone(now),
		departure = monotone(collectorNow);
	function inspect(p, t, at) {
		const observed = observe();
		check(![p, t, observed].some(types.isProxy), "BUDGET");
		const result = inspectAutonomousNetwork(p, t, observed, at);
		check(result.code === "VERIFIED", "BUDGET");
		return result.allocation;
	}
	const allocation = inspect(proof, target, clock());
	const pin = Object.freeze({ ...proof }),
		destination = Object.freeze({ ...target });
	const { run, routeHash, skewMs } = pin;
	const store = createNetworkStore(db, { run, routeHash, allocation });
	const controller = new AbortController();
	let veto = store.inspect().code,
		group = [];
	function stop(input = "STOP") {
		if (veto) return veto;
		veto = reason(input);
		let stoppedAt;
		try {
			stoppedAt = clock();
		} catch {
			veto = "INVALID_TIME";
		}
		try {
			veto = store.stop(veto, stoppedAt);
		} catch {
			veto = "UNCERTAIN";
			throw Error(veto);
		} finally {
			controller.abort();
		}
		return veto;
	}
	function guard(at) {
		if (veto) throw Error(veto);
		const status = store.inspect();
		if (status.stopped) throw Error(status.code);
		check(same(inspect(pin, destination, at), allocation), "BUDGET");
	}
	function reserve(entries) {
		try {
			const at = clock();
			guard(at);
			group = store.reserve(entries, at);
			check(same(group, entries), "INVALID_JOURNAL");
			return group;
		} catch (error) {
			throw Error(stop(error.message));
		}
	}
	async function read(input, ownerSignal) {
		const actor = createAutonomousNetworkActor().start();
		const cancel = () => {
			try {
				stop("STOP");
			} catch {
				/* Already aborted and vetoed. */
			}
		};
		const { signal } = controller;
		let at = 0;
		try {
			if (ownerSignal.aborted) cancel();
			ownerSignal.addEventListener("abort", cancel, { once: true });
			at = clock();
			guard(at);
			check(
				input &&
					!types.isProxy(input) &&
					Reflect.ownKeys(input).length === 7 &&
					Object.values(Object.getOwnPropertyDescriptors(input)).every(
						(d) => d.enumerable && Object.hasOwn(d, "value"),
					),
				"INVALID_JOURNAL",
			);
			const attempt = group.find((a) => same(a, input));
			check(attempt, "INVALID_JOURNAL");
			const keyHash = digest([run, routeHash, attempt]);
			transition(
				actor,
				{ type: "OPEN", now: at, attempt, run, routeHash, keyHash },
				"reserved",
			);
			const command = Object.freeze({ run, routeHash, keyHash, attempt });
			const options = {
				method: "POST",
				headers: { "content-type": "application/json" },
				redirect: "error",
				credentials: "omit",
				signal,
				body: JSON.stringify(autonomousMarketBody(STOP_DAY.startAt, attempt)),
			};
			const dispatchedAt = clock();
			at = dispatchedAt;
			transition(
				actor,
				{ type: "DISPATCH", now: dispatchedAt, keyHash },
				"pending",
			);
			const { bytes, sentAt } = await exchange(
				link,
				command,
				signal,
				async () => {
					const claimedAt = clock();
					guard(claimedAt);
					check(store.claim(attempt, claimedAt) === true, "UNCERTAIN");
					// Last synchronous checks after the durable claim; no await before POST.
					guard(clock());
					check(checkOwner(attempt) === true, "WATCH_LOST");
					signal.throwIfAborted();
					const sentAt = departure();
					// A queued command cannot claim a departure before its durable claim.
					const timing = verifyAutonomousNetworkDeparture(
						attempt,
						claimedAt,
						sentAt,
						skewMs,
					);
					check(timing === "VALID", timing);
					const response = await request(autonomousMarketUrl, options);
					if (response?.status === 429) {
						stop("RATE_LIMIT");
						void response.body?.cancel().catch(() => {});
						throw Error("RATE_LIMIT");
					}
					const bytes = await readAutonomousMarketBytes(response, signal);
					return { bytes, sentAt };
				},
			);
			at = clock();
			guard(at);
			const event = {
				type: "RESULT",
				now: at,
				routeHash,
				keyHash,
				sentAt,
				skewMs,
			};
			// Preview the clock and identity before parsing. Do not mark RECORDED
			// until the entire anonymous response has passed the market validator.
			const preview = resolveAutonomousNetwork(
				actor.getSnapshot().context.control,
				event,
			);
			check(preview.phase === "ended", preview.code);
			const { slotAt, productId } = attempt;
			validateAutonomousMarketResult(STOP_DAY.startAt, attempt, {
				slotAt,
				productId,
				receivedAt: at,
				sentAt: sentAt + skewMs,
				raw: decodeAutonomousMarketBytes(bytes),
			});
			check(store.confirm(attempt, event) === true, "UNCERTAIN");
			const { earliestAt, latestAt, receivedAt } = transition(
				actor,
				event,
				"ended",
			);
			return {
				response: {
					status: 200,
					redirected: false,
					body: new Blob([bytes]).stream(),
				},
				sentAt,
				earliestAt,
				latestAt,
				receivedAt,
			};
		} catch (error) {
			try {
				stop(error.message);
			} catch {
				/* A lost STOP confirmation is terminal. */
			}
			const code = veto ?? "UNCERTAIN";
			actor.send(
				failures.has(code)
					? { type: "FAIL", code, now: at }
					: { type: code, now: at },
			);
			throw Error(code);
		} finally {
			ownerSignal?.removeEventListener?.("abort", cancel);
			actor.stop();
		}
	}
	return Object.freeze({
		allocation,
		reserve,
		read,
		stop,
		inspect: store.inspect,
	});
}
