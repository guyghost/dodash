import { boundedRelease } from "./control-limit.mjs";

const singleton = "P2.1z10-v1-control";
const last = Date.UTC(2027, 0, 2, 22);
const deny = () => new Response(null, { status: 403 });
const failed = () => ({ status: "FAILED", alive: false, stop: true });
const closed = (row) => row?.phase === "STOPPED" || row?.phase === "FAILED";
const stub = (env) => env.CONTROL.get(env.CONTROL.idFromName(singleton));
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
export function earlyControl(
	DO,
	Worker,
	now,
	clockStorage = (storage) => storage,
) {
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
		constructor(ctx, env) {
			super(ctx, env);
			this.#storage = clockStorage(ctx.storage);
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
		#check(row) {
			const current = this.#read();
			check(
				current?.phase === "ACTIVE" &&
					current.stamp === row.stamp &&
					this.#live(row, now()),
			);
		}
		async #schedule(due) {
			await this.#storage.setAlarm(due);
			await this.#storage.sync();
			check((await this.#storage.getAlarm()) === due);
		}
		async inspect() {
			const row = this.#read();
			if (!row) return { status: "LOCKED", alive: false, stop: false };
			if (
				row.phase === "STOPPED" &&
				row.version === version(this.env) &&
				accepts(this.env.PROBE_AT, row.started) &&
				(await this.#storage.getAlarm()) === null
			)
				return { status: "STOPPED", alive: false, stop: false };
			if (["ACTIVE", "WAIT"].includes(row.phase) && this.#live(row, now()))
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
			if (this.#read()) return this.inspect();
			const due = Math.min(at + 60000, last);
			this.#storage.sql.exec(
				"INSERT INTO early_control VALUES(1,'ACTIVE',?,?,?,?)",
				at,
				at,
				due,
				version(this.env),
			);
			return this.#run(this.#read(), true);
		}
		async alarm() {
			try {
				const row = this.#read();
				if (!row || closed(row) || row.phase === "STOPPING") return;
				if (!this.#live(row, now())) return await this.stop();
				if (now() < row.due) {
					const alarm = await this.#storage.getAlarm();
					const current = this.#read();
					if (current.phase !== row.phase || current.due !== row.due) return;
					if (alarm === null) await this.#schedule(row.due);
					else check(alarm === row.due);
					return;
				}
				check(row.phase === "WAIT");
				this.#phase("ACTIVE", row.stamp, this.#deadline(row));
				await this.#run(this.#read(), false);
			} catch {
				try {
					await this.stop();
				} catch {
					await emergency(this.env);
				}
			}
		}
		async #run(row, first) {
			try {
				// A durable watchdog is armed before any owner effect. An interrupted
				// ACTIVE turn is never replayed, even if its RPC outcome was lost.
				await this.#schedule(row.due);
				this.#check(row);
				const owner = this.env.OWNER;
				const report = await boundedRelease(
					Math.min(5000, row.due - now()),
					() => (first ? owner.qualify() : owner.observe()),
				);
				this.#check(row);
				if (!first && report?.status === "STOP_READY") {
					confirmed(report, "STOP_READY");
					return await this.#halt(true);
				}
				confirmed(report, "RUNNING");
				const id = crypto.randomUUID(),
					at = now();
				const ack = await boundedRelease(Math.min(2000, row.due - at), () =>
					owner.pulse({ id, at }),
				);
				const received = now();
				this.#check(row);
				check(
					ack?.id === id &&
						Object.keys(ack).length === 2 &&
						Number.isSafeInteger(ack.ackAt) &&
						at <= ack.ackAt &&
						ack.ackAt <= received &&
						received - at < 2000,
				);
				const due = Math.min(received + 1000, row.started + 1800000, last);
				this.#phase("WAIT", received, due);
				await this.#schedule(due);
				return this.inspect();
			} catch {
				return this.stop();
			}
		}
		stop() {
			return this.#halt(false);
		}
		async #halt(scenario) {
			const row = this.#read();
			if (closed(row)) return this.inspect();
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
				const [reply, cleared] = await Promise.allSettled([stopped, cleanup()]);
				check(reply.status === "fulfilled" && cleared.status === "fulfilled");
				confirmed(reply.value, "STOPPED");
				if (scenario) {
					confirmed(
						await boundedRelease(5000, () => this.env.OWNER.observe()),
						"STOPPED",
					);
					success =
						this.#read()?.phase === "STOPPING" && this.#live(row, now());
				}
			} catch {}
			this.#phase(success ? "STOPPED" : "FAILED", now(), 0);
			await this.#storage.sync();
			const result = await this.inspect();
			console.log(
				JSON.stringify({ event: "EARLY_CONTROL", status: result.status }),
			);
			return result;
		}
	}
	return { EarlyControl, ControlService };
}
