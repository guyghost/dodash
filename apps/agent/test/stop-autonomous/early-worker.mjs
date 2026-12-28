// Locked profile: the service binding has exactly four technical RPCs. Neither
// an admission packet, market transport nor a caller-selected tape is accepted.
import { boundedRelease } from "./control-limit.mjs";
import { earlyContainer } from "./early-container.mjs";
import { earlySimulation } from "./early-journal.mjs";
import { earlyQualification } from "./early-qualification.mjs";
import { check } from "./wire.mjs";

const singleton = "P2.1z10-v1-qualification";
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
const stub = (env) => env.OWNER.get(env.OWNER.idFromName(singleton));
const deadline = (r) =>
	Math.min(r.started + 1800000, r.stamp + 60000, Date.UTC(2027, 0, 2, 22));
const terminal = (r) => ["FAILED", "STOPPED"].includes(r?.phase);
export function earlyOwner(
	DO,
	Worker,
	now,
	ports = (ctx, _env, beforeCall) => ({
		storage: ctx.storage,
		box: earlyContainer(ctx.container, beforeCall),
	}),
) {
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
		#session;
		#turn;
		#closing;
		#scenario;
		#life = new AbortController();
		constructor(ctx, env) {
			super(ctx, env);
			const { storage, box } = ports(ctx, env, () => {
				this.#guard();
				check(++this.#turn.calls <= 800, "BUDGET");
			});
			this.#storage = storage;
			this.#box = box;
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
		async #schedule(due) {
			await this.#storage.setAlarm(due);
			await this.#storage.sync();
			check((await this.#storage.getAlarm()) === due);
		}
		async qualify() {
			if (this.#read()) return this.observe();
			const started = now(),
				{ VERSION, IMAGE, PROBE_AT: probe } = this.env;
			const r = {
				version: VERSION?.id,
				image: IMAGE,
				probe,
				started,
				stamp: started,
			};
			if (!this.#pinned(r) || !this.#box.stopped()) return failed();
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
			try {
				this.#session = earlyQualification({
					storage: this.#storage,
					...this.#box,
					guard: () => this.#guard(),
				});
				await this.#schedule(due);
				return this.observe();
			} catch {
				return this.#halt(false);
			}
		}
		async observe() {
			const r = this.#read();
			if (!r) return failed();
			if (terminal(r))
				return this.#pinned(r) &&
					r.phase === "STOPPED" &&
					r.steps === 288 &&
					r.finished >= r.stamp &&
					r.finished < deadline(r) &&
					this.#box.stopped() &&
					(await this.#storage.getAlarm()) === null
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
			try {
				const r = this.#read(),
					at = now();
				// A final causal ACK may cross the transition to STOP_READY. It must
				// neither restart the producer nor extend the STOP watchdog.
				check(
					this.#live(r) &&
						["WAIT", "QUEUED", "BUSY", "STOP_READY"].includes(r.phase),
				);
				check(
					uuid(message?.id) &&
						Object.keys(message).length === 2 &&
						message.id !== r.pulse &&
						Number.isSafeInteger(message.at) &&
						message.at >= r.stamp &&
						message.at <= at &&
						at - message.at < 2000,
				);
				// Heartbeats while busy establish life only. Never accumulate work credits.
				if (r.phase === "WAIT") {
					const due = at + 1;
					this.#write(
						"phase='QUEUED',pulse=?,stamp=?,due=?",
						message.id,
						at,
						due,
					);
					await this.#schedule(due);
				} else {
					if (r.phase === "STOP_READY") this.#write("pulse=?", message.id);
					else this.#write("pulse=?,stamp=?", message.id, at);
					await this.#storage.sync();
				}
				const next = this.#read();
				check(
					this.#live(next) &&
						next.pulse === message.id &&
						now() - message.at < 2000,
				);
				return { id: message.id, ackAt: now() };
			} catch {
				return this.#halt(false);
			}
		}
		async alarm() {
			const r = this.#read();
			if (!r || terminal(r) || this.#turn) return;
			try {
				check(this.#live(r));
				if (now() < r.due) {
					await this.#schedule(r.due);
					return;
				}
				check(r.phase === "QUEUED" && r.steps < 288);
				const due = Math.min(now() + 120000, r.started + 1800000);
				this.#turn = { calls: 0 };
				this.#write("phase='BUSY',due=?", due);
				await this.#schedule(due);
				this.#guard();
				const result = await boundedRelease(
					due - now(),
					() => this.#session.step(),
					this.#life.signal,
				);
				this.#guard();
				check(result === (r.steps === 287 ? "SEALED" : "RUNNING"));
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
				const watch = deadline(this.#read());
				this.#write(
					"phase=?,steps=steps+1,due=?",
					this.#scenario ? "STOP_READY" : "WAIT",
					watch,
				);
				await this.#schedule(watch);
			} catch {
				await this.#halt(false);
			} finally {
				this.#turn = false;
			}
		}
		stop() {
			return this.#halt(true);
		}
		#halt(requested) {
			if (!this.#closing) this.#closing = this.#close(requested);
			return this.#closing;
		}
		async #close(requested) {
			const r = this.#read();
			if (terminal(r)) return this.observe();
			const scenario =
				requested &&
				this.#live(r) &&
				r.phase === "STOP_READY" &&
				r.steps === 288 &&
				this.#scenario &&
				!this.#box.stopped();
			this.#life.abort();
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
			const at = now();
			if (
				!scenario ||
				results.some((x) => x.status !== "fulfilled") ||
				results[0].value !== "COMPLETE" ||
				!this.#box.stopped() ||
				(await this.#storage.getAlarm()) !== null ||
				at < r.stamp ||
				at >= deadline(r)
			)
				return failed();
			this.#write("phase='STOPPED',finished=?", at);
			await this.#storage.sync();
			return this.observe();
		}
	}
	return { AutonomousOwner, EarlyService };
}
