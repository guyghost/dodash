// The operational trigger is a wakeup, never an authorization. No packet or
// caller gets to select an identity, clock, window, storage key or RPC method.
import { boundedRelease } from "./control-limit.mjs";
import { earlyControl } from "./early-control-worker.mjs";
import { createEarlyMailbox } from "./early-mailbox.mjs";

const singleton = "P2.1z10a-supervisor";
const qualification = "P2.1z10-v1-control";
const stub = (ns, key) => ns.get(ns.idFromName(key));
const uuid = (v) =>
	typeof v === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		v,
	);
const digest = (v) =>
	typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && v !== "0".repeat(64);
const failed = () => ({ status: "FAILED", alive: false, stop: true });
const inactive = (status) => ({ status, alive: false, stop: false });
const time = Number.isSafeInteger;
const notice = 30 * 60000;
const lease = 86400000 + 15 * 60000;
const allowed = (start) =>
	time(start) &&
	start % 86400000 === 0 &&
	start >= Date.UTC(2026, 11, 30) &&
	start <= Date.UTC(2027, 0, 3);
function check(ok) {
	if (!ok) throw Error("UNCERTAIN");
}
function confirmed(value, status) {
	check(
		value?.confirmed === true &&
			value.status === status &&
			Object.keys(value).length === 2,
	);
}
function scheduledStart(at, scheduled, cron, probe) {
	if (!time(at) || !time(scheduled) || scheduled > at) return null;
	const minute = scheduled - (scheduled % 60000);
	const start = minute + notice;
	if (!allowed(start) || minute === probe || at >= minute + 60000) return null;
	const d = new Date(minute);
	return cron === `30 23 ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`
		? start
		: null;
}
async function emergency(env) {
	try {
		await boundedRelease(11000, () => env.OWNER.pilotStop());
	} catch {}
	return failed();
}
export function earlySupervisor(DO, Worker, now, clockStorage = (s) => s) {
	const { EarlyControl, ControlService: QualificationService } = earlyControl(
		DO,
		Worker,
		now,
		clockStorage,
	);
	class ControlService extends QualificationService {
		async scheduled(event) {
			const { scheduledTime, cron } = event;
			if (!scheduledStart(now(), scheduledTime, cron, this.env.PROBE_AT))
				return super.scheduled(event);
			event.noRetry();
			await this.#supervise("launch", scheduledTime, cron);
		}
		supervisorInspect() {
			return this.#supervise("inspect");
		}
		supervisorStop() {
			return this.#supervise("stop");
		}
		alert(message) {
			return this.#supervise("alert", message);
		}
		async #supervise(method, ...args) {
			try {
				return await boundedRelease(
					method === "alert" ? 2000 : method === "launch" ? 45000 : 15000,
					() => stub(this.env.SUPERVISOR, singleton)[method](...args),
				);
			} catch {
				return emergency(this.env);
			}
		}
	}
	class EarlySupervisor extends DO {
		#db;
		#pulse;
		#closing;
		constructor(ctx, env) {
			super(ctx, env);
			this.#db = clockStorage(ctx.storage);
			this.#db.sql.exec(`CREATE TABLE IF NOT EXISTS early_supervisor(
    id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, start INTEGER NOT NULL,
    stamp INTEGER NOT NULL, due INTEGER NOT NULL, worker TEXT NOT NULL, control TEXT NOT NULL,
    qualified TEXT NOT NULL, challenge TEXT NOT NULL, packet TEXT NOT NULL) STRICT`);
			this.#db.sql.exec(
				"CREATE TABLE IF NOT EXISTS early_alert(id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT",
			);
		}
		fetch() {
			return new Response(null, { status: 403 });
		}
		#read() {
			return this.#db.sql
				.exec("SELECT * FROM early_supervisor WHERE id=1")
				.toArray()[0];
		}
		#update(sql, ...values) {
			check(
				this.#db.sql.exec(
					`UPDATE early_supervisor SET ${sql} WHERE id=1`,
					...values,
				).rowsWritten === 1,
			);
		}
		#identity() {
			return (
				this.ctx.id.toString() ===
				this.env.SUPERVISOR.idFromName(singleton).toString()
			);
		}
		#live(row, at) {
			return (
				this.#identity() &&
				uuid(row.control) &&
				row.control === this.env.VERSION?.id &&
				allowed(row.start) &&
				row.stamp >= row.start - notice &&
				time(at) &&
				at >= row.stamp &&
				at < row.stamp + 60000 &&
				at < row.start + (row.packet ? lease : 0)
			);
		}
		#guard() {
			const r = this.#read(),
				at = now();
			check(r?.phase === "ACTIVE" && this.#live(r, at) && at < r.due);
			return r;
		}
		async #schedule(due) {
			await this.#db.setAlarm(due);
			await this.#db.sync();
			check((await this.#db.getAlarm()) === due);
		}
		async inspect() {
			const before = this.#read();
			const alarm = await this.#db.getAlarm(),
				r = this.#read();
			if (!r) return alarm === null ? inactive("LOCKED") : failed();
			if (
				r.phase === "COMPLETE" &&
				r.control === this.env.VERSION?.id &&
				alarm === null
			)
				return inactive("COMPLETE");
			if (r.phase === "WAIT" || r.phase === "ACTIVE") {
				if (!this.#live(r, now()) || (r.phase === "ACTIVE" && now() >= r.due))
					return this.stop();
				if (alarm !== r.due) {
					// A concurrent alarm delivery can advance the row across getAlarm().
					if (before?.phase === r.phase && before.due === r.due)
						return this.stop();
					return failed();
				}
				const running =
					r.packet &&
					this.#db.sql.exec("SELECT 1 FROM early_alert LIMIT 1").toArray()
						.length === 1;
				return {
					status: running ? "RUNNING" : "PENDING",
					alive: true,
					stop: false,
				};
			}
			return failed();
		}
		async launch(scheduled, cron) {
			const at = now(),
				start = scheduledStart(at, scheduled, cron, this.env.PROBE_AT);
			if (!start || !this.#identity() || !uuid(this.env.VERSION?.id))
				return failed();
			if (this.#read()) return this.inspect();
			this.#db.sql.exec(
				"INSERT INTO early_supervisor VALUES(1,'ACTIVE',?,?,?,'',?,'','','')",
				start,
				at,
				at + 30000,
				this.env.VERSION.id,
			);
			return this.#turn();
		}
		async alarm() {
			try {
				const r = this.#read();
				if (!r || !["ACTIVE", "WAIT"].includes(r.phase)) return;
				check(this.#live(r, now()));
				if (now() < r.due) {
					const alarm = await this.#db.getAlarm(),
						current = this.#read();
					if (current.phase !== r.phase || current.due !== r.due) return;
					if (alarm === null) await this.#schedule(r.due);
					else check(alarm === r.due);
					return;
				}
				// ACTIVE is an unresolved effect. Never retry a challenge or an arm.
				check(r.phase === "WAIT");
				this.#update(
					"phase='ACTIVE',due=?",
					Math.min(now() + 30000, r.stamp + 60000),
				);
				await this.#turn();
			} catch {
				await this.stop();
			}
		}
		async #turn() {
			try {
				await this.#schedule(this.#guard().due);
				const row = this.#guard();
				const complete = await boundedRelease(row.due - now(), () =>
					this.#poll(row),
				);
				const current = this.#guard(),
					at = now();
				if (complete) {
					await this.#db.deleteAlarm();
					await this.#db.sync();
					check((await this.#db.getAlarm()) === null);
					this.#guard();
					this.#update("phase='COMPLETE',stamp=?,due=0", now());
					await this.#db.sync();
				} else {
					const due = Math.min(
						at + 10000,
						current.start + (current.packet ? lease : 0),
					);
					this.#update("phase='WAIT',stamp=?,due=?", at, due);
					await this.#schedule(due);
				}
				return await this.inspect();
			} catch {
				return this.stop();
			}
		}
		async #pin(field, seal) {
			this.#guard();
			check(digest(seal));
			this.#update(`${field}=?`, seal);
			await this.#db.sync();
			check(this.#guard()[field] === seal);
		}
		async #poll(row) {
			const { OWNER: owner } = this.env;
			const { start, control } = row;
			const previous = await stub(this.env.CONTROL, qualification).inspect();
			check(
				previous?.status === "STOPPED" &&
					previous.alive === false &&
					previous.stop === false,
			);
			this.#guard();
			const worker = await owner.identity();
			this.#guard();
			check(
				uuid(worker) &&
					worker !== control &&
					(!row.worker || worker === row.worker),
			);
			const mail = createEarlyMailbox({
				bucket: this.env.MAILBOX,
				workerVersion: worker,
				controlVersion: control,
			});
			if (!row.qualified) {
				const proof = await mail.take("QUALIFIED");
				this.#guard();
				check(proof && !row.worker && !row.challenge && !row.packet);
				this.#update("worker=?", worker);
				await this.#pin("qualified", proof.seal);
				await mail.check("QUALIFIED", proof.seal);
				this.#guard();
				const reply = await owner.challenge(proof.bytes, control);
				this.#guard();
				check(
					reply?.status === "CHALLENGED" &&
						reply.confirmed === true &&
						reply.startAt === start &&
						digest(reply.challenge) &&
						Object.keys(reply).length === 4,
				);
				await this.#pin("challenge", await mail.publish(reply.challenge));
				return false;
			}
			check(row.worker === worker);
			await mail.check("QUALIFIED", row.qualified);
			await mail.check("CHALLENGE", row.challenge);
			this.#guard();
			if (!row.packet) {
				if (now() <= start - 300000) return false;
				const packet = await mail.take("ARM");
				if (!packet) return false;
				await this.#pin("packet", packet.seal);
				await mail.check("ARM", packet.seal);
				this.#guard();
				check(now() < start);
				confirmed(await owner.arm(packet.bytes, control), "RUNNING");
				this.#guard();
			} else {
				await mail.check("ARM", row.packet);
				this.#guard();
				const report = await owner.pilotObserve(control);
				this.#guard();
				if (report?.status === "COMPLETE") {
					confirmed(report, "COMPLETE");
					check(now() >= start + 86460000 && !(await mail.stopped()));
					return true;
				}
				confirmed(report, "RUNNING");
			}
			check(!(await mail.stopped()));
			this.#guard();
			const message = { id: crypto.randomUUID(), at: now() };
			const pulse = { at: message.at, ack: null };
			this.#pulse = pulse;
			try {
				const ack = await boundedRelease(2000, () =>
					owner.pilotPulse(message, control),
				);
				this.#guard();
				const received = now();
				check(
					this.#pulse === pulse &&
						pulse.ack !== null &&
						pulse.ack >= pulse.at &&
						ack?.id === message.id &&
						Object.keys(ack).length === 2 &&
						time(ack.ackAt) &&
						ack.ackAt >= pulse.ack &&
						ack.ackAt <= received &&
						received - message.at < 2000,
				);
			} finally {
				this.#pulse = null;
			}
			check(!(await mail.stopped()));
			return false;
		}
		// The pilot's watch must make a separate, causal round trip to this object.
		// A pulse reply alone cannot mint its own ACK. Never log the projection.
		async alert(message) {
			try {
				const pulse = this.#pulse,
					at = now();
				this.#guard();
				check(
					pulse &&
						pulse.ack === null &&
						uuid(message?.id) &&
						Object.keys(message).length === 3 &&
						["HEALTHY", "WAITING"].includes(message.status) &&
						time(message.at) &&
						message.at >= pulse.at &&
						message.at <= at &&
						at - pulse.at < 2000,
				);
				pulse.ack = -1;
				this.#db.sql.exec(
					"INSERT INTO early_alert VALUES(?,?)",
					message.id,
					message.at,
				);
				await this.#db.sync();
				this.#guard();
				const ackAt = now();
				check(this.#pulse === pulse && ackAt >= at && ackAt - pulse.at < 2000);
				pulse.ack = ackAt;
				return { id: message.id, ackAt };
			} catch {
				return this.stop();
			}
		}
		stop() {
			this.#closing ??= this.#halt().catch(() => emergency(this.env));
			return this.#closing;
		}
		async #halt() {
			const r = this.#read();
			if (r?.phase === "COMPLETE" || r?.phase === "FAILED")
				return this.inspect();
			this.#pulse = null;
			if (r) this.#update("phase='STOPPING',due=0");
			else
				this.#db.sql.exec(
					"INSERT INTO early_supervisor VALUES(1,'STOPPING',0,0,0,'','','','','')",
				);
			// Veto immediately, including while a mailbox operation or pulse is blocked.
			const [reply, cleanup] = await Promise.allSettled([
				boundedRelease(11000, () => this.env.OWNER.pilotStop()),
				boundedRelease(5000, async () => {
					await this.#db.deleteAlarm();
					await this.#db.sync();
					check((await this.#db.getAlarm()) === null);
				}),
			]);
			if (
				reply.status === "fulfilled" &&
				cleanup.status === "fulfilled" &&
				reply.value?.status === "STOPPED" &&
				reply.value.confirmed === true
			)
				this.#update("phase='FAILED'");
			await this.#db.sync();
			return failed();
		}
	}
	return { EarlyControl, EarlySupervisor, ControlService };
}
