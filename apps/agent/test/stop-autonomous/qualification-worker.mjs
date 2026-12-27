import {
	initialAutonomousQualification,
	inspectAutonomousQualificationTick,
	autonomousQualificationOwner as owner,
	resolveAutonomousQualification,
} from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { boundedRelease } from "./control-limit.mjs";
import { runQualificationSegment } from "./qualification-engine.mjs";
import { qualificationJournal } from "./qualification-journal.mjs";
import {
	launchQualification,
	qualificationPort,
} from "./qualification-port.mjs";
import { check } from "./wire.mjs";

const deny = () => new Response(null, { status: 403 });
const terminal = (s) => ["ended", "failed", "halted"].includes(s.phase);
const hash = (v) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
function identity(env) {
	return {
		owner,
		probeAt: env.PROBE_AT,
		version: env.VERSION?.id,
		image: env.IMAGE,
	};
}
function matches(id, other) {
	return Object.keys(id).every((k) => id[k] === other?.[k]);
}
function tick(id, scheduledTime, at) {
	if (
		inspectAutonomousQualificationTick(id.probeAt, scheduledTime, at) !==
		"ADMIT"
	)
		return null;
	const event = { type: "TICK", at, ...id, scheduledTime };
	return resolveAutonomousQualification(initialAutonomousQualification(), event)
		.phase === "reserved"
		? event
		: null;
}
function cron(t) {
	const date = new Date(t);
	return `${date.getUTCMinutes()} ${date.getUTCHours()} ${date.getUTCDate()} ${date.getUTCMonth() + 1} *`;
}
function binding({ owner, probeAt, version }, root) {
	return { owner, probeAt, version, root };
}
function assertProjection(id, head, phase, receipt, at) {
	const { state: s, root } = head;
	const checkpoint = phase === "checkpoint";
	check(
		hash(root) &&
			root === receipt?.root &&
			digest(s) === receipt.stateHash &&
			s.phase === phase &&
			s.code === receipt.code &&
			matches(id, s) &&
			s.run === owner &&
			s.pending === null &&
			s.seq === (checkpoint ? 4 : 8) &&
			s.revision === (checkpoint ? 2 : 3) &&
			s.sales === (checkpoint ? 0 : 1) &&
			hash(s.bookHash) &&
			Number.isSafeInteger(s.generation) &&
			s.generation === (checkpoint ? 3 : 5) &&
			Number.isSafeInteger(s.at) &&
			s.at >= id.probeAt &&
			s.at <= at,
	);
}
// A single stub owns the dialogue. A broken RPC connection may be replaced
// only to revoke the session, never to continue from an unconfirmed response.
async function supervise(stub, id, scheduledTime, now, signal) {
	async function rpc(method, ...args) {
		signal.throwIfAborted();
		const reply = await stub[method](...args);
		signal.throwIfAborted();
		return reply;
	}
	const start = await rpc("begin", id, scheduledTime);
	if (start?.code === "DUPLICATE" || start?.code === "REFUSED")
		return start.code;
	check(start?.code === "CHECKPOINT");
	const checkpoint = await rpc("projection");
	assertProjection(id, checkpoint, "checkpoint", start, now());
	check(now() < id.probeAt + 300000, "EXPIRED");
	const resumed = await rpc("resume", id, checkpoint.root);
	check(resumed?.code === "SEALED");
	const sealed = await rpc("projection");
	assertProjection(id, sealed, "sealed", resumed, now());
	check(
		sealed.state.checkpointRoot === checkpoint.root &&
			sealed.state.at >= checkpoint.state.at &&
			sealed.root !== checkpoint.root &&
			now() < id.probeAt + 300000,
	);
	const stopped = await rpc("stop", id, sealed.root);
	check(stopped?.code === "RECORDED");
	const closed = await rpc("projection");
	assertProjection(id, closed, "ended", stopped, now());
	check(
		closed.state.stopRoot === sealed.root &&
			closed.state.checkpointRoot === checkpoint.root &&
			closed.state.bookHash === sealed.state.bookHash &&
			closed.state.at >= sealed.state.at &&
			closed.root !== sealed.root &&
			now() < id.probeAt + 345000,
	);
	return "RECORDED";
}
function fault(error) {
	const code = error?.message;
	if (
		[
			"INVALID_TIME",
			"INVALID_CONFIG",
			"INVALID_PROOF",
			"EXPIRED",
			"SHUTDOWN_FAILED",
			"MISMATCH",
		].includes(code)
	)
		return { type: "FAIL", code };
	return { type: "UNCERTAIN" };
}
function receipt({ state, root }) {
	return { code: state.code, root, stateHash: digest(state) };
}

// The deployed entrypoint supplies only the platform base class. Tests can
// shift the clock, but cannot select another minute policy, owner or image.
export function qualificationWorker(DurableObject, { now = Date.now } = {}) {
	class AutonomousOwner extends DurableObject {
		#busy = false;
		#life = new AbortController();
		#cleanup;
		#interrupted;
		fetch() {
			return deny();
		}
		#named() {
			return this.ctx.id.equals(this.env.OWNER.idFromName(owner));
		}
		#journal() {
			return qualificationJournal(this.ctx.storage);
		}
		#guard(s, until) {
			this.#life.signal.throwIfAborted();
			const t = now();
			check(
				matches(identity(this.env), s) &&
					Number.isSafeInteger(t) &&
					t >= s.at &&
					t < until,
				"EXPIRED",
			);
			return t;
		}
		projection() {
			check(this.#named() && !this.#busy, "INVALID_CONFIG");
			const { state, root } = this.#journal().read();
			return { state, root };
		}
		async #segment(journal, s, expected) {
			const until = s.probeAt + 300000;
			const guard = () => this.#guard(s, until);
			const port = qualificationPort(this.ctx.container, guard);
			await boundedRelease(
				until - guard(),
				(signal) => runQualificationSegment({ journal, port, now, signal }),
				this.#life.signal,
			);
			const head = journal.read();
			this.#guard(head.state, until);
			check(
				head.state.phase === expected && this.ctx.container.running === true,
				"UNCERTAIN",
			);
			return receipt(head);
		}
		async begin(id, scheduledTime) {
			const current = identity(this.env);
			const event = tick(current, scheduledTime, now());
			if (
				!event ||
				!matches(current, id) ||
				!this.#named() ||
				!this.ctx.container
			)
				return { code: "REFUSED" };
			if (this.#busy || this.#life.signal.aborted) return { code: "DUPLICATE" };
			this.#busy = true;
			try {
				const journal = this.#journal();
				if (journal.read().state.phase !== "idle") return { code: "DUPLICATE" };
				const { storage, container } = this.ctx;
				const alarmAt = id.probeAt + 360000;
				const until = id.probeAt + 90000;
				const { state } = await boundedRelease(
					8000,
					() => journal.append(event),
					this.#life.signal,
				);
				this.#guard(state, until);
				await boundedRelease(
					8000,
					async () => {
						await storage.setAlarm(alarmAt);
						await storage.sync();
						check((await storage.getAlarm()) === alarmAt, "UNCERTAIN");
					},
					this.#life.signal,
				);
				const at = this.#guard(state, until);
				check(
					container.running === false && container.images?.base,
					"INVALID_CONFIG",
				);
				const start = await boundedRelease(
					8000,
					() => journal.append({ type: "START", at, alarmAt, running: false }),
					this.#life.signal,
				);
				this.#guard(start.state, until);
				const ready = await launchQualification(
					container,
					start.state,
					now,
					this.#life.signal,
				);
				this.#guard(start.state, start.state.startedAt + 30000);
				const launched = await boundedRelease(
					8000,
					() => journal.append(ready),
					this.#life.signal,
				);
				this.#guard(launched.state, start.state.startedAt + 30000);
				return await this.#segment(journal, launched.state, "checkpoint");
			} catch (error) {
				return await this.#interrupt(fault(error));
			} finally {
				this.#busy = false;
			}
		}
		async resume(id, root) {
			if (
				!this.#named() ||
				!matches(identity(this.env), id) ||
				this.#busy ||
				this.#life.signal.aborted
			)
				return { code: "REFUSED" };
			this.#busy = true;
			try {
				const journal = this.#journal();
				const head = journal.read();
				const s = head.state;
				check(
					s.phase === "checkpoint" &&
						head.root === root &&
						this.ctx.container.running === true,
				);
				check(
					(await boundedRelease(
						8000,
						() => this.ctx.storage.getAlarm(),
						this.#life.signal,
					)) ===
						s.probeAt + 360000,
				);
				const at = this.#guard(s, s.probeAt + 300000);
				const resumed = await boundedRelease(
					8000,
					() =>
						journal.append({
							type: "RESUME",
							at,
							...binding(id, root),
							generation: s.generation,
							bookHash: s.bookHash,
						}),
					this.#life.signal,
				);
				return await this.#segment(journal, resumed.state, "sealed");
			} catch (error) {
				return await this.#interrupt(fault(error));
			} finally {
				this.#busy = false;
			}
		}
		async stop(id, root) {
			if (!this.#named() || !matches(identity(this.env), id))
				return { code: "REFUSED" };
			if (this.#busy || !root) return this.#interrupt({ type: "STOP" });
			this.#busy = true;
			try {
				const journal = this.#journal();
				const head = journal.read();
				const s = head.state;
				check(
					s.phase === "sealed" &&
						head.root === root &&
						this.ctx.container.running === true,
				);
				const until = s.probeAt + 345000;
				check(
					(await boundedRelease(
						8000,
						() => this.ctx.storage.getAlarm(),
						this.#life.signal,
					)) ===
						s.probeAt + 360000,
					"SHUTDOWN_FAILED",
				);
				const at = this.#guard(s, until);
				const stopping = await boundedRelease(
					8000,
					() => journal.append({ type: "STOP", at, ...binding(id, root) }),
					this.#life.signal,
				);
				check(stopping.state.phase === "stopping");
				await this.#shutdown();
				const closedAt = this.#guard(stopping.state, until);
				const closed = await boundedRelease(
					Math.min(8000, until - closedAt),
					() =>
						journal.append({
							type: "CLOSED",
							at: closedAt,
							running: this.ctx.container.running,
							inFlight: false,
							alarmAt: null,
						}),
					this.#life.signal,
				);
				this.#guard(closed.state, until);
				return receipt(closed);
			} catch (error) {
				return await this.#interrupt(fault(error));
			} finally {
				this.#busy = false;
			}
		}
		#shutdown() {
			if (!this.#cleanup)
				this.#cleanup = (async () => {
					const { container, storage } = this.ctx;
					const result = await Promise.allSettled([
						boundedRelease(9000, async () => {
							if (container.running !== false) await container.destroy();
							check(container.running === false);
						}),
						boundedRelease(8000, async () => {
							await storage.deleteAlarm();
							await storage.sync();
							check((await storage.getAlarm()) === null);
						}),
					]);
					check(
						result.every((r) => r.status === "fulfilled"),
						"SHUTDOWN_FAILED",
					);
				})();
			return this.#cleanup;
		}
		#interrupt(event) {
			if (!this.#interrupted) {
				this.#life.abort();
				this.#interrupted = (async () => {
					// A stale journal handle never confers authority over the next write.
					// Persist the veto even if the owner has not confirmed the TICK yet.
					const saved = boundedRelease(8000, async () => {
						const journal = this.#journal(),
							{ state } = journal.read();
						if (terminal(state)) return state.code;
						return (await journal.append({ ...event, at: now() })).state.code;
					});
					const [record, cleanup] = await Promise.allSettled([
						saved,
						this.#shutdown(),
					]);
					if (cleanup.status === "rejected") return { code: "SHUTDOWN_FAILED" };
					return {
						code:
							record.status === "fulfilled" && record.value !== "RECORDED"
								? record.value
								: "UNCERTAIN",
					};
				})();
			}
			return this.#interrupted;
		}
		veto() {
			if (!this.#named()) return { code: "REFUSED" };
			return this.#interrupt({ type: "WATCH_LOST" });
		}
		async alarm() {
			if (this.#named()) await this.#interrupt({ type: "ALARM" });
		}
	}
	const worker = {
		fetch: deny,
		async scheduled(controller, env) {
			controller.noRetry();
			const id = identity(env);
			if (
				!tick(id, controller.scheduledTime, now()) ||
				controller.cron !== cron(id.probeAt)
			)
				return "REFUSED";
			const stub = () => env.OWNER.get(env.OWNER.idFromName(owner));
			let code;
			try {
				code = await boundedRelease(id.probeAt + 345000 - now(), (signal) =>
					supervise(stub(), id, controller.scheduledTime, now, signal),
				);
			} catch {
				try {
					const result = await boundedRelease(12000, () => stub().veto());
					code =
						result?.code === "SHUTDOWN_FAILED"
							? "SHUTDOWN_FAILED"
							: "UNCERTAIN";
				} catch {
					code = "SHUTDOWN_FAILED";
				}
			}
			console.log(JSON.stringify({ event: "P2.1z4", code }));
			return code;
		},
	};
	return { AutonomousOwner, worker };
}
