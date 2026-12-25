import { DurableObject } from "cloudflare:workers";
import {
	RESTORE_DELAY_MS,
	resolveContainerTick,
	resolveInterlockTick,
	resolveInterlockWake,
	resolveRestoreTick,
	resolveRestoreWake,
} from "@dodash/models";
import { bounded, runContainer } from "./container-runtime.js";
import { createInterlockTrial } from "./interlock-cloud.js";
import { journal, verify } from "./restore-journal.js";
import { RestoreTrace } from "./restore-transfer.js";

interface Env {
	PROBE: DurableObjectNamespace<ContainerProbe>;
	PROBE_AT?: string;
	PROBE_WAKE?: string;
}
const interlock = (env: Env) => env.PROBE_WAKE === "INTERLOCK";
const delayed = (env: Env) => interlock(env) || env.PROBE_WAKE === "DELAYED";
const singleton = (env: Env) =>
	interlock(env) ? "P2.1m-v1" : delayed(env) ? "P2.1k-v3" : "P2.1k-v2";
const tickGuard = (env: Env) =>
	interlock(env)
		? resolveInterlockTick
		: delayed(env)
			? resolveRestoreTick
			: resolveContainerTick;
const deny = () => new Response(null, { status: 403 });
const log = (data: unknown) => console.log(JSON.stringify(data));
function admit(env: Env, tick: number) {
	return tickGuard(env)(env.PROBE_AT, tick, Date.now()) === "ADMIT";
}
export class ContainerProbe extends DurableObject<Env> {
	#active = false;
	override fetch() {
		return deny();
	}
	async probe(tick: number) {
		if (
			!admit(this.env, tick) ||
			!this.ctx.id.equals(this.env.PROBE.idFromName(singleton(this.env)))
		)
			return { code: "NOT_AUTHORIZED" };
		if (this.#active) return { code: "IN_PROGRESS" };
		this.#active = true;
		const trace = new RestoreTrace();
		try {
			return await this.#execute(tick, trace);
		} catch {
			trace.fault();
			throw Error("RESTORE_FAILED");
		} finally {
			this.#active = false;
		}
	}
	override async alarm(info?: AlarmInvocationInfo) {
		if (
			!delayed(this.env) ||
			!this.env.PROBE_AT ||
			!info ||
			this.#active ||
			!this.ctx.id.equals(this.env.PROBE.idFromName(singleton(this.env)))
		)
			return;
		this.#active = true;
		const trace = new RestoreTrace();
		trace.revision = 13;
		try {
			const result = await this.#execute(null, trace, info);
			log({ event: "WAKE_RESULT", ...result });
		} catch {
			trace.fault();
			log({ event: "WAKE_RESULT", code: "RESTORE_ERROR" });
		} finally {
			this.#active = false;
		}
	}
	async #execute(
		tick: number | null,
		trace: RestoreTrace,
		info?: AlarmInvocationInfo,
	) {
		const { storage, container } = this.ctx;
		if (!container) throw Error("NO_CONTAINER");
		let db = journal(storage, trace);
		try {
			const initial = db.current();
			const { status } = initial;
			// Even recovery of an uncertain reservation requires the original alarm.
			const stopped = db.stopped;
			const wakeGuard = interlock(this.env)
				? resolveInterlockWake
				: resolveRestoreWake;
			const wake = () =>
				stopped
					? wakeGuard(this.env.PROBE_AT, stopped, info, Date.now())
					: "INVALID_STATE";
			if (tick === null) {
				const first = db.initialAt;
				const code =
					first !== null &&
					tickGuard(this.env)(this.env.PROBE_AT, first, first) === "ADMIT"
						? wake()
						: "INVALID_STATE";
				log({
					event: "WAKE",
					at: Date.now(),
					scheduledTime: info?.scheduledTime,
					code,
				});
				if (code !== "ADMIT") return { code };
			} else if (delayed(this.env) && status === "offline")
				return { code: "ALREADY_SCHEDULED" };
			if (["ended", "failed", "halted"].includes(status))
				return { code: "ALREADY_USED" };
			if (status !== "idle" && status !== "offline") {
				await db.append("RECOVER");
				await bounded(10000, () => container.destroy());
				return db.current();
			}
			const run = async (revision: 12 | 13) => {
				trace.revision = revision;
				const body = revision === 13 ? await db.load() : undefined;
				if (tick === null && wake() !== "ADMIT") throw Error("OUTSIDE_WINDOW");
				trace.mark("RESERVE");
				await db.append(revision === 12 ? "RESERVE_12" : "RESERVE_13");
				let trial: ReturnType<typeof createInterlockTrial> | undefined;
				if (revision === 13 && interlock(this.env)) {
					trace.mark("INTERLOCK");
					const first = db.current().first;
					if (!first) throw Error("MISSING_FIRST");
					trial = createInterlockTrial(storage, first);
					await bounded(8000, () => trial!.prepare());
				}
				trace.mark("WINDOW");
				if (
					tick === null
						? wake() !== "ADMIT"
						: revision === 12 && !admit(this.env, tick)
				)
					throw Error("OUTSIDE_WINDOW");
				if (revision === 13) db.protection(12);
				try {
					const result = await bounded(255000, (signal) =>
						runContainer(container, signal, { revision, body, trace, trial }),
					);
					trace.mark("ENVELOPE");
					if (
						!result ||
						typeof result !== "object" ||
						!("snapshot" in result) ||
						!("proof" in result) ||
						Object.keys(result).length !== 2
					)
						throw Error("INVALID_RESPONSE");
					const snapshot = await verify(result.snapshot, revision, trace);
					trace.mark("PROOF");
					await db.append(
						revision === 12 ? "SAVE_12" : "SAVE_13",
						result.proof,
						snapshot,
					);
					trace.mark("SAVED");
					if (revision === 13) db.protection(13);
					if (trial) {
						trace.mark("INTERLOCK");
						const second = db.current().second;
						if (!second) throw Error("MISSING_SECOND");
						const code = await bounded(8000, () => trial.finish(second));
						log({ event: "INTERLOCK", code });
						if (code === "INVALID_TRACE") throw Error("INVALID_TRACE");
					}
				} catch (error) {
					trace.fault();
					throw error;
				} finally {
					trace.mark("DESTROY");
					await bounded(10000, () => container.destroy());
				}
				if (container.running) throw Error("STILL_RUNNING");
				trace.mark("STOPPED");
				await db.append(revision === 12 ? "STOPPED_12" : "STOPPED_13");
			};
			if (status === "idle") {
				await run(12);
				if (delayed(this.env)) {
					const offline = db.current();
					if (offline.status !== "offline" || offline.lastAt === null)
						throw Error("NOT_OFFLINE");
					const due = offline.lastAt + RESTORE_DELAY_MS;
					trace.mark("ALARM");
					try {
						await storage.setAlarm(due);
						await storage.sync();
						if ((await storage.getAlarm()) !== due)
							throw Error("ALARM_MISMATCH");
					} catch {
						await storage.deleteAlarm();
						throw Error("ALARM_FAILED");
					}
					log({ event: "ARMED", due, at: Date.now() });
					return offline;
				}
				db.close();
				db = journal(storage, trace);
			}
			if (db.current().status !== "offline") throw Error("NOT_OFFLINE");
			await run(13);
			return db.current();
		} catch {
			trace.fault();
			// SQL rollback does not rewind the actor. Rebuild only from committed rows.
			db.close();
			db = journal(storage, trace);
			if (!["failed", "halted", "ended"].includes(db.current().status))
				await db.append("FAIL");
			throw Error("RESTORE_FAILED");
		} finally {
			db.close();
		}
	}
}
export default {
	fetch: deny,
	async scheduled(controller: ScheduledController, env: Env) {
		controller.noRetry();
		const { scheduledTime } = controller;
		const now = Date.now();
		const code = tickGuard(env)(env.PROBE_AT, scheduledTime, now);
		log({ event: "TICK", scheduledTime, now, code });
		if (code !== "ADMIT") return;
		try {
			const id = env.PROBE.idFromName(singleton(env));
			const result = await env.PROBE.get(id).probe(scheduledTime);
			log({ event: "P2.1k", ...result });
		} catch {
			log({ event: "P2.1k", code: "RESTORE_ERROR" });
		}
	},
} satisfies ExportedHandler<Env>;
