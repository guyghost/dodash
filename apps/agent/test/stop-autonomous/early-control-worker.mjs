import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { earlyAlarmCommit } from "./early-alarm.mjs";
import { pulseFrame, pulseWindow } from "./early-pulse.mjs";

const last = Date.UTC(2027, 0, 2, 22);
const deny = () => new Response(null, { status: 403 });
const failed = () => ({ status: "FAILED", alive: false, stop: true });
const closed = (row) => row?.phase === "STOPPED" || row?.phase === "FAILED";
// Even a blocked or unreadable control object must not prevent a direct veto.
async function emergency(env) {
	try {
		await boundedRelease(10000, () => env.OWNER.stop());
	} catch {}
	return failed();
}
function check(ok) {
	if (!ok) throw Error("UNCERTAIN");
}
function version(env) {
	const id = env.VERSION?.id;
	return typeof id === "string" &&
		/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			id,
		)
		? id
		: "";
}
function accepts(probe, at) {
	return (
		Number.isSafeInteger(probe) &&
		probe % 60000 === 0 &&
		probe >= Date.UTC(2026, 11, 28, 22) &&
		probe <= last - 1800000 &&
		Number.isSafeInteger(at) &&
		at >= probe &&
		at < probe + 60000 &&
		at < last
	);
}
function cron(probe) {
	const d = new Date(probe);
	return `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`;
}
function confirmed(message, status) {
	check(
		message?.confirmed === true &&
			message.status === status &&
			Object.keys(message).length === 2,
	);
}

// Only the isolated workerd fixture substitutes a clock. No runtime switch,
// command payload, market binding or admission capability exists here.
export function earlyControl(...args) {
	return createQualificationControl("P2.1z10-v1-control", ...args);
}
// The entry module fixes one identity for routing and admission. No RPC,
// binding or persisted row can select a different database.
export function createQualificationControl(
	singleton,
	DO,
	Worker,
	now,
	clockStorage = (storage) => storage,
	createRefusal = () => () => {},
) {
	const stub = (env) => env.CONTROL.get(env.CONTROL.idFromName(singleton));
	class ControlService extends Worker {
		fetch() {
			return deny();
		}
		async scheduled(event) {
			event.noRetry();
			const probe = this.env.PROBE_AT,
				at = now();
			if (
				accepts(probe, at) &&
				accepts(probe, event.scheduledTime) &&
				event.scheduledTime <= at &&
				event.cron === cron(probe)
			)
				await this.start();
		}
		async start() {
			if (!accepts(this.env.PROBE_AT, now())) return failed();
			return this.#rpc("start");
		}
		inspect() {
			return this.#rpc("inspect");
		}
		stop() {
			return this.#rpc("stop");
		}
		async #rpc(key) {
			try {
				return await boundedRelease(
					key === "stop" ? 16000 : key === "start" ? 18000 : 6000,
					() => stub(this.env)[key](),
				);
			} catch {
				return emergency(this.env);
			}
		}
	}
	class EarlyControl extends DO {
		#storage;
		#life = new AbortController();
		#commit;
		#confirming;
		#ending = false;
		#refuse;
		constructor(ctx, env) {
			super(ctx, env);
			if (ctx.id.toString() !== env.CONTROL.idFromName(singleton).toString())
				throw Error("INVALID_IDENTITY");
			this.#storage = clockStorage(ctx.storage);
			this.#commit = earlyAlarmCommit(ctx, this.#storage, this.#life.signal);
			const refuse = createRefusal();
			this.#refuse = (code) => {
				try {
					refuse(code);
				} catch {
					/* Telemetry cannot prevent a veto. */
				}
			};
			this.#storage.sql.exec(`CREATE TABLE IF NOT EXISTS early_control (
    id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, started INTEGER NOT NULL,
    stamp INTEGER NOT NULL, due INTEGER NOT NULL, version TEXT NOT NULL) STRICT`);
		}
		fetch() {
			return deny();
		}
		#read() {
			return this.#storage.sql
				.exec("SELECT * FROM early_control WHERE id=1")
				.toArray()[0];
		}
		#phase(phase, stamp, due) {
			check(
				this.#storage.sql.exec(
					"UPDATE early_control SET phase=?,stamp=?,due=? WHERE id=1",
					phase,
					stamp,
					due,
				).rowsWritten === 1,
			);
		}
		#deadline(row) {
			return Math.min(row.started + 1800000, row.stamp + 60000, last);
		}
		#live(row, at) {
			return (
				row.version !== "" &&
				row.version === version(this.env) &&
				accepts(this.env.PROBE_AT, row.started) &&
				row.stamp >= row.started &&
				Number.isSafeInteger(at) &&
				at >= row.stamp &&
				at < this.#deadline(row)
			);
		}
		#check(row, at = now()) {
			this.#life.signal.throwIfAborted();
			const current = this.#read();
			check(
				current?.phase === row.phase &&
					current.stamp === row.stamp &&
					current.due === row.due &&
					current.started === row.started &&
					current.version === row.version &&
					this.#live(current, at),
			);
		}
		// Only expose RUNNING after the input gate itself confirmed the turn.
		async #confirm(transition, window) {
			const result = await this.#commit((port) => {
				this.#confirming = transition;
				return transition(port);
			}, window);
			if (this.#confirming === transition) this.#confirming = null;
			return result;
		}
		async inspect() {
			const row = this.#read();
			if (!row) return { status: "LOCKED", alive: false, stop: false };
			if (
				row.phase === "STOPPED" &&
				!this.#ending &&
				row.version === version(this.env) &&
				accepts(this.env.PROBE_AT, row.started) &&
				(await boundedRelease(5000, () => this.#storage.getAlarm())) === null
			)
				return { status: "STOPPED", alive: false, stop: false };
			if (
				!this.#life.signal.aborted &&
				!this.#confirming &&
				["ACTIVE", "WAIT"].includes(row.phase) &&
				this.#live(row, now())
			)
				return { status: "RUNNING", alive: true, stop: false };
			return failed();
		}
		async start() {
			const at = now();
			if (
				!version(this.env) ||
				!accepts(this.env.PROBE_AT, at) ||
				this.ctx.id.toString() !==
					this.env.CONTROL.idFromName(singleton).toString()
			)
				return failed();
			return this.#run(true);
		}
		async alarm() {
			await this.#run(false);
		}
		async #run(first) {
			if (this.#life.signal.aborted) return this.inspect();
			let code = "ALARM_COMMIT";
			try {
				// Decide which turn owns the wake inside the same short fence that
				// confirms its watchdog. A duplicate cannot consume a pending write.
				const row = await this.#confirm(async ({ schedule, active }) => {
					const previous = this.#read(),
						at = now();
					if (first) {
						if (previous) return null;
						code = "WATCH_LOST";
						check(accepts(this.env.PROBE_AT, at) && version(this.env));
						code = "ALARM_COMMIT";
						this.#storage.sql.exec(
							"INSERT INTO early_control VALUES(1,'ACTIVE',?,?,?,?)",
							at,
							at,
							Math.min(at + 60000, last),
							version(this.env),
						);
					} else {
						if (!previous || closed(previous) || previous.phase === "STOPPING")
							return null;
						code = "WATCH_LOST";
						check(this.#live(previous, at));
						code = "ALARM_COMMIT";
						if (at < previous.due) {
							const alarm = await this.#storage.getAlarm();
							active();
							this.#check(previous);
							if (alarm === null) await schedule(previous.due);
							else check(alarm === previous.due);
							active();
							this.#check(previous);
							return null;
						}
						check(previous.phase === "WAIT");
						this.#phase("ACTIVE", previous.stamp, this.#deadline(previous));
					}
					const turn = this.#read();
					check(turn?.phase === "ACTIVE" && turn.due === this.#deadline(turn));
					await schedule(turn.due);
					active();
					this.#check(turn);
					return turn;
				});
				if (!row) return this.inspect();
				code = "WATCH_LOST";
				this.#check(row);
				code = "STEP";
				const owner = this.env.OWNER;
				const report = await boundedRelease(
					Math.min(5000, row.due - now()),
					() => (first ? owner.qualify() : owner.observe()),
					this.#life.signal,
				);
				code = "WATCH_LOST";
				this.#check(row);
				code = "STEP";
				if (!first && report?.status === "STOP_READY") {
					confirmed(report, "STOP_READY");
					return this.#halt(true);
				}
				confirmed(report, "RUNNING");
				const reject = (reason) => {
					code = reason;
					throw Error("UNCERTAIN");
				};
				const window = pulseWindow(now, row.stamp, row.due, reject);
				const id = crypto.randomUUID();
				code = "PULSE_EXPIRED";
				await boundedRelease(
					window.limit,
					async (signal) => {
						const live = () => {
							if (!withinRelease(signal)) reject("PULSE_EXPIRED");
							const at = window.read();
							this.#check(row, at);
							return at;
						};
						const exchange = async (message, type) => {
							live();
							let reply;
							try {
								reply = await owner.pulse(message);
							} catch {
								reject("PULSE_CONFIRM");
							}
							live();
							if (!pulseFrame(reply, type)) reject("PULSE_FORMAT");
							if (reply.id !== id) reject("PULSE_IDENTITY");
							return reply.nonce;
						};
						const nonce = await exchange({ type: "PREPARE", id }, "CHALLENGE");
						const echo = await exchange({ type: "CONFIRM", id, nonce }, "ACK");
						if (echo !== nonce) reject("PULSE_CHALLENGE");
						const received = live();
						const due = Math.min(received + 1000, row.started + 1800000, last);
						code = "ALARM_COMMIT";
						await this.#confirm(async ({ schedule, active }) => {
							live();
							this.#phase("WAIT", received, due);
							await schedule(due);
							active();
							this.#check(
								{ ...row, phase: "WAIT", stamp: received, due },
								window.read(),
							);
						}, window);
						window.read();
					},
					this.#life.signal,
				);
				return this.inspect();
			} catch {
				if (this.#life.signal.aborted) return failed();
				return this.#halt(false, code);
			}
		}
		stop() {
			return this.#halt(false, "STOP");
		}
		#halt(scenario, code) {
			this.#life.abort();
			return this.#close(scenario, code).catch(() => {
				this.#refuse("UNCERTAIN");
				return emergency(this.env);
			});
		}
		async #close(scenario, code) {
			const row = this.#read();
			if (closed(row)) return this.inspect();
			if (!scenario) this.#refuse(code);
			if (row?.phase === "STOPPING") {
				if (!scenario) this.#phase("FAILED", now(), 0);
				return failed();
			}
			if (!row)
				this.#storage.sql.exec(
					"INSERT INTO early_control VALUES(1,'STOPPING',?,?,0,'')",
					now(),
					now(),
				);
			else this.#phase("STOPPING", now(), 0);
			// Revoke first, including during an outstanding heartbeat. The private
			// STOP effect does not queue behind a producer RPC or depend on its ACK.
			let success = false;
			try {
				const stopped = boundedRelease(10000, () => this.env.OWNER.stop());
				const cleanup = async () => {
					await this.#storage.deleteAlarm();
					await this.#storage.sync();
					check((await this.#storage.getAlarm()) === null);
				};
				const [reply, cleared] = await Promise.allSettled([
					stopped,
					boundedRelease(10000, cleanup),
				]);
				check(reply.status === "fulfilled" && cleared.status === "fulfilled");
				confirmed(reply.value, "STOPPED");
				if (scenario && this.#read()?.phase === "STOPPING") {
					confirmed(
						await boundedRelease(5000, () => this.env.OWNER.observe()),
						"STOPPED",
					);
					success =
						this.#read()?.phase === "STOPPING" && this.#live(row, now());
				}
			} catch {}
			if (scenario && !success) this.#refuse("STOP");
			this.#ending = success;
			this.#phase(success ? "STOPPED" : "FAILED", now(), 0);
			let result;
			try {
				await boundedRelease(5000, () => this.#storage.sync());
				this.#ending = false;
				result = await this.inspect();
				if (success) check(result.status === "STOPPED");
			} catch {
				if (success) {
					this.#refuse("UNCERTAIN");
					this.#phase("FAILED", now(), 0);
					await boundedRelease(5000, () => this.#storage.sync());
				}
				return failed();
			}
			console.log(
				JSON.stringify({ event: "EARLY_CONTROL", status: result.status }),
			);
			return result;
		}
	}
	return { EarlyControl, ControlService };
}
