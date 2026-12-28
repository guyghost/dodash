// The synthetic clock is not a market clock. Persist the simulated release
// alarm separately; the real owner keeps an absolute wall-clock watchdog.
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { earlySimulation } from "./early-journal.mjs";
import { createEarlySession } from "./early-session.mjs";
import { check } from "./wire.mjs";

function virtualStorage(storage) {
	const { sql } = storage;
	sql.exec(
		"CREATE TABLE IF NOT EXISTS early_wake (id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL) STRICT",
	);
	return {
		sql,
		transactionSync: (fn) => storage.transactionSync(fn),
		sync: () => storage.sync(),
		async setAlarm(at) {
			check(Number.isSafeInteger(at));
			sql.exec("INSERT OR REPLACE INTO early_wake VALUES(1,?)", at);
		},
		async deleteAlarm() {
			sql.exec("DELETE FROM early_wake WHERE id=1");
		},
		async getAlarm() {
			return (
				sql.exec("SELECT at FROM early_wake WHERE id=1").toArray()[0]?.at ??
				null
			);
		},
	};
}

// A fresh independent control pulse authorizes at most ONE synthetic candle.
// A fresh reattachment is exercised on a confirmed calm prefix. Every native
// lane must drain within the same invocation; no detached work across alarms.
export function earlyQualification({
	storage: owner,
	openEngines,
	stopped,
	guard,
}) {
	const binding = earlySimulation();
	const storage = virtualStorage(owner);
	let at = binding.event.now,
		started = false,
		renewals = 0,
		recovered = false;
	const now = () => at;
	const current = () => session.projection().head.state;
	const source = autonomousRequest(
		binding.plan.startAt,
		now,
		(id) => current().positions[id],
		() => true,
	);
	const session = createEarlySession({
		storage,
		binding,
		now,
		openEngines,
		stopped,
		async request(url, init) {
			guard();
			return source(url, init);
		},
		async waitUntil(target, signal) {
			guard();
			signal.throwIfAborted();
			check(target >= at);
			at = target;
		},
		async alert({ id }, signal) {
			guard();
			signal.throwIfAborted();
			check(++renewals <= 3, "WATCH_LOST");
			return { id, ackAt: at };
		},
	});
	async function step() {
		guard();
		renewals = 0;
		if (!started) {
			started = true;
			check((await session.start()) === "SCHEDULED", "UNCERTAIN");
		}
		const revision = current().revision;
		for (let n = 0; n < 12; n++) {
			guard();
			const target = await storage.getAlarm();
			check(target > at && target <= current().dueAt, "INVALID_TIME");
			if (current().watchUntil - target <= 120000) {
				at = Math.max(at, target - 3000);
				check(
					["HEALTHY", "WAITING"].includes(await session.pulse()),
					"WATCH_LOST",
				);
			}
			at = target;
			const result = await session.alarm();
			guard();
			if (result === "COMPLETE") {
				const { head, confirmed } = session.projection();
				const { publications, decisions, sales } = head.state.summary;
				check(
					recovered &&
						confirmed &&
						stopped() &&
						head.state.code === "COMPLETE" &&
						publications === 288 &&
						decisions === 1152 &&
						sales === 6 &&
						(await storage.getAlarm()) === null,
					"INCOMPLETE",
				);
				return "SEALED";
			}
			check(result === "SCHEDULED", "UNCERTAIN");
			if (current().revision === revision) continue;
			check(current().revision === revision + 1, "INVALID_JOURNAL");
			await session.flush();
			guard();
			if (!recovered && current().revision === 1) {
				check((await session.recover()) === "RECOVERED", "UNCERTAIN");
				recovered = true;
			}
			return "RUNNING";
		}
		throw Error("INCOMPLETE");
	}
	return Object.freeze({
		step,
		stop: () => session.stop(),
		projection: session.projection,
	});
}
