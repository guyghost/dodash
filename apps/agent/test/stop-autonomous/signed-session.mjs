// Local assembly only. No HTTP, CLI, scheduled entry, ambient fetch, or ability
// to select a different verifier, economic engine, allocation or ARM event.
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createAutonomousSignedDayActor } from "@dodash/models";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { requireProof as check } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { signedJournalFence } from "./control.mjs";
import { boundedRelease } from "./control-limit.mjs";
import { createSignedRuntime } from "./runtime.mjs";
import { consumeSignedDayGrant } from "./signed-admission.mjs";
import { createSignedDayAudit, recoverSignedRuntime } from "./signed-cold.mjs";
import { createSignedJournal } from "./signed-journal.mjs";

export function createSignedDaySession({
	storage,
	now,
	request,
	waitUntil,
	alert,
}) {
	check(
		[now, request, waitUntil, alert].every((f) => typeof f === "function"),
		"INVALID_CONFIG",
	);
	const actor = createAutonomousSignedDayActor().start();
	const state = () => actor.getSnapshot().context.control;
	const counts = {
		alarms: 0,
		pulses: 0,
		alerts: 0,
		requests: 0,
		candidates: 0,
		books: 0,
		publications: 0,
		coldMs: null,
		prefixRevisions: 0,
		suffixRevisions: 0,
	};
	const life = new AbortController();
	let binding, journal, runtime, engine, audit, closing;
	let busy = false;
	function inspect() {
		const { phase, code } = state();
		return {
			environment: "OFFLINE",
			authorization: "NOT_AUTHORIZED",
			phase,
			code,
			counts: { ...counts },
		};
	}
	function advance(type, expected, extra = {}) {
		life.signal.throwIfAborted();
		actor.send({ type, now: now(), ...journal.projection(), ...extra });
		check(state().phase === expected, state().code);
	}
	function halt(code) {
		const reason = [
			"WATCH_LOST",
			"RATE_LIMIT",
			"BUDGET",
			"INCOMPLETE",
			"CONFLICT",
		].includes(code)
			? code
			: "UNCERTAIN";
		actor.send(
			code === "STOP"
				? { type: "STOP", now: now() }
				: { type: "HALT", code: reason, now: now() },
		);
	}
	async function shutdown(code) {
		life.abort();
		try {
			if (runtime) await runtime.control.stop(code);
			else if (journal?.ownsGenesis()) {
				// Only veto our own write, including STOP during either ARM sync.
				try {
					signedJournalFence(storage).veto(code, now());
					await storage.sync();
				} finally {
					await Promise.all([engine?.close(), audit?.close()]);
				}
			}
			halt(code);
			return "STOPPED";
		} catch {
			halt("UNCERTAIN");
			throw Error("UNCERTAIN");
		}
	}
	function stop(code = "STOP") {
		if (state().phase === "ended") return Promise.resolve("COMPLETE");
		closing ??= shutdown(code);
		return closing;
	}
	function attach(replay) {
		const native = replay?.engine ?? createAutonomousEngine();
		engine = {
			...native,
			candidate(batch) {
				counts.candidates++;
				return native.candidate(batch);
			},
			book(quote) {
				counts.books++;
				return native.book(quote);
			},
			publish(step) {
				counts.publications++;
				return native.publish(step);
			},
		};
		audit = createSignedDayAudit(journal, binding, now, () => {
			// Reader loss can happen between alarms. Revoke the session too.
			void stop("UNCERTAIN").catch(() => halt("UNCERTAIN"));
		});
		const follower = audit;
		return createSignedRuntime(
			{
				storage,
				now,
				journal,
				engine,
				replay: replay && { ...replay, engine },
				allocation: binding.payload.allocation,
				request(url, options) {
					life.signal.throwIfAborted();
					counts.requests++;
					return request(url, options);
				},
				alert(challenge, signal) {
					counts.alerts++;
					return alert(challenge, signal);
				},
				audit: {
					...follower,
					checkpoint(head) {
						if (head.state.status === "verifying")
							advance("FINISHED", "verifying");
						return follower.checkpoint(head);
					},
					async cold(signal) {
						const start = performance.now();
						const measure = () => {
							counts.coldMs ??= Math.ceil(performance.now() - start);
						};
						signal.addEventListener("abort", measure, { once: true });
						try {
							const witness = await follower.cold(signal);
							Object.assign(counts, follower.progress());
							return witness;
						} finally {
							signal.removeEventListener("abort", measure);
							measure();
						}
					},
				},
			},
			binding,
			waitUntil,
		);
	}
	async function drive(first) {
		const result = await (first ? runtime.firstSlice() : runtime.alarm());
		if (result === "COMPLETE") {
			const row = storage.sql
				.exec("SELECT phase,root,owner FROM release_slice WHERE singleton=1")
				.toArray()[0];
			const alarm = await storage.getAlarm();
			signedJournalFence(storage).active();
			advance("CLOSED", "ended", {
				alarm,
				closed:
					row?.phase === "COMPLETE" &&
					row.owner === "" &&
					row.root === journal.head().root,
			});
		} else if (result === "STOPPED") halt(journal.head().state.code);
		return result;
	}
	async function start(grant) {
		if (state().phase !== "idle" || life.signal.aborted) return "REFUSED";
		try {
			binding = consumeSignedDayGrant(grant);
			const { release, dossier, event, payload } = binding;
			actor.send({
				type: "INSPECTED",
				now: event.now,
				release,
				dossier,
				allocation: payload.allocation,
			});
			check(state().phase === "pending", "INVALID_CONFIG");
			journal = createSignedJournal(storage, {
				binding,
				now,
				owner: event.manifest.owner,
			});
			await journal.arm(life.signal);
		} catch {
			// Failed acquisition must not stop another owner of this storage.
			journal = undefined;
			actor.send({ type: "FAIL", code: "INVALID_CONFIG", now: now() });
			return "REFUSED";
		}
		try {
			advance("CONFIRMED", "running");
			runtime = attach();
			return await drive(true);
		} catch {
			return stop("UNCERTAIN");
		}
	}
	async function alarm() {
		counts.alarms++;
		if (!runtime || state().phase !== "running" || busy) return "DUPLICATE";
		busy = true;
		try {
			return await drive(false);
		} catch {
			return stop("UNCERTAIN");
		} finally {
			busy = false;
		}
	}
	async function pulse() {
		if (!runtime || state().phase !== "running" || life.signal.aborted)
			return "UNAVAILABLE";
		counts.pulses++;
		try {
			const status = await runtime.supervisor.pulse();
			if (!["WAITING", "HEALTHY"].includes(status)) await stop("WATCH_LOST");
			return status;
		} catch {
			await stop("UNCERTAIN");
			return "UNAVAILABLE";
		}
	}
	async function recover() {
		if (!runtime || busy || life.signal.aborted || state().phase !== "running")
			return "REFUSED";
		busy = true;
		try {
			const head = journal.guard();
			const fence = signedJournalFence(storage);
			fence.waiting(head);
			const replay = await boundedRelease(
				Math.min(120000, head.state.dueAt - now()),
				async (signal) => {
					await audit.flush();
					await Promise.all([audit.close(), engine.close()]);
					signal.throwIfAborted();
					fence.waiting(head);
					journal = createSignedJournal(storage, {
						binding,
						now,
						owner: randomUUID(),
					});
					return recoverSignedRuntime(journal, binding, now(), signal);
				},
				life.signal,
			);
			try {
				advance("RECOVERED", "running");
				runtime = attach(replay);
			} catch (error) {
				await Promise.all([replay.engine.close(), audit.close()]);
				throw error;
			}
			return "RECOVERED";
		} catch {
			return stop("UNCERTAIN");
		} finally {
			busy = false;
		}
	}
	return Object.freeze({
		start,
		alarm,
		recover,
		pulse,
		stop: () => stop(),
		inspect,
	});
}
