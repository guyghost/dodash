import { DurableObject } from "cloudflare:workers";
import {
	createReconciliationTrialActor,
	type ReconciliationTrialEvent as Event,
	initialReconciliationTrial,
	RESTORE_DELAY_MS,
	resolveReconciliationTick,
	resolveReconciliationTrial,
	resolveReconciliationWake,
	type ReconciliationTrialState as State,
} from "@dodash/models";
import { bounded, runContainer } from "./container-runtime.js";
import { createInterlockTrial, readInterlockExit } from "./interlock-cloud.js";
import { CloudAccounting } from "./reconcile-cloud.js";
import { journal, verify } from "./restore-journal.js";
import { RestoreTrace } from "./restore-transfer.js";

interface Env {
	PROBE: DurableObjectNamespace<ContainerProbe>;
	PROBE_AT?: string;
}
const singleton = "P2.1o-v1";
const deny = () => new Response(null, { status: 403 });
const log = (event: string, code: string) =>
	console.log(JSON.stringify({ event, code, at: Date.now() }));
function check(ok: unknown): asserts ok {
	if (!ok) throw Error("INVALID_TRIAL");
}
const sync = (storage: DurableObjectStorage) =>
	bounded(8000, () => storage.sync());
function ledger(storage: DurableObjectStorage) {
	const { sql } = storage;
	sql.exec(
		"CREATE TABLE IF NOT EXISTS trial_log(seq INTEGER PRIMARY KEY,event TEXT NOT NULL,state TEXT NOT NULL) STRICT",
	);
	function replay() {
		let state = initialReconciliationTrial(),
			seq = 0;
		for (const row of sql
			.exec<{ seq: number; event: string; state: string }>(
				"SELECT seq,event,state FROM trial_log ORDER BY seq LIMIT 11",
			)
			.toArray()) {
			check(row.seq === ++seq && seq <= 10);
			const next = resolveReconciliationTrial(state, JSON.parse(row.event));
			check(next !== state && JSON.stringify(next) === row.state);
			state = next;
		}
		return { state, seq };
	}
	return {
		current: () => replay().state,
		async append(event: Event, status: State["status"]) {
			const next = storage.transactionSync(() => {
				const { state, seq } = replay();
				const actor = createReconciliationTrialActor().start();
				try {
					for (const row of sql
						.exec<{ event: string }>("SELECT event FROM trial_log ORDER BY seq")
						.toArray())
						actor.send(JSON.parse(row.event));
					actor.send(event);
					const snapshot = actor.getSnapshot();
					const result = snapshot.context.control;
					check(
						snapshot.status !== "error" &&
							result.status === status &&
							state.status !== status,
					);
					sql.exec(
						"INSERT INTO trial_log VALUES(?,?,?)",
						seq + 1,
						JSON.stringify(event),
						JSON.stringify(result),
					);
					return result;
				} finally {
					actor.stop();
				}
			});
			await sync(storage);
			log("TRIAL", next.code);
			return next;
		},
	};
}
async function settle(container: Container, body: string, trace: RestoreTrace) {
	return bounded(20000, async (signal) => {
		const response = await container
			.getTcpPort(8080)
			.fetch("http://localhost:8080/settle", {
				method: "POST",
				body,
				signal,
				redirect: "error",
			});
		return trace.receive(response, signal);
	});
}
export class ContainerProbe extends DurableObject<Env> {
	#active = false;
	override fetch() {
		return deny();
	}
	async probe(tick: number) {
		return this.#dispatch(tick);
	}
	override async alarm(info?: AlarmInvocationInfo) {
		if (info) log("P2.1o", (await this.#dispatch(null, info)).code);
	}
	async #dispatch(tick: number | null, info?: AlarmInvocationInfo) {
		const at = this.env.PROBE_AT;
		if (
			!at ||
			!this.ctx.id.equals(this.env.PROBE.idFromName(singleton)) ||
			(tick !== null &&
				resolveReconciliationTick(at, tick, Date.now()) !== "ADMIT")
		)
			return { code: "NOT_AUTHORIZED" };
		if (this.#active) return { code: "IN_PROGRESS" };
		this.#active = true;
		const trace = new RestoreTrace();
		try {
			return await this.#execute(at, tick, trace, info);
		} catch {
			trace.fault();
			return { code: "FAILED" };
		} finally {
			this.#active = false;
		}
	}
	async #execute(
		at: string,
		tick: number | null,
		trace: RestoreTrace,
		info?: AlarmInvocationInfo,
	) {
		const { storage, container } = this.ctx;
		check(container);
		const trial = ledger(storage);
		const state = trial.current();
		const admit = () =>
			tick === null
				? resolveReconciliationWake(at, state, info, Date.now())
				: resolveReconciliationTick(at, tick, Date.now());
		if (tick !== null && state.status !== "idle")
			return { code: "ALREADY_USED" };
		const code = admit();
		if (code !== "ADMIT") return { code };
		const revision =
			tick !== null ? 12 : state.status === "waiting13" ? 13 : 14;
		trace.revision = revision;
		const db = journal(storage, trace);
		try {
			const accounting = new CloudAccounting(storage);
			const prior = db.current();
			let body: string | undefined;
			if (revision === 12) {
				check(prior.status === "idle");
				await trial.append(
					{ type: "RESERVE_12", at: Number(at), now: Date.now() },
					"running12",
				);
			} else {
				check(
					info &&
						prior.first?.bootId === state.boot12 &&
						db.initialAt !== null &&
						resolveReconciliationTick(at, db.initialAt, db.initialAt) ===
							"ADMIT",
				);
				const raw = await db.load();
				if (revision === 13) {
					check(prior.status === "offline");
					body = raw;
				} else {
					check(
						prior.code === "MATCH" && prior.second?.bootId === state.boot13,
					);
					const books = await accounting.read13(readInterlockExit(storage.sql));
					check(books.control === (await db.load(13)));
					body = JSON.stringify(books);
				}
				const { scheduledTime, isRetry, retryCount } = info;
				await trial.append(
					{
						type: revision === 13 ? "RESERVE_13" : "RESERVE_14",
						now: Date.now(),
						alarmInfo: { scheduledTime, isRetry, retryCount },
					},
					revision === 13 ? "running13" : "running14",
				);
			}
			let projection: ReturnType<typeof createInterlockTrial> | undefined;
			if (revision !== 14)
				await db.append(revision === 12 ? "RESERVE_12" : "RESERVE_13");
			if (revision === 13) {
				check(prior.first);
				projection = createInterlockTrial(storage, prior.first);
				await bounded(8000, () => projection!.prepare());
			}
			check(
				admit() === "ADMIT" &&
					(!body || new TextEncoder().encode(body).length <= 1048576),
			);
			try {
				const result = await bounded(
					revision === 13 ? 225000 : 255000,
					(signal) =>
						runContainer(container, signal, {
							revision,
							body,
							trace,
							trial: projection,
						}),
				);
				if (revision === 14) {
					check(
						result &&
							typeof result === "object" &&
							"bootId" in result &&
							typeof result.bootId === "string" &&
							resolveReconciliationTrial(trial.current(), {
								type: "SAVE_14",
								now: Date.now(),
								bootId: result.bootId,
							}).status === "saved14",
					);
					const bootId = await accounting.save14(
						result,
						readInterlockExit(storage.sql),
					);
					await sync(storage);
					await trial.append(
						{ type: "SAVE_14", now: Date.now(), bootId },
						"saved14",
					);
				} else {
					check(
						result &&
							typeof result === "object" &&
							"proof" in result &&
							"snapshot" in result &&
							Object.keys(result).length === 2,
					);
					const snapshot = await verify(result.snapshot, revision, trace);
					await db.append(
						revision === 12 ? "SAVE_12" : "SAVE_13",
						result.proof,
						snapshot,
					);
					if (projection) {
						const second = db.current().second;
						check(second);
						const verdict = await bounded(8000, () =>
							projection.finish(second),
						);
						log("INTERLOCK", verdict);
						check(verdict === "MATCH");
						readInterlockExit(storage.sql);
						const { bootId } = second;
						await trial.append(
							{
								type: "AUTHORIZE_SETTLEMENT",
								now: Date.now(),
								bootId,
								verdict,
							},
							"settling",
						);
						const exit = readInterlockExit(storage.sql);
						const response = await settle(
							container,
							JSON.stringify(exit),
							trace,
						);
						await accounting.save13(
							response,
							bootId,
							readInterlockExit(storage.sql),
						);
						await sync(storage);
						await trial.append(
							{ type: "SETTLED", now: Date.now(), bootId },
							"saved13",
						);
					}
				}
			} finally {
				await bounded(10000, () => container.destroy());
			}
			check(!container.running);
			if (revision === 14) {
				const end = await trial.append(
					{ type: "STOPPED_14", now: Date.now() },
					"ended",
				);
				return { code: end.code };
			}
			await db.append(revision === 12 ? "STOPPED_12" : "STOPPED_13");
			const saved = db.current();
			check(
				saved.first &&
					(revision === 12
						? saved.status === "offline"
						: saved.code === "MATCH"),
			);
			const stopped =
				revision === 12
					? await trial.append(
							{
								type: "STOPPED_12",
								now: Date.now(),
								bootId: saved.first.bootId,
							},
							"waiting13",
						)
					: await trial.append(
							{ type: "STOPPED_13", now: Date.now() },
							"waiting14",
						);
			check(stopped.lastAt !== null);
			const due = stopped.lastAt + RESTORE_DELAY_MS;
			try {
				await storage.setAlarm(due);
				await sync(storage);
				check((await storage.getAlarm()) === due);
			} catch {
				await storage.deleteAlarm();
				throw Error("ALARM_FAILED");
			}
			return { code: "ARMED" };
		} catch {
			trace.fault();
			if (!["ended", "halted", "failed"].includes(trial.current().status))
				await trial.append({ type: "FAIL", now: Date.now() }, "failed");
			return { code: "FAILED" };
		} finally {
			db.close();
		}
	}
}
export default {
	fetch: deny,
	async scheduled(controller: ScheduledController, env: Env) {
		controller.noRetry();
		const tick = controller.scheduledTime;
		const code = resolveReconciliationTick(env.PROBE_AT, tick, Date.now());
		log("TICK", code);
		if (code !== "ADMIT") return;
		try {
			const result = await env.PROBE.get(env.PROBE.idFromName(singleton)).probe(
				tick,
			);
			log("P2.1o", result.code);
		} catch {
			log("P2.1o", "FAILED");
		}
	},
} satisfies ExportedHandler<Env>;
