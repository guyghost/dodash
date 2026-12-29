import { boundedRelease, withinRelease } from "./control-limit.mjs";
import { earlyAlarmCommit } from "./early-alarm.mjs";
import {
	exactFrame,
	validClosure,
	validToken,
	validVersion,
} from "./early-closure.mjs";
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
	return validVersion(id) ? id : "";
}
function ticket(row) {
	return { opening: row.opening, controller: row.version, probe: row.probe };
}
function same(actual, expected) {
	return (
		actual &&
		Object.keys(expected).every((key) => actual[key] === expected[key])
	);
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
			exactFrame(message, ["status", "confirmed"], true),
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
		#veto = false;
		#sentStop = false;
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
    stamp INTEGER NOT NULL, due INTEGER NOT NULL, version TEXT NOT NULL,
    probe INTEGER NOT NULL, opening TEXT NOT NULL, owner TEXT NOT NULL,
    pulse TEXT NOT NULL, closing TEXT NOT NULL, finished INTEGER NOT NULL) STRICT`);
		}
		fetch() {
			return deny();
		}
		#read() {
			return this.#storage.sql
				.exec("SELECT * FROM early_control WHERE id=1")
				.toArray()[0];
		}
		#phase(phase, due, fields = {}) {
			const { stamp, pulse, owner = "", closing = "", finished = 0 } = fields;
			check(
				this.#storage.sql.exec(
					`UPDATE early_control SET phase=?, due=?,stamp=coalesce(?,stamp),pulse=coalesce(?,pulse),owner=?,closing=?,finished=? WHERE id=1`,
					phase,
					due,
					stamp ?? null,
					pulse ?? null,
					owner,
					closing,
					finished,
				).rowsWritten === 1,
			);
		}
		#deadline(row) {
			return Math.min(row.started + 1800000, row.stamp + 60000, last);
		}
		#bound(row, at) {
			return (
				row.version !== "" &&
				row.version === version(this.env) &&
				row.probe === this.env.PROBE_AT &&
				accepts(row.probe, row.started) &&
				validToken(row.opening) &&
				row.opening !== row.version &&
				Number.isSafeInteger(row.stamp) &&
				row.stamp >= row.started &&
				Number.isSafeInteger(at) &&
				at >= row.stamp &&
				at < this.#deadline(row)
			);
		}
		#live(row, at) {
			return (
				this.#bound(row, at) &&
				row.owner === "" &&
				row.closing === "" &&
				row.finished === 0 &&
				(row.pulse === ""
					? row.phase === "ACTIVE" && row.stamp === row.started
					: validToken(row.pulse) &&
						row.pulse !== row.version &&
						row.pulse !== row.opening) &&
				(row.phase === "ACTIVE"
					? row.due === this.#deadline(row)
					: row.phase === "WAIT" &&
						row.due === Math.min(row.stamp + 1000, row.started + 1800000, last))
			);
		}
		#settled(row) {
			return (
				row.phase === "STOPPED" &&
				row.due === 0 &&
				this.#bound(row, row.finished) &&
				validClosure(
					{
						status: "STOPPED",
						confirmed: true,
						opening: row.opening,
						owner: row.owner,
						pulse: row.pulse,
						closing: row.closing,
					},
					ticket(row),
					row.pulse,
				)
			);
		}
		#check(row, at = now()) {
			this.#life.signal.throwIfAborted();
			check(same(this.#read(), row) && this.#live(row, at));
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
				!this.#veto &&
				!this.#ending &&
				this.#settled(row) &&
				(await boundedRelease(5000, () => this.#storage.getAlarm())) === null &&
				!this.#ending &&
				same(this.#read(), row) &&
				this.#settled(row)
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
			let code = "ALARM_COMMIT",
				turnAt;
			try {
				// Decide which turn owns the wake inside the same short fence that
				// confirms its watchdog. A duplicate cannot consume a pending write.
				const row = await this.#confirm(async ({ schedule, active }) => {
					const previous = this.#read(),
						at = now();
					turnAt = at;
					if (first) {
						if (previous) return null;
						code = "WATCH_LOST";
						check(accepts(this.env.PROBE_AT, at) && version(this.env));
						code = "ALARM_COMMIT";
						const opening = crypto.randomUUID();
						this.#storage.sql.exec(
							"INSERT INTO early_control VALUES(1,'ACTIVE',?,?,?,?,?,?,'','','',0)",
							at,
							at,
							Math.min(at + 60000, last),
							version(this.env),
							this.env.PROBE_AT,
							opening,
						);
						check(this.#read()?.opening === opening);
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
						this.#phase("ACTIVE", this.#deadline(previous));
						check(
							same(this.#read(), {
								...previous,
								phase: "ACTIVE",
								due: this.#deadline(previous),
							}),
						);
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
				const beforeRPC = now();
				this.#check(row, beforeRPC);
				check(beforeRPC >= turnAt);
				code = "STEP";
				const owner = this.env.OWNER;
				const report = await boundedRelease(
					Math.min(5000, row.due - beforeRPC),
					() => (first ? owner.qualify(ticket(row)) : owner.observe()),
					this.#life.signal,
				);
				code = "WATCH_LOST";
				const afterRPC = now();
				this.#check(row, afterRPC);
				check(afterRPC >= beforeRPC);
				code = "STEP";
				if (!first && report?.status === "STOP_READY") {
					confirmed(report, "STOP_READY");
					return this.#halt(true, undefined, afterRPC);
				}
				confirmed(report, "RUNNING");
				const reject = (reason) => {
					code = reason;
					throw Error("UNCERTAIN");
				};
				const window = pulseWindow(now, afterRPC, row.due, reject);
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
							this.#phase("WAIT", due, { stamp: received, pulse: id });
							await schedule(due);
							active();
							this.#check(
								{ ...row, phase: "WAIT", stamp: received, pulse: id, due },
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
		#halt(scenario, code, turnAt) {
			this.#life.abort();
			return this.#close(scenario, code, turnAt).catch(() => {
				this.#refuse("UNCERTAIN");
				return this.#sentStop ? failed() : emergency(this.env);
			});
		}
		async #close(scenario, code, turnAt) {
			const row = this.#read();
			if (closed(row) && !this.#ending) return this.inspect();
			if (!scenario) {
				this.#veto = true;
				this.#refuse(code);
			}
			// A veto takes precedence even while the provisional STOPPED is syncing.
			if (this.#ending || row?.phase === "STOPPING") {
				this.#phase("FAILED", 0);
				await boundedRelease(5000, () => this.#storage.sync());
				return failed();
			}
			if (!row)
				this.#storage.sql.exec(
					"INSERT INTO early_control VALUES(1,'STOPPING',0,0,0,'',0,'','','','',0)",
				);
			else this.#phase("STOPPING", 0);
			let result = failed(),
				terminal = false;
			try {
				const pending = { ...row, phase: "STOPPING", due: 0 };
				let previous = turnAt;
				const guard = (expected) => {
					const at = now();
					check(
						!this.#veto &&
							at >= previous &&
							this.#bound(row, at) &&
							same(this.#read(), expected),
					);
					previous = at;
					return at;
				};
				// Never make the owner's independent STOP wait on a local storage effect.
				const stopped = boundedRelease(10000, async () => {
					this.#sentStop = true;
					const receipt = await this.env.OWNER.stop();
					if (scenario) guard(pending);
					return receipt;
				});
				const cleanup = async () => {
					await this.#storage.deleteAlarm();
					if (scenario) guard(pending);
					await this.#storage.sync();
					if (scenario) guard(pending);
					check((await this.#storage.getAlarm()) === null);
					if (scenario) guard(pending);
				};
				const [reply, cleared] = await Promise.allSettled([
					stopped,
					boundedRelease(10000, cleanup),
				]);
				check(
					scenario &&
						reply.status === "fulfilled" &&
						cleared.status === "fulfilled",
				);
				guard(pending);
				check(validClosure(reply.value, ticket(row), row.pulse));
				confirmed(
					await boundedRelease(5000, () => this.env.OWNER.observe()),
					"STOPPED",
				);
				const finished = guard(pending);
				const { owner, closing } = reply.value;
				const expected = {
					...pending,
					phase: "STOPPED",
					owner,
					closing,
					finished,
				};
				this.#ending = true;
				terminal = true;
				this.#phase("STOPPED", 0, { owner, closing, finished });
				await boundedRelease(5000, () => this.#storage.sync());
				guard(expected);
				check(
					(await boundedRelease(5000, () => this.#storage.getAlarm())) === null,
				);
				guard(expected);
				check(this.#settled(expected));
				result = { status: "STOPPED", alive: false, stop: false };
			} catch {
				if (scenario && !this.#veto)
					this.#refuse(terminal ? "UNCERTAIN" : "STOP");
				this.#veto = true;
				this.#phase("FAILED", 0);
				try {
					await boundedRelease(5000, () => this.#storage.sync());
				} catch {}
			} finally {
				this.#ending = false;
			}
			console.log(
				JSON.stringify({ event: "EARLY_CONTROL", status: result.status }),
			);
			return result;
		}
	}
	return { EarlyControl, ControlService };
}
