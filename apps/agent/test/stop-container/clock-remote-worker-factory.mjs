import { DurableObject } from "cloudflare:workers";
import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
	resolveStopMarketClockRemoteDeadline,
	resolveStopMarketClockRemoteTick,
	stopMarketClockRemoteCloud,
} from "@dodash/models";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import { driveClockCloud } from "./clock-cloud-transport.mjs";
import { clockRemoteControl } from "./clock-remote-control.mjs";
import {
	createClockRemotePort,
	destroyClockRemote,
} from "./clock-remote-port.mjs";

const session = "P2.1x-v1";
const deny = () => new Response(null, { status: 403 });
const log = (event, code) =>
	console.log(JSON.stringify({ event, code, at: Date.now() }));
function check(ok, code = "INVALID_PROOF") {
	if (!ok) throw Error(code);
}
function admission(env, scheduledTime, object, profile) {
	const event = {
		type: "TICK",
		probeAt: env.PROBE_AT,
		scheduledTime,
		now: Date.now(),
		object,
		mode: profile,
		version: env.VERSION?.id,
		image: env.PROBE_IMAGE,
	};
	const next = resolveStopMarketClockRemote(
		initialStopMarketClockRemote(),
		event,
		profile,
	);
	return { event, code: next.status === "reserved" ? "ADMIT" : next.code };
}
async function bounded(ms, run) {
	check(ms > 0, "EXPIRED");
	let timer;
	const limit = new Promise((_, reject) => {
		timer = setTimeout(() => reject(Error("EXPIRED")), ms);
	});
	try {
		return await Promise.race([limit, run()]);
	} finally {
		clearTimeout(timer);
	}
}
async function clearAlarm(storage) {
	await bounded(8000, async () => {
		await storage.deleteAlarm();
		await storage.sync();
		check((await storage.getAlarm()) === null, "SHUTDOWN_FAILED");
	});
}
function fault(code) {
	if (code === "UNCERTAIN") return { type: "RECOVER" };
	if (code === "STOP") return { type: "STOP" };
	if (code === "INCOMPLETE") return { type: "HALT" };
	return {
		type: "FAIL",
		code: ["EXPIRED", "SHUTDOWN_FAILED", "MISMATCH", "INVALID_CONFIG"].includes(
			code,
		)
			? code
			: "INVALID_PROOF",
	};
}
const finished = (s) => ["ended", "failed", "halted"].includes(s.status);
// Reuse the P2.1x journal and sequential transport. Fence the sync *inside*
// each append, including between FRAME and SYNCED, before releasing its ACK.
function remoteSession(ctx, tick, control, validateCheckpoint) {
	const { storage, container } = ctx;
	const minute = Number(tick.probeAt);
	let identity, checkpointBody;
	let state = control.read(),
		revoked = false,
		port;
	function guard() {
		check(!revoked && !control.vetoed(), "UNCERTAIN");
		const now = Date.now();
		const started = port?.stats().startedAt;
		if (state.status === "reserved" && started != null) {
			check(now >= started && now < started + 30000, "EXPIRED");
		} else
			check(
				resolveStopMarketClockRemoteDeadline(state, now) === "OK",
				"EXPIRED",
			);
	}
	port = createClockRemotePort(container, {
		minute,
		scheduledTime: tick.scheduledTime,
		check: guard,
		startIdentity: validateCheckpoint ? () => identity : undefined,
	});
	const store = createClockCloudStore({
		sql: storage.sql,
		transactionSync: (fn) => {
			guard();
			return storage.transactionSync(fn);
		},
		async sync() {
			guard();
			await bounded(8000, () => storage.sync());
			guard();
		},
	});
	async function record(event, checkpoint) {
		guard();
		const next = resolveStopMarketClockRemote(state, event, tick.mode);
		if (next.status === "failed") throw Error(next.code);
		const confirmed = await bounded(8000, async () => {
			try {
				return await control.append(event, checkpoint);
			} catch (error) {
				// The inner P2.1x driver classifies unrecognized faults as
				// uncertain. Preserve a proven disagreement at the sync fence.
				if (checkpoint && error?.message === "INVALID_PROOF")
					throw Error("INVALID_JOURNAL");
				throw error;
			}
		});
		// Check the *old* deadline before advancing it: a late SEALED sync
		// cannot borrow the extra 30 seconds reserved for shutdown.
		guard();
		check(Date.now() >= confirmed.lastAt, "EXPIRED");
		state = confirmed;
	}
	const wrapped = {
		reserve: store.reserve,
		async ready(runtime) {
			await store.ready(runtime);
			const { startedAt, starts } = port.stats();
			check(starts === 1);
			await record({
				type: "READY",
				...runtime,
				startedAt,
				now: Date.now(),
				image: tick.image,
			});
			if (validateCheckpoint) {
				const { object, at, version, image, bootId } = state;
				identity = Object.freeze({ object, at, version, image, bootId });
			}
		},
		accept: store.accept,
		async seal(frame) {
			const sealed = await store.seal(frame);
			let checkpoint;
			if (validateCheckpoint) {
				guard();
				checkpoint = port.checkpoint();
				const proof = store.exportProof();
				guard();
				try {
					check(
						checkpoint &&
							validateCheckpoint(checkpoint, identity, proof) === true,
					);
					check(
						checkpoint.prefix.ackAt >= state.lastAt &&
							checkpoint.verifiedAt <= Date.now(),
					);
					checkpointBody = JSON.stringify(checkpoint);
				} catch (error) {
					// The P2.1x driver has a closed vocabulary, with INVALID_JOURNAL
					// translated to INVALID_PROOF by the outer controller.
					throw Error(
						error?.message === "MISMATCH" ? "MISMATCH" : "INVALID_JOURNAL",
					);
				}
			}
			await record(
				{
					type: "SEALED",
					now: Date.now(),
					cloud: stopMarketClockRemoteCloud(sealed),
				},
				checkpoint,
			);
		},
		async stopped() {
			guard();
			const stats = port.stats();
			check(
				stats.destroyed && !stats.inFlight && container.running === false,
				"SHUTDOWN_FAILED",
			);
			check(
				stats.starts === 1 &&
					stats.health >= 1 &&
					stats.health <= 30 &&
					stats.posts === 250,
			);
			await store.stopped();
			guard();
			const cloud = stopMarketClockRemoteCloud(store.read());
			guard();
			await clearAlarm(storage);
			if (validateCheckpoint) control.confirmCheckpoint(checkpointBody);
			const { destroyed, inFlight } = port.stats();
			await record({
				type: "STOPPED",
				now: Date.now(),
				cloud,
				destroyed,
				inFlight,
				alarm: false,
			});
			if (validateCheckpoint) control.confirmCheckpoint(checkpointBody);
			return state;
		},
		async fail(code) {
			// The outer veto remains authoritative if the transport is already terminal.
			await store.fail(code).catch(() => {});
			throw Error(code);
		},
	};
	return {
		run: () => driveClockCloud(wrapped, session, port),
		async destroy() {
			revoked = true;
			await port.destroy();
		},
	};
}

// Both entries bind an immutable profile. No RPC, environment value or
// transport response can select a different owner or downgrade its proof.
export function createClockRemoteWorker(profile, validateCheckpoint) {
	const checkpoint = profile === "clock-remote-checkpoint";
	check(
		checkpoint
			? typeof validateCheckpoint === "function"
			: profile === "clock-remote" && validateCheckpoint === undefined,
		"INVALID_CONFIG",
	);
	const object = checkpoint ? "P2.1y2-v1" : "P2.1y-v1";
	const label = checkpoint ? "P2.1y2" : "P2.1y";
	class ContainerProbe extends DurableObject {
		#busy = false;
		#session;
		fetch() {
			return deny();
		}
		#owner() {
			return this.ctx.id.equals(this.env.PROBE.idFromName(object));
		}
		async probe(scheduledTime) {
			const { event, code } = admission(
				this.env,
				scheduledTime,
				object,
				profile,
			);
			if (code !== "ADMIT") return { code };
			if (!this.#owner() || !this.ctx.container)
				return { code: "INVALID_CONFIG" };
			if (this.#busy) return { code: "DUPLICATE" };
			this.#busy = true;
			const { storage } = this.ctx;
			try {
				const control = clockRemoteControl(storage, profile);
				if (control.vetoed() || control.read().status !== "idle")
					return { code: "DUPLICATE" };
				const state = await bounded(8000, () => control.append(event));
				const alarmAt = state.at + 810000;
				check(
					resolveStopMarketClockRemoteDeadline(state, Date.now()) === "OK",
					"EXPIRED",
				);
				await bounded(8000, async () => {
					await storage.setAlarm(alarmAt);
					await storage.sync();
					check((await storage.getAlarm()) === alarmAt);
				});
				check(!control.vetoed(), "UNCERTAIN");
				check(
					resolveStopMarketClockRemoteTick(
						event.probeAt,
						scheduledTime,
						Date.now(),
					) === "ADMIT",
					"EXPIRED",
				);
				this.#session = remoteSession(
					this.ctx,
					event,
					control,
					validateCheckpoint,
				);
				const result = await bounded(state.at + 840000 - Date.now(), () =>
					this.#session.run(),
				);
				check(
					result.code === "RECORDED" &&
						control.read().code === "RECORDED" &&
						!control.vetoed(),
				);
				return { code: "RECORDED" };
			} catch (error) {
				return await this.#interrupt(error?.message);
			} finally {
				this.#session = undefined;
				this.#busy = false;
			}
		}
		// An independent alarm and the Cron's failure RPC both enter here. Neither
		// path can start a container or turn a rejected session back into an owner.
		async #interrupt(code) {
			const { storage, container } = this.ctx;
			const stop = this.#session
				? this.#session.destroy()
				: destroyClockRemote(container);
			const desired = fault(code);
			const persist = bounded(8000, async () => {
				const ledger = clockRemoteControl(storage, profile);
				const state = ledger.read();
				if (
					state.status === "ended" ||
					state.status === "idle" ||
					code === "EXPIRED" ||
					code === "UNCERTAIN"
				)
					await ledger.veto(code === "EXPIRED" ? "EXPIRED" : "UNCERTAIN");
				if (state.status !== "idle" && !finished(state))
					await ledger.append(desired);
				return ledger.read().code;
			});
			const [cleanup, saved, alarm] = await Promise.allSettled([
				stop,
				persist,
				clearAlarm(storage),
			]);
			if (cleanup.status === "rejected" || alarm.status === "rejected")
				return { code: "SHUTDOWN_FAILED" };
			if (saved.status === "rejected") return { code: "INVALID_PROOF" };
			return {
				code: ["RECORDED", "IDLE"].includes(saved.value)
					? "UNCERTAIN"
					: saved.value,
			};
		}
		async veto(tick) {
			if (
				!this.#owner() ||
				resolveStopMarketClockRemoteTick(this.env.PROBE_AT, tick, tick) !==
					"ADMIT"
			)
				return { code: "REFUSED" };
			return this.#interrupt("UNCERTAIN");
		}
		async alarm() {
			if (!this.#owner()) return;
			const result = await this.#interrupt("EXPIRED");
			log(label, result.code);
		}
	}
	const handler = {
		fetch: deny,
		async scheduled(controller, env) {
			controller.noRetry();
			const tick = controller.scheduledTime;
			const { code } = admission(env, tick, object, profile);
			log("TICK", code);
			if (code !== "ADMIT") return;
			const stub = () => env.PROBE.get(env.PROBE.idFromName(object));
			try {
				const result = await bounded(
					Number(env.PROBE_AT) + 825000 - Date.now(),
					() => stub().probe(tick),
				);
				check(
					[
						"RECORDED",
						"DUPLICATE",
						"UNCERTAIN",
						"STOP",
						"EXPIRED",
						"INCOMPLETE",
						"INVALID_PROOF",
						"INVALID_CONFIG",
						"MISMATCH",
						"SHUTDOWN_FAILED",
						"OUTSIDE_WINDOW",
					].includes(result?.code),
				);
				log(label, result.code);
			} catch {
				// A failed stub cannot be reused. This is only a veto, never a retry.
				try {
					const veto = await bounded(12000, () => stub().veto(tick));
					check(veto?.code === "UNCERTAIN", "SHUTDOWN_FAILED");
				} catch {
					log(label, "SHUTDOWN_FAILED");
					return;
				}
				log(label, "UNCERTAIN");
			}
		},
	};

	return { ContainerProbe, handler };
}
