import { hash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousEgressWeight,
	autonomousQualificationImage,
	createAutonomousSharedProbeActor,
	initialAutonomousSharedProbe,
	autonomousSharedProbeOwner as owner,
	resolveAutonomousSharedProbe,
	STOP_DAY,
	sharedProbeSchedule,
} from "@dodash/models";
import { createAutonomousMarket } from "../../scripts/paper-stop-autonomous-market.mjs";

const deny = () => new Response(null, { status: 403 });
const digest = (data) => hash("sha256", JSON.stringify(data), "hex");
const terminal = (s) => ["ended", "failed", "halted"].includes(s.phase);
function check(ok) {
	if (!ok) throw Error("INVALID_JOURNAL");
}
function tick(env, scheduledTime, at) {
	const event = {
		type: "TICK",
		probeAt: env.PROBE_AT,
		version: env.VERSION?.id,
		owner,
		scheduledTime,
		at,
	};
	if (env.IMAGE !== autonomousQualificationImage)
		return { reason: "INVALID_CONFIG" };
	const state = resolveAutonomousSharedProbe(
		initialAutonomousSharedProbe(),
		event,
	);
	return state.phase === "reserved" ? { event } : { reason: state.code };
}
function plan(event) {
	const { probeAt } = event,
		schedule = sharedProbeSchedule(probeAt);
	check(schedule);
	const startAt = probeAt - (probeAt % 86400000),
		{ slotAt } = schedule;
	const revision = (probeAt - startAt) / STOP_DAY.intervalMs,
		parentHash = digest(event);
	const group = ["L2", "CANDLE"].flatMap((family) =>
		STOP_DAY.products.map((productId) => ({
			family,
			productId,
			slotAt,
			revision,
			parentHash,
			generation: 1,
			reservedAt: slotAt,
		})),
	);
	const units = group.reduce((sum, a) => sum + autonomousEgressWeight(a), 0);
	check(units === 92 && group.length === 8);
	return { event, startAt, group, units };
}
// One permanent claim for this named object, even across versions and crashes.
function journal(storage) {
	const { sql } = storage;
	sql.exec(
		"CREATE TABLE IF NOT EXISTS shared_probe(id INTEGER PRIMARY KEY CHECK(id=1), claim TEXT NOT NULL, report TEXT) STRICT",
	);
	const read = () =>
		sql.exec("SELECT claim,report FROM shared_probe WHERE id=1").toArray()[0];
	function reserve(claim) {
		return storage.transactionSync(
			() =>
				sql.exec("INSERT OR IGNORE INTO shared_probe VALUES(1,?,NULL)", claim)
					.rowsWritten === 1,
		);
	}
	function pending(claim) {
		const row = read();
		return row?.claim === claim && row.report === null;
	}
	async function seal(claim, events) {
		const report = JSON.stringify(events);
		check(report.length <= 4096);
		check(
			storage.transactionSync(
				() =>
					sql.exec(
						"UPDATE shared_probe SET report=? WHERE id=1 AND claim=? AND report IS NULL",
						report,
						claim,
					).rowsWritten === 1,
			),
		);
		await storage.sync();
		check(same(read(), { claim, report }));
	}
	return { read, reserve, pending, seal };
}

// Rebuild the verdict from durable events, not from an RPC status or log line.
export function sharedProbeReport(row, expected) {
	check(row?.claim?.length <= 4096 && row.report?.length <= 4096);
	const { event } = JSON.parse(row.claim);
	check(
		event?.type === "TICK" &&
			event.probeAt === expected.probeAt &&
			event.version === expected.version &&
			event.scheduledTime === expected.scheduledTime &&
			row.claim === JSON.stringify(plan(event)),
	);
	let state = resolveAutonomousSharedProbe(
		initialAutonomousSharedProbe(),
		event,
	);
	const events = JSON.parse(row.report);
	check(
		state.phase === "reserved" &&
			Array.isArray(events) &&
			events.length <= 10 &&
			row.report === JSON.stringify(events),
	);
	for (const e of events) {
		check(!terminal(state));
		state = resolveAutonomousSharedProbe(state, e);
	}
	check(terminal(state));
	return state;
}
function failure(error) {
	const code = error?.message;
	if (["STOP", "RATE_LIMIT", "INCOMPLETE", "BUDGET"].includes(code))
		return { type: code };
	if (
		[
			"INVALID_JOURNAL",
			"INVALID_SOURCE",
			"EXPIRED",
			"INVALID_TIME",
			"INVALID_CONFIG",
		].includes(code)
	)
		return { type: "FAIL", code };
	return { type: "UNCERTAIN" };
}
async function collect(reservation, pending, { now, wait, request }) {
	const { event, startAt, group } = reservation;
	const actor = createAutonomousSharedProbeActor().start(),
		events = [];
	const state = () => actor.getSnapshot().context.control;
	const send = (input) => {
		if (terminal(state())) return;
		const e = { ...input, at: now() };
		actor.send(e);
		events.push(e);
	};
	let market;
	try {
		actor.send(event);
		const delay = group[0].slotAt - now();
		if (delay > 0) await wait(delay);
		check(pending());
		send({ type: "DISPATCH" });
		if (state().phase !== "reading") return events;
		market = createAutonomousMarket({
			startAt,
			now,
			request,
			prioritizeBooks: true,
			reserve: (entries) => {
				check(pending() && same(entries, group));
				return group;
			},
			check: () => pending() && state().phase === "reading",
		});
		const tasks = market.dispatch(group).map(async (reply, i) => {
			try {
				const { sentAt, receivedAt, raw } = await reply;
				const { family, productId } = group[i];
				send({
					type: "RESULT",
					family,
					productId,
					sentAt,
					receivedAt,
					bookAt: family === "L2" ? raw.time : null,
				});
				if (terminal(state())) market.close();
			} catch (error) {
				send(failure(error));
				market.close();
			}
		});
		await Promise.all(tasks);
		send({ type: "SEAL" });
	} catch (error) {
		send(failure(error));
	} finally {
		market?.close();
		actor.stop();
	}
	return events;
}
export function sharedProbeWorker(DurableObject, ports) {
	const { now } = ports;
	class AutonomousOwner extends DurableObject {
		fetch() {
			return deny();
		}
		#named() {
			return this.ctx.id.equals(this.env.OWNER.idFromName(owner));
		}
		projection() {
			check(this.#named());
			return journal(this.ctx.storage).read();
		}
		async probe(scheduledTime, version) {
			const { event } = tick(this.env, scheduledTime, now());
			if (
				!event ||
				event.version !== version ||
				!this.#named() ||
				this.ctx.container?.running
			)
				return "REFUSED";
			const { storage } = this.ctx,
				db = journal(storage),
				reservation = plan(event),
				claim = JSON.stringify(reservation);
			if (!db.reserve(claim)) return "DUPLICATE";
			await storage.sync();
			check(db.pending(claim));
			const events = await collect(reservation, () => db.pending(claim), ports);
			await db.seal(claim, events);
			return digest({ claim, report: JSON.stringify(events) });
		}
	}
	const worker = {
		fetch: deny,
		async scheduled(controller, env) {
			controller.noRetry();
			const { event, reason } = tick(env, controller.scheduledTime, now());
			if (
				!event ||
				controller.cron !== sharedProbeSchedule(event.probeAt).cron
			) {
				console.log(
					JSON.stringify({
						event: "P2.1z7b",
						stage: "ENTRY",
						code: "REFUSED",
						reason: reason ?? "INVALID_CRON",
						accepted: 0,
					}),
				);
				return "REFUSED";
			}
			let code = "UNCERTAIN",
				accepted = 0;
			try {
				const stub = env.OWNER.get(env.OWNER.idFromName(owner));
				const receipt = await stub.probe(event.scheduledTime, event.version);
				if (receipt === "DUPLICATE" || receipt === "REFUSED") code = receipt;
				else {
					const row = await stub.projection();
					check(receipt === digest(row));
					const state = sharedProbeReport(row, event);
					check(state.at <= now());
					code = state.code;
					accepted = state.results.length;
				}
			} catch {
				code = "UNCERTAIN";
			}
			console.log(
				JSON.stringify({ event: "P2.1z7b", stage: "OWNER", code, accepted }),
			);
			return code;
		},
	};
	return { AutonomousOwner, worker };
}
