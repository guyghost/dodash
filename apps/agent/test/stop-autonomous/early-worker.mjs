// Locked profile: the service binding has exactly four technical RPCs. Neither
// an admission packet, market transport nor a caller-selected tape is accepted.
import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { earlyAlarmCommit } from "./early-alarm.mjs";
import { earlyContainer } from "./early-container.mjs";
import { earlySimulation } from "./early-journal.mjs";
import { pulseFrame, pulseProgress, pulseWindow } from "./early-pulse.mjs";
import { earlyQualification } from "./early-qualification.mjs";
import { check } from "./wire.mjs";

const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const uuid = (v) =>
	typeof v === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		v,
	);
const deny = () => new Response(null, { status: 403 });
const report = (status) => ({ status, confirmed: true });
const failed = () => ({ status: "FAILED", confirmed: false });
const deadline = (r) =>
	Math.min(r.started + 1800000, r.stamp + 60000, Date.UTC(2027, 0, 2, 22));
const terminal = (r) => ["FAILED", "STOPPED"].includes(r?.phase);
export function earlyOwner(...args) {
	return createQualificationOwner("P2.1z10-v1-qualification", ...args);
}
// The entry module fixes one identity for routing and admission. No RPC,
// binding or persisted row can select a different database.
export function createQualificationOwner(
	singleton,
	DO,
	Worker,
	now,
	ports = (ctx, _env, beforeCall) => ({
		storage: ctx.storage,
		box: earlyContainer(ctx.container, beforeCall),
	}),
) {
	const stub = (env) => env.OWNER.get(env.OWNER.idFromName(singleton));
	class EarlyService extends Worker {
		fetch() {
			return deny();
		}
		qualify() {
			return stub(this.env).qualify();
		}
		observe() {
			return stub(this.env).observe();
		}
		pulse(message) {
			return stub(this.env).pulse(message);
		}
		stop() {
			return stub(this.env).stop();
		}
	}
	class AutonomousOwner extends DO {
		#storage;
		#box;
		#commit;
		#refuse;
		#session;
		#challenge;
		#prepared = new Set();
		#turn;
		#closing;
		#ending = false;
		#scenario;
		#life = new AbortController();
		constructor(ctx, env) {
			super(ctx, env);
			if (ctx.id.toString() !== env.OWNER.idFromName(singleton).toString())
				throw Error("INVALID_IDENTITY");
			const { storage, box, refuse } = ports(ctx, env, () => {
				this.#guard();
				check(++this.#turn.calls <= 800, "BUDGET");
			});
			this.#storage = storage;
			this.#box = box;
			this.#refuse = refuse;
			this.#commit = earlyAlarmCommit(ctx, storage, this.#life.signal);
			storage.sql.exec(
				`CREATE TABLE IF NOT EXISTS early_owner(id INTEGER PRIMARY KEY CHECK(id=1),version TEXT NOT NULL,image TEXT NOT NULL,probe INTEGER NOT NULL,started INTEGER NOT NULL,stamp INTEGER NOT NULL,phase TEXT NOT NULL,due INTEGER NOT NULL,pulse TEXT NOT NULL,steps INTEGER NOT NULL,finished INTEGER NOT NULL) STRICT`,
			);
		}
		fetch() {
			return deny();
		}
		#read() {
			return this.#storage.sql
				.exec("SELECT * FROM early_owner WHERE id=1")
				.toArray()[0];
		}
		#write(sql, ...args) {
			check(
				this.#storage.sql.exec(
					`UPDATE early_owner SET ${sql} WHERE id=1`,
					...args,
				).rowsWritten === 1,
			);
		}
		#pinned(r) {
			return (
				r &&
				uuid(r.version) &&
				r.version === this.env.VERSION?.id &&
				r.image === image &&
				r.image === this.env.IMAGE &&
				r.probe === this.env.PROBE_AT &&
				Number.isSafeInteger(r.probe) &&
				r.probe % 60000 === 0 &&
				r.probe >= Date.UTC(2026, 11, 28, 22) &&
				r.probe <= Date.UTC(2027, 0, 2, 21, 30) &&
				r.started >= r.probe &&
				r.started < r.probe + 60000 &&
				this.ctx.id.toString() ===
					this.env.OWNER.idFromName(singleton).toString()
			);
		}
		#live(r) {
			return (
				this.#pinned(r) &&
				this.#session &&
				!this.#life.signal.aborted &&
				r.stamp >= r.started &&
				now() >= r.stamp &&
				now() < deadline(r) &&
				r.steps >= 0 &&
				r.steps <= 288
			);
		}
		#guard() {
			// Check before every new effect. Keep at least 1 GB of the 10 GB
			// SQLite capacity and 200 requests per turn for veto and cleanup.
			const bytes = this.#storage.sql.databaseSize;
			check(
				Number.isSafeInteger(bytes) && bytes >= 0 && bytes < 9000000000,
				"BUDGET",
			);
			const r = this.#read();
			check(
				this.#live(r) && r.phase === "BUSY" && this.#turn && now() < r.due,
				"WATCH_LOST",
			);
		}
		async qualify() {
			if (this.#read()) return this.observe();
			try {
				const accepted = await this.#commit(async ({ schedule }) => {
					if (this.#read()) return true;
					const started = now(),
						{ VERSION, IMAGE, PROBE_AT: probe } = this.env;
					const r = {
						version: VERSION?.id,
						image: IMAGE,
						probe,
						started,
						stamp: started,
					};
					if (!this.#pinned(r) || !this.#box.stopped()) return false;
					const due = deadline(r);
					this.#storage.sql.exec(
						"INSERT INTO early_owner VALUES(1,?,?,?,?,?,'WAIT',?,'',0,0)",
						r.version,
						IMAGE,
						probe,
						started,
						started,
						due,
					);
					this.#session = earlyQualification({
						storage: this.#storage,
						...this.#box,
						guard: () => this.#guard(),
					});
					await schedule(due);
					this.#confirmed("WAIT", due, 0);
					return true;
				});
				return accepted ? this.observe() : failed();
			} catch {
				return this.#halt(false, "ALARM_COMMIT");
			}
		}
		#confirmed(phase, due, steps) {
			const row = this.#read();
			check(
				this.#live(row) &&
					row.phase === phase &&
					row.due === due &&
					row.steps === steps,
			);
			return row;
		}
		async observe() {
			// A phase written before sync is not an observable confirmation. A
			// terminal read, including STOP cleanup, must not await a poisoned queue.
			let r;
			try {
				r = this.#read();
				if (!this.#life.signal.aborted && !terminal(r))
					r = await this.#commit(() => this.#read());
			} catch {
				return this.#halt(false, "ALARM_COMMIT");
			}
			if (!r) return failed();
			if (terminal(r))
				return !this.#ending &&
					this.#pinned(r) &&
					r.phase === "STOPPED" &&
					r.steps === 288 &&
					r.finished >= r.stamp &&
					r.finished < deadline(r) &&
					this.#box.stopped() &&
					(await boundedRelease(5000, () => this.#storage.getAlarm()).catch(
						() => undefined,
					)) === null
					? report("STOPPED")
					: failed();
			if (!this.#live(r)) return this.#halt(false);
			if (r.phase === "STOP_READY")
				return this.#scenario && !this.#box.stopped()
					? report("STOP_READY")
					: this.#halt(false);
			return ["WAIT", "QUEUED", "BUSY"].includes(r.phase)
				? report("RUNNING")
				: failed();
		}
		async pulse(message) {
			let reason = "PULSE_FORMAT";
			const reject = (code) => {
				reason = code;
				throw Error("UNCERTAIN");
			};
			try {
				if (pulseFrame(message, "PREPARE")) {
					const { id } = message;
					if (this.#prepared.has(id) || this.#prepared.size >= 1800)
						reject("PULSE_IDENTITY");
					if (this.#challenge) reject("PULSE_CHALLENGE");
					const before = this.#read();
					reason = "PULSE_CHALLENGE";
					check(
						before &&
							["WAIT", "QUEUED", "BUSY", "STOP_READY"].includes(before.phase),
					);
					const window = pulseWindow(
						now,
						before.stamp,
						deadline(before),
						reject,
					);
					const pending = { id, before, window, session: this.#session };
					this.#prepared.add(id);
					this.#challenge = pending;
					// Sample eligibility at ingress, then wait for any pending alarm
					// confirmation. Never hold the gate while awaiting the peer.
					await this.#commit(() => this.#validateChallenge(pending), window);
					window.read();
					this.#validateChallenge(pending);
					pending.nonce = crypto.randomUUID();
					return { type: "CHALLENGE", id, nonce: pending.nonce };
				}
				check(pulseFrame(message, "CONFIRM"));
				const pending = this.#challenge;
				if (!pending || pending.consumed || pending.nonce !== message.nonce)
					reject("PULSE_CHALLENGE");
				if (message.id !== pending.id) reject("PULSE_IDENTITY");
				pending.consumed = true;
				const { id, nonce, before, window } = pending;
				// The window outlives PREPARE: direct its errors to this invocation.
				window.onReject = reject;
				window.read();
				reason = "PULSE_CHALLENGE";
				await this.#commit(async ({ schedule, active }) => {
					const r = this.#validateChallenge(pending);
					const at = window.read();
					const queue = before.phase === "WAIT";
					const phase = queue ? "QUEUED" : r.phase;
					const due = queue ? at + 1 : r.due;
					reason = "ALARM_COMMIT";
					if (queue) {
						this.#write("phase='QUEUED',pulse=?,stamp=?,due=?", id, at, due);
						await schedule(due);
					} else {
						if (phase === "STOP_READY") this.#write("pulse=?", id);
						else this.#write("pulse=?,stamp=?", id, at);
						await this.#storage.sync();
						active();
						const installed = await this.#storage.getAlarm();
						active();
						check(installed === due);
					}
					reason = "PULSE_CONFIRM";
					const next = this.#confirmed(phase, due, r.steps);
					check(
						next.pulse === id &&
							next.stamp === (phase === "STOP_READY" ? r.stamp : at) &&
							next.started === before.started,
					);
				}, window);
				window.read();
				this.#life.signal.throwIfAborted();
				this.#challenge = undefined;
				return { type: "ACK", id, nonce };
			} catch {
				return this.#halt(false, reason);
			}
		}
		#validateChallenge(pending) {
			const r = this.#read(),
				{ before } = pending;
			check(
				this.#challenge === pending &&
					this.#live(r) &&
					pending.session === this.#session &&
					r.started === before.started &&
					r.version === before.version &&
					r.pulse === before.pulse &&
					r.stamp === before.stamp &&
					pulseProgress(before, r),
			);
			return r;
		}
		async alarm() {
			if (this.#life.signal.aborted || this.#turn) return;
			let reason = "WATCH_LOST";
			try {
				const claim = await this.#commit(async ({ schedule }) => {
					const r = this.#read();
					if (!r || terminal(r) || this.#turn) return null;
					check(this.#live(r));
					if (now() < r.due) {
						reason = "ALARM_COMMIT";
						await schedule(r.due);
						this.#confirmed(r.phase, r.due, r.steps);
						return null;
					}
					check(r.phase === "QUEUED" && r.steps < 288);
					const due = Math.min(now() + 120000, r.started + 1800000);
					reason = "ALARM_COMMIT";
					this.#turn = { calls: 0 };
					this.#write("phase='BUSY',due=?", due);
					await schedule(due);
					this.#confirmed("BUSY", due, r.steps);
					return { due, steps: r.steps };
				});
				if (!claim) return;
				const { due, steps } = claim;
				reason = "STEP";
				this.#guard();
				const result = await boundedRelease(
					due - now(),
					() => this.#session.step(),
					this.#life.signal,
				);
				this.#guard();
				check(result === (steps === 287 ? "SEALED" : "RUNNING"));
				if (result === "SEALED") {
					// Separate STOP scenario: a fresh, empty engine, no financial frame.
					const { event, plan } = earlySimulation();
					this.#scenario = await this.#box.openEngines(
						{
							run: event.run,
							manifestHash: event.hash,
							owner: event.owner,
							generation: 1,
							qualifiedAt: plan.qualifiedAt,
						},
						this.#life.signal,
					);
					this.#guard();
					check(!this.#box.stopped());
				}
				reason = "ALARM_COMMIT";
				await this.#commit(async ({ schedule }) => {
					this.#guard();
					const watch = deadline(this.#read()),
						phase = this.#scenario ? "STOP_READY" : "WAIT";
					this.#write("phase=?,steps=steps+1,due=?", phase, watch);
					await schedule(watch);
					this.#confirmed(phase, watch, steps + 1);
					this.#turn = false;
				});
			} catch {
				await this.#halt(false, reason);
			}
		}
		stop() {
			return this.#halt(true, "STOP");
		}
		#halt(requested, reason = "WATCH_LOST") {
			this.#closing ??= boundedRelease(9500, (signal) =>
				this.#close(requested, reason, signal),
			).catch(async () => {
				this.#refuse?.("UNCERTAIN");
				// Never expose a successful terminal row whose final sync was lost.
				if (this.#ending) {
					this.#write("phase='FAILED',due=0,finished=0");
					await boundedRelease(2000, () => this.#storage.sync()).catch(
						() => {},
					);
				}
				return failed();
			});
			return this.#closing;
		}
		async #close(requested, reason, signal) {
			const r = this.#read();
			if (terminal(r)) return this.observe();
			const scenario =
				requested &&
				!this.#turn &&
				this.#live(r) &&
				r.phase === "STOP_READY" &&
				r.steps === 288 &&
				this.#scenario &&
				!this.#box.stopped();
			this.#life.abort();
			this.#challenge = undefined;
			if (!scenario) this.#refuse?.(reason);
			if (!r)
				this.#storage.sql.exec(
					"INSERT INTO early_owner VALUES(1,'','',0,0,0,'FAILED',0,'',0,0)",
				);
			else this.#write("phase='FAILED',due=0");
			const results = await Promise.allSettled([
				this.#session?.stop(),
				this.#scenario?.close(),
				this.#box.destroy(),
				this.#storage.deleteAlarm(),
			]);
			await this.#storage.sync();
			if (
				!scenario ||
				results.some((x) => x.status !== "fulfilled") ||
				results[0].value !== "COMPLETE" ||
				!this.#box.stopped() ||
				(await this.#storage.getAlarm()) !== null
			) {
				this.#refuse?.("STOP");
				return failed();
			}
			const at = now();
			check(withinRelease(signal) && at >= r.stamp && at < deadline(r));
			this.#ending = true;
			this.#write("phase='STOPPED',finished=?", at);
			await this.#storage.sync();
			check(withinRelease(signal) && now() >= at && now() < deadline(r));
			const closed = this.#read();
			check(
				this.#pinned(closed) &&
					closed.phase === "STOPPED" &&
					closed.finished === at &&
					closed.due === 0 &&
					closed.steps === 288 &&
					this.#box.stopped() &&
					(await this.#storage.getAlarm()) === null &&
					withinRelease(signal),
			);
			this.#ending = false;
			return report("STOPPED");
		}
	}
	return { AutonomousOwner, EarlyService };
}
