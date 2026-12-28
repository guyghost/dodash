// The private owner supplies the clock, independent watch and lifecycle ports.
// A simulation is a different journal origin, never an option on an ARM request.
import { createAutonomousEarlyActor } from "@dodash/models";
import { signedJournalFence } from "./control.mjs";
import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { createEarlyAudit, recoverEarlyRuntime } from "./early-audit.mjs";
import { createEarlyJournal } from "./early-journal.mjs";
import { createEarlyRuntime } from "./runtime.mjs";
import { check } from "./wire.mjs";

// Only the independently observed staging/qualification records are accepted.
// The signed packet does not choose those records or the watch/market ports.
function coordinator(records, binding, now, restoring) {
	const actor = createAutonomousEarlyActor();
	function advance(type, phase, fields = {}) {
		actor.send({ type, generation: 1, now: now(), ...fields });
		check(actor.getSnapshot().context.control.phase === phase, "INVALID_PROOF");
	}
	const {
		event: { manifest: m, evidence },
		payload,
		plan,
	} = binding;
	const { workerVersion, image, run, hash, owner, watchUntil } = m;
	const { challenge, qualificationHash } = payload;
	check(
		records?.length === 3 &&
			records[0]?.type === "STAGED" &&
			records[1]?.type === "DEPLOYED" &&
			records[2]?.type === "QUALIFIED",
	);
	actor.start();
	try {
		for (const record of records) actor.send(record);
		const s = actor.getSnapshot().context.control;
		check(
			s.phase === "planned" &&
				s.codeHash === m.codeHash &&
				s.configHash === payload.configHash &&
				s.plan.qualifiedAt === m.qualifiedAt,
		);
		advance("INSPECTED", "pending", {
			...(restoring ? { now: binding.event.now } : {}),
			workerVersion,
			image,
			qualificationHash,
			reservations: evidence.reservations,
			plan,
			hash,
			owner,
			challenge,
			watchUntil,
			protocol: "P2.1z10-v1",
			profile: payload.allocation.profile,
			verified: true,
			exclusive: true,
			embargo: true,
			approved: true,
		});
	} catch (error) {
		actor.stop();
		throw error;
	}
	const ref = ({ owner, root }) => ({
		run,
		hash,
		owner,
		root,
		confirmed: true,
	});
	let finishRoot;
	return {
		armed(head, at = now()) {
			check(head.state.code === "ARMED");
			advance("CONFIRMED", "running", {
				...ref(head),
				now: at,
				seq: head.seq,
				armed: true,
				simulated: head.state.simulated,
			});
		},
		recovered(head, previousOwner, at = now()) {
			advance("RECOVERED", "running", { ...ref(head), previousOwner, now: at });
		},
		finishing(head) {
			const { publications, decisions } = head.state.summary;
			advance("FINISHED", "verifying", {
				...ref(head),
				publications,
				decisions,
			});
			finishRoot = head.root;
		},
		closed(head, alarm) {
			advance("CLOSED", "sealed", {
				run,
				hash,
				finishRoot,
				matched: true,
				closed: true,
				owner: head.state.owner,
				alarm,
				inFlight: head.state.inFlight.length,
				instances: 0,
			});
		},
		halt(code) {
			actor.send(
				code === "STOP"
					? { type: "STOP", generation: 1, now: now() }
					: {
							type: "HALT",
							code: [
								"RATE_LIMIT",
								"WATCH_LOST",
								"BUDGET",
								"INCOMPLETE",
								"CONFLICT",
							].includes(code)
								? code
								: "UNCERTAIN",
							generation: 1,
							now: now(),
						},
			);
			actor.stop();
		},
	};
}

export function createEarlySession({
	storage,
	binding,
	records,
	now,
	waitUntil,
	request,
	alert,
	openEngines,
	stopped,
	restoring = false,
}) {
	const { event, payload } = binding;
	const manifest = event.manifest ?? event;
	const life = new AbortController();
	const fence = signedJournalFence(storage);
	const actor =
		event.type === "ARM" ? coordinator(records, binding, now, restoring) : null;
	let journal,
		runtime,
		engines,
		audit,
		closing,
		busy = false,
		closed = false;
	let generation = 1;
	function projection() {
		return journal?.projection();
	}
	async function shutdown(code) {
		life.abort();
		actor?.halt(code);
		try {
			if (runtime) await runtime.control.stop(code);
			else if (journal?.ownsGenesis()) {
				fence.veto(code, now());
				await storage.sync();
				await journal.veto(
					code === "STOP"
						? { type: code, now: now() }
						: { type: "HALT", code: "UNCERTAIN", now: now() },
				);
			}
		} finally {
			await engines?.close();
		}
		check(stopped() && (await storage.getAlarm()) === null, "UNCERTAIN");
		return "STOPPED";
	}
	function stop(code = "STOP") {
		if (closed) return Promise.resolve("COMPLETE");
		closing ??= shutdown(code);
		return closing;
	}
	async function open(owner) {
		life.signal.throwIfAborted();
		fence.active();
		engines = await openEngines(
			{
				run: manifest.run,
				owner,
				manifestHash: manifest.hash,
				generation,
				qualifiedAt: manifest.qualifiedAt,
			},
			life.signal,
		);
		if (life.signal.aborted) {
			await engines.close();
			throw Error("STOP");
		}
		fence.active();
	}
	function attachRuntime(replay) {
		const group = engines;
		const follower = createEarlyAudit({
			journal,
			binding,
			lanes: [group.first, group.second],
			now,
			onFailure: (code) => {
				void stop(code).catch(() => {});
			},
		});
		audit = follower;
		return createEarlyRuntime(
			{
				storage,
				journal,
				engine: group.producer,
				replay,
				allocation: payload.allocation,
				now,
				request,
				alert,
				audit: {
					...follower,
					checkpoint(head) {
						if (head.state.status === "verifying") actor?.finishing(head);
						return follower.checkpoint(head);
					},
					async close() {
						try {
							await follower.close();
						} finally {
							await group.close();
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
			const { head, confirmed } = projection();
			const [row] = storage.sql
				.exec("SELECT phase,root,owner FROM release_slice WHERE singleton=1")
				.toArray();
			const alarm = await storage.getAlarm();
			fence.active();
			check(
				confirmed &&
					head.state.code === "COMPLETE" &&
					head.owner === "" &&
					head.state.owner === null &&
					row?.phase === "COMPLETE" &&
					row.root === head.root &&
					row.owner === "" &&
					stopped() &&
					alarm === null,
				"UNCERTAIN",
			);
			actor?.closed(head, alarm);
			closed = true;
		} else if (result === "STOPPED") return stop(journal.head().state.code);
		return result;
	}
	async function start() {
		if (restoring || journal || busy || life.signal.aborted) return "REFUSED";
		busy = true;
		try {
			journal = createEarlyJournal(storage, {
				binding,
				now,
				owner: manifest.owner,
			});
			await journal.arm(life.signal);
			actor?.armed(journal.guard());
			await open(manifest.owner);
			runtime = attachRuntime();
			return await drive(true);
		} catch (error) {
			if (!journal?.ownsGenesis()) return "REFUSED";
			return stop(error.message);
		} finally {
			busy = false;
		}
	}
	async function alarm() {
		if (!runtime || busy || closed || life.signal.aborted) return "DUPLICATE";
		busy = true;
		try {
			return await drive(false);
		} catch (error) {
			return stop(error.message);
		} finally {
			busy = false;
		}
	}
	// On eviction the authenticated ARM and each prior ownership transition are
	// replayed at their original timestamps. This rebuilds coordinator state only;
	// only recoverEarlyRuntime's full verification can acquire the writer.
	function restoreCoordinator(head) {
		check(
			actor &&
				head.seq > 0 &&
				head.seq <= 2048 &&
				head.state.mode === "EARLY" &&
				!head.state.simulated &&
				!head.state.inFlight.length &&
				["waiting", "watching"].includes(head.state.status),
			"UNCERTAIN",
		);
		let owner = manifest.owner;
		for (let i = 1; i <= head.seq; i++) {
			const { row, ack } = journal.confirmedRow(i);
			if (i === 1) {
				check(row.event.type === "ARM" && row.state.code === "ARMED");
				actor.armed({ ...row, owner }, ack.time);
			} else if (row.event.type === "RECOVER") {
				check(row.state.code === "RECOVERED");
				actor.recovered({ ...row, owner: row.state.owner }, owner, ack.time);
				generation++;
				owner = row.state.owner;
			}
		}
		check(head.owner === owner);
	}
	async function recover() {
		const cold = restoring && !journal;
		if ((!runtime && !cold) || busy || closed || life.signal.aborted)
			return "REFUSED";
		busy = true;
		try {
			const owner = crypto.randomUUID();
			if (cold) journal = createEarlyJournal(storage, { binding, now, owner });
			const head = cold ? journal.head() : journal.guard();
			fence.waiting(head);
			await boundedRelease(
				Math.min(
					120000,
					head.state.dueAt - now(),
					head.state.watchUntil - now(),
				),
				async (signal) => {
					if (cold) {
						check(
							journal.projection().confirmed &&
								(await storage.getAlarm()) === fence.waiting(head).at,
						);
						restoreCoordinator(head);
					} else {
						await audit.flush();
						await audit.close();
						await engines.close();
					}
					check(stopped() && withinRelease(signal), "UNCERTAIN");
					fence.waiting(head);
					generation++;
					await open(owner);
					check(withinRelease(signal), "EXPIRED");
					if (!cold)
						journal = createEarlyJournal(storage, { binding, now, owner });
					const replay = await recoverEarlyRuntime(
						journal,
						binding,
						engines.producer,
						now,
						signal,
					);
					check(withinRelease(signal), "EXPIRED");
					actor?.recovered(journal.guard(), head.owner);
					runtime = attachRuntime(replay);
				},
				life.signal,
			);
			return "RECOVERED";
		} catch (error) {
			return stop(error.message);
		} finally {
			busy = false;
		}
	}
	async function pulse() {
		if (!runtime || closed || life.signal.aborted) return "UNAVAILABLE";
		const status = await runtime.supervisor.pulse();
		if (!["WAITING", "HEALTHY"].includes(status)) await stop("WATCH_LOST");
		return status;
	}
	return Object.freeze({
		start,
		alarm,
		pulse,
		stop,
		recover,
		projection,
		flush: () => audit.flush(),
	});
}
