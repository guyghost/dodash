// Private operational owner. This class has no qualification or simulation RPC.
import { signedJournalFence } from "./control.mjs";
import { boundedRelease } from "./control-limit.mjs";
import { createEarlyAuthority } from "./early-authority.mjs";
import { earlyContainer } from "./early-container.mjs";
import { earlyEgress } from "./early-egress.mjs";
import { createEarlyJournal } from "./early-journal.mjs";
import { createEarlySession } from "./early-session.mjs";
import { readTip } from "./journal-proof.mjs";
import { journalSql } from "./journal-sql.mjs";
import { check } from "./wire.mjs";

const owner = "early-pilot-owner";
const singleton = "P2.1z10-v1-pilot";
const qualification = "P2.1z10-v1-qualification";
const result = (status) => ({
	status,
	confirmed: !["BLOCKED", "FAILED"].includes(status),
});
const terminal = (r) => ["STOPPED", "COMPLETE", "FAILED"].includes(r?.phase);
const uuid = (value) =>
	typeof value === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		value,
	);
function snapshot(bytes) {
	check(
		bytes instanceof Uint8Array &&
			bytes.byteLength > 0 &&
			bytes.byteLength <= 512 * 1024,
	);
	return new Uint8Array(bytes);
}
export function defaultPilotPorts(ctx, env, beforeCall) {
	return {
		storage: ctx.storage,
		box: earlyContainer(ctx.container, beforeCall),
		market: earlyEgress,
		alert: (message) => env.WATCH.alert(message),
		async waitUntil(at, signal) {
			signal.throwIfAborted();
			await scheduler.wait(Math.max(0, at - Date.now()), { signal });
			signal.throwIfAborted();
		},
	};
}

export function earlyPilotOwner(
	DO,
	{ pins, now = Date.now, ports = defaultPilotPorts },
) {
	return class EarlyPilot extends DO {
		#db;
		#box;
		#ports;
		#fence;
		#session;
		#closing;
		#attaching;
		#busy = false;
		#calls = 0;
		#pulse = false;
		constructor(ctx, env) {
			super(ctx, env);
			this.#ports = ports(ctx, env, () => this.#guard());
			this.#db = this.#ports.storage;
			this.#box = this.#ports.box;
			this.#fence = signedJournalFence(this.#db);
			this.#db.sql.exec(`CREATE TABLE IF NOT EXISTS early_pilot(
 id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, stamp INTEGER NOT NULL,
 worker TEXT NOT NULL, control TEXT NOT NULL, image TEXT NOT NULL, audit BLOB NOT NULL, proof TEXT NOT NULL) STRICT`);
			this.#db.sql.exec(
				"CREATE TABLE IF NOT EXISTS early_pulse(id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT",
			);
		}
		fetch() {
			return new Response(null, { status: 403 });
		}
		#read() {
			return this.#db.sql
				.exec(
					"SELECT phase,stamp,worker,control,image,proof FROM early_pilot WHERE id=1",
				)
				.toArray()[0];
		}
		#set(from, phase) {
			check(
				this.#db.sql.exec(
					"UPDATE early_pilot SET phase=? WHERE id=1 AND phase=?",
					phase,
					from,
				).rowsWritten === 1,
			);
		}
		#identity(control) {
			check(
				this.ctx.id.toString() ===
					this.env.OWNER.idFromName(singleton).toString() &&
					uuid(this.env.VERSION?.id) &&
					uuid(control),
			);
			return {
				workerVersion: this.env.VERSION.id,
				controlVersion: control,
				image: this.env.IMAGE,
			};
		}
		#pinned(r, control) {
			const { workerVersion, image } = this.#identity(control);
			check(
				r.worker === workerVersion &&
					r.control === control &&
					r.image === image &&
					Number.isSafeInteger(now()) &&
					now() >= r.stamp,
			);
		}
		#live(control, phase = "RUNNING") {
			this.#fence.active();
			const r = this.#read();
			this.#pinned(r, control);
			check(
				r.phase === phase && (phase !== "RUNNING" || now() < r.stamp + 60000),
				"WATCH_LOST",
			);
			return r;
		}
		#guard() {
			const r = this.#read();
			check(
				["ARMING", "RUNNING"].includes(r.phase) &&
					(this.#busy || this.#attaching),
				"STOP",
			);
			this.#live(r.control, r.phase);
			const bytes = this.#db.sql.databaseSize;
			check(
				Number.isSafeInteger(bytes) &&
					bytes >= 0 &&
					bytes < 9000000000 &&
					++this.#calls <= 800,
				"BUDGET",
			);
		}
		async #exclusive() {
			const ns = this.env.OWNER;
			const state = await boundedRelease(4000, () =>
				ns.get(ns.idFromName(qualification)).observe(),
			);
			check(
				state?.status === "STOPPED" &&
					state.confirmed === true &&
					Object.keys(state).length === 2 &&
					this.#box.stopped() &&
					(await this.#db.getAlarm()) === null,
			);
			this.#fence.fresh();
		}
		async #authority(control) {
			return createEarlyAuthority({
				pins,
				owner,
				now,
				...this.#identity(control),
			});
		}
		async #verify(row) {
			const authority = await this.#authority(row.control);
			this.#pinned(row, row.control);
			const [{ audit }] = this.#db.sql
				.exec("SELECT audit FROM early_pilot WHERE id=1")
				.toArray();
			const q = await authority.qualify(new Uint8Array(audit));
			check(q.qualificationHash === row.proof);
			return {
				admission: authority.admission(this.#db, q),
				records: q.records,
			};
		}
		async #proof(control, phase) {
			const checked = await this.#verify(this.#live(control, phase));
			this.#live(control, phase);
			return checked;
		}
		async challenge(bytes, control) {
			if (this.#busy || this.#read()) return result("BLOCKED");
			this.#busy = true;
			try {
				const raw = snapshot(bytes);
				const authority = await this.#authority(control);
				const q = await authority.qualify(raw);
				await this.#exclusive();
				const { workerVersion, image } = this.#identity(control);
				this.#db.sql.exec(
					"INSERT INTO early_pilot VALUES(1,'ISSUING',?,?,?,?,CAST(? AS BLOB),?)",
					now(),
					workerVersion,
					control,
					image,
					new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
						raw,
					),
					q.qualificationHash,
				);
				const challenge = await authority.admission(this.#db, q).challenge();
				check(
					typeof challenge === "string" && /^[a-f0-9]{64}$/.test(challenge),
				);
				this.#live(control, "ISSUING");
				this.#set("ISSUING", "CHALLENGED");
				await this.#db.sync();
				this.#live(control, "CHALLENGED");
				return { ...result("CHALLENGED"), challenge, startAt: q.plan.startAt };
			} catch {
				if (this.#read()) await this.#halt("UNCERTAIN");
				return result("BLOCKED");
			} finally {
				this.#busy = false;
			}
		}
		#create(binding, records, restoring) {
			check(
				binding?.event?.type === "ARM" &&
					binding.event.manifest.owner === owner,
			);
			const { storage, alert, market, waitUntil, box } = this.#ports;
			const request = market({
				binding,
				storage,
				now,
				projection: () => this.#session.projection(),
				guard: () => this.#guard(),
			});
			this.#session = createEarlySession({
				storage,
				binding,
				records,
				now,
				waitUntil,
				alert,
				request,
				openEngines: box.openEngines,
				stopped: box.stopped,
				restoring,
			});
		}
		async arm(bytes, control) {
			if (this.#busy || this.#read()?.phase !== "CHALLENGED")
				return result("BLOCKED");
			this.#busy = true;
			this.#calls = 0;
			try {
				const raw = snapshot(bytes);
				const { admission, records } = await this.#proof(control, "CHALLENGED");
				await this.#exclusive();
				this.#live(control, "CHALLENGED");
				this.#set("CHALLENGED", "ARMING");
				const binding = await admission.admit(raw);
				this.#live(control, "ARMING");
				this.#create(binding, records, false);
				check((await this.#session.start()) === "SCHEDULED");
				this.#live(control, "ARMING");
				this.#db.sql.exec("UPDATE early_pilot SET stamp=? WHERE id=1", now());
				this.#set("ARMING", "RUNNING");
				await this.#db.sync();
				return await this.observe(control);
			} catch {
				await this.#halt("UNCERTAIN");
				return result("BLOCKED");
			} finally {
				this.#busy = false;
			}
		}
		async #restore(control, fired) {
			this.#live(control);
			const { admission, records } = await this.#proof(control, "RUNNING");
			const binding = await admission.restore();
			this.#live(control);
			check(binding);
			const [slice] = this.#db.sql
				.exec("SELECT phase,at FROM release_slice WHERE singleton=1")
				.toArray();
			check(slice?.phase === "WAITING");
			const alarm = await this.#db.getAlarm();
			// workerd consumes the alarm on entry. Only that very callback may replace
			// a consumed wake with the same already-due durable ordinal for transfer.
			if (fired && alarm === null && now() >= slice.at) {
				this.#live(control);
				await this.#db.setAlarm(slice.at);
				await this.#db.sync();
				if (this.#closing) await this.#db.deleteAlarm();
			} else check(alarm === slice.at);
			this.#live(control);
			await this.#box.destroy();
			check(this.#box.stopped());
			this.#live(control);
			this.#create(binding, records, true);
			check((await this.#session.recover()) === "RECOVERED");
			this.#live(control);
		}
		async #attach(control, fired = false) {
			this.#live(control);
			if (!this.#attaching && !this.#session) {
				this.#calls = 0;
				this.#attaching = this.#restore(control, fired).finally(() => {
					this.#attaching = null;
				});
			}
			if (this.#attaching) await this.#attaching;
			this.#live(control);
		}
		async observe(control) {
			try {
				const r = this.#read();
				if (!r) return result("BLOCKED");
				this.#pinned(r, control);
				if (terminal(r)) return await this.#terminal(r);
				if (r.phase === "CHALLENGED") return result("BLOCKED");
				await this.#attach(control);
				const alarm = await this.#db.getAlarm();
				const { confirmed, head } = this.#session.projection();
				this.#live(control);
				check(
					confirmed &&
						head.owner &&
						!head.state.simulated &&
						head.state.mode === "EARLY" &&
						now() < head.state.watchUntil &&
						now() < head.state.leaseUntil &&
						!this.#box.stopped(),
				);
				if (!this.#busy || head.state.code === "ARMED")
					check(this.#fence.waiting(head).at === alarm);
				return result("RUNNING");
			} catch {
				await this.#halt("UNCERTAIN");
				return result("FAILED");
			}
		}
		async pulse(message, control) {
			if (this.#pulse) return this.#halt("WATCH_LOST");
			this.#pulse = true;
			try {
				const r = this.#live(control);
				const { id, at } = message;
				check(
					uuid(id) &&
						Object.keys(message).length === 2 &&
						Number.isSafeInteger(at) &&
						at >= r.stamp &&
						at <= now() &&
						now() - at < 2000,
				);
				this.#db.sql.exec("INSERT INTO early_pulse VALUES(?,?)", id, at);
				await this.#db.sync();
				await this.#attach(control);
				check(["WAITING", "HEALTHY"].includes(await this.#session.pulse()));
				this.#live(control);
				this.#db.sql.exec("UPDATE early_pilot SET stamp=? WHERE id=1", now());
				await this.#db.sync();
				this.#live(control);
				const ackAt = now();
				check(ackAt >= at && ackAt - at < 2000);
				return { id, ackAt };
			} catch {
				return this.#halt("WATCH_LOST");
			} finally {
				this.#pulse = false;
			}
		}
		async alarm() {
			if (this.#busy) return;
			this.#busy = true;
			this.#calls = 0;
			try {
				const r = this.#read();
				if (!r || terminal(r)) return;
				// Include cold transfer and reader drain in this invocation's budget.
				const status = await boundedRelease(120000, async (signal) => {
					await this.#attach(r.control, true);
					signal.throwIfAborted();
					const state = await this.#session.alarm();
					if (state === "SCHEDULED") await this.#session.flush();
					return state;
				});
				if (status === "STOPPED") return await this.#halt("UNCERTAIN");
				this.#live(r.control);
				if (status === "COMPLETE") {
					this.#set("RUNNING", "COMPLETE");
					await this.#db.sync();
					return await this.#terminal(this.#read());
				}
				check(status === "SCHEDULED" || status === "DUPLICATE");
				const alarm = await this.#db.getAlarm();
				const { head, confirmed } = this.#session.projection();
				check(confirmed && this.#fence.waiting(head).at === alarm);
			} catch {
				await this.#halt("UNCERTAIN");
			} finally {
				this.#busy = false;
			}
		}
		async #terminal(r) {
			if (!this.#box.stopped() || (await this.#db.getAlarm()) !== null)
				return result("FAILED");
			if (r.phase === "COMPLETE") {
				const [slice] = this.#db.sql
					.exec(
						"SELECT root FROM release_slice WHERE phase='COMPLETE' AND owner='' AND singleton=1",
					)
					.toArray();
				this.#fence.active();
				const { head } = readTip(journalSql(this.#db));
				if (
					!slice?.root ||
					head.root !== slice.root ||
					head.owner !== "" ||
					head.state.code !== "COMPLETE" ||
					head.state.simulated ||
					head.state.mode !== "EARLY"
				)
					return result("FAILED");
			}
			return result(r.phase);
		}
		stop() {
			return this.#halt("STOP");
		}
		#halt(code) {
			this.#closing ??= this.#shutdown(code).catch(() => result("FAILED"));
			return this.#closing;
		}
		async #stopJournal(r, code) {
			if (this.#session) await this.#session.stop(code);
			if (r?.phase !== "RUNNING" && r?.phase !== "STOPPING") return;
			if (
				!this.#db.sql
					.exec("SELECT name FROM sqlite_master WHERE name='aj_head'")
					.toArray().length
			)
				return;
			// A cold STOP needs no lease, network or engine. Persist the veto first,
			// then authenticate the journal independently before retiring its owner.
			if (readTip(journalSql(this.#db)).head.owner) {
				const { admission } = await this.#verify(r);
				const binding = await admission.restore();
				const journal = createEarlyJournal(this.#db, { binding, now, owner });
				await journal.veto(
					code === "STOP"
						? { type: code, now: now() }
						: { type: "HALT", code, now: now() },
				);
			}
			check(readTip(journalSql(this.#db)).head.owner === "");
		}
		async #shutdown(code) {
			let durable = false,
				r;
			try {
				r = this.#read();
				if (terminal(r)) return await this.#terminal(r);
				this.#fence.veto(code, now());
				if (r) this.#set(r.phase, "STOPPING");
				else
					this.#db.sql.exec(
						"INSERT INTO early_pilot VALUES(1,'STOPPING',?,'','','',X'','')",
						now(),
					);
				durable = true;
			} catch {
				/* Still revoke the transport, timer and instance on storage failure. */
			}
			const done = await Promise.allSettled([
				boundedRelease(10000, () => this.#stopJournal(r, code)),
				boundedRelease(10000, () => this.#box.destroy()),
				boundedRelease(4000, async () => {
					await this.#db.deleteAlarm();
					await this.#db.sync();
				}),
			]);
			const [veto] = this.#db.sql
				.exec("SELECT code FROM release_veto WHERE singleton=1")
				.toArray();
			const stopped =
				durable &&
				!!veto &&
				done.every((x) => x.status === "fulfilled") &&
				this.#box.stopped() &&
				(await this.#db.getAlarm()) === null;
			this.#set("STOPPING", stopped ? "STOPPED" : "FAILED");
			await this.#db.sync();
			return this.#terminal(this.#read());
		}
	};
}
