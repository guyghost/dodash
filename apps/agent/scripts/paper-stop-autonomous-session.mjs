import { isDeepStrictEqual as same } from "node:util";
import { createPaperStopAutonomousActor } from "@dodash/models";
import { readReplay, replayStep } from "./paper-stop-autonomous-audit.mjs";
import { createAutonomousEngine } from "./paper-stop-autonomous-engine.mjs";
import {
	createAccounts,
	dayMs,
	digest,
	requireProof,
	simulationPlan,
} from "./paper-stop-autonomous-proof.mjs";
import {
	openAutonomousStore,
	stopAutonomous,
} from "./paper-stop-autonomous-store.mjs";
import { terminal } from "./paper-stop-autonomous-store-proof.mjs";
import { startAutonomousWatch } from "./paper-stop-autonomous-watch.mjs";

// Closed fault vocabulary. Unknown exceptions, including SQL and IPC errors,
// never become success or a second dispatch.
const halted = [
	"BUDGET",
	"INCOMPLETE",
	"INSUFFICIENT_DEPTH",
	"UNSUPPORTED_BOOK",
	"CONFLICT",
	"WATCH_LOST",
	"UNCERTAIN",
];
const failed = [
	"INVALID_CONFIG",
	"INVALID_TIME",
	"INVALID_SOURCE",
	"INVALID_JOURNAL",
	"INVALID_STEP",
	"INVALID_SETTLEMENT",
	"EXPIRED",
	"MISMATCH",
];
export function fault(code) {
	if (code === "STOP" || code === "RATE_LIMIT") return { type: code };
	if (failed.includes(code)) return { type: "FAIL", code };
	return { type: "HALT", code: halted.includes(code) ? code : "UNCERTAIN" };
}

// An injected clock is intentionally separate from service activation. Advance
// it only to the next model obligation, not to the completion of a host Promise.
export async function openSimulation(file, mode, resume = false, signal) {
	const plan = simulationPlan(mode);
	const actor = createPaperStopAutonomousActor().start();
	const control = () => actor.getSnapshot().context.control;
	let now = plan.startAt - 1,
		owner = "sim-1",
		store,
		watch,
		ctx;
	function commit(input, payload = null) {
		const event = { ...input, now };
		const before = control();
		requireProof(!terminal(before), "UNCERTAIN");
		actor.send(event);
		const next = control();
		const head =
			event.type === "RECOVER"
				? store.recover(event, next, payload)
				: store.append(event, next, payload);
		requireProof(same(head.state, next), "INVALID_JOURNAL");
		if (!terminal(next)) store.ack(head.seq, now);
		if (next.status === "failed" || next.status === "halted")
			throw Error(next.code);
		return head;
	}
	function reserve(candles, slotAt) {
		const inputs = [];
		if (candles)
			inputs.push({ type: "RESERVE", revision: control().revision + 1 });
		if (control().nextAt === slotAt)
			inputs.push({ type: "RESERVE_L2", slotAt });
		if (inputs.length === 1) return commit({ ...inputs[0], owner });
		const group = inputs.map((input) => {
			const event = { ...input, owner, now };
			actor.send(event);
			return { event, state: control() };
		});
		return store.reserveGroup(group, now);
	}
	function stop(code) {
		if (!store || !control().simulated || terminal(control())) return;
		try {
			commit(fault(code));
		} catch (error) {
			const head = store.head();
			if (!terminal(head.state)) throw Error("UNCERTAIN", { cause: error });
		}
	}
	async function close() {
		try {
			await Promise.all([ctx?.engine.close(), watch?.stop()]);
		} finally {
			store?.close();
			actor.stop();
		}
	}
	try {
		if (resume) {
			const reader = openAutonomousStore(file, { readOnly: true });
			let saved;
			try {
				saved = reader.snapshot();
			} finally {
				reader.close();
			}
			const { head, rows, acks } = saved;
			requireProof(
				head.state.simulated &&
					!terminal(head.state) &&
					head.state.hash === digest(plan),
				"INVALID_JOURNAL",
			);
			for (const row of rows) actor.send(row.event);
			requireProof(same(control(), head.state), "INVALID_JOURNAL");
			now = head.state.lastAt + 1;
			owner = `sim-${head.seq + 1}`;
			store = openAutonomousStore(file, { owner });
			// The new writer has no authority until replay from genesis succeeds.
			// On loss of certainty only RECOVER(false) may revoke the old lease.
			requireProof(same(store.head(), head), "CONFLICT");
			let interrupted;
			function interrupt(code) {
				interrupted ??= code;
				void ctx?.engine.close();
			}
			const abort = () => interrupt("STOP");
			const monitor = setInterval(() => {
				try {
					const current = store.head();
					if (!same(current, head))
						interrupt(current.state.code === "STOP" ? "STOP" : "UNCERTAIN");
				} catch {
					interrupt("UNCERTAIN");
				}
			}, 500);
			signal?.addEventListener("abort", abort, { once: true });
			try {
				requireProof(!signal?.aborted, "STOP");
				requireProof(
					head.seq === acks.length &&
						["waiting", "watching"].includes(head.state.status) &&
						!head.state.inFlight.length &&
						now < head.state.dueAt,
					"UNCERTAIN",
				);
				for (const row of readReplay({ file }, head.seq)) {
					if (interrupted) throw Error(interrupted);
					ctx = (await replayStep(ctx, row)).state;
				}
				requireProof(
					!interrupted && ctx.head === head.root && same(store.head(), head),
					"UNCERTAIN",
				);
			} catch (error) {
				if (signal?.aborted || interrupted === "STOP") {
					stopAutonomous(file);
					throw Error("STOP", { cause: error });
				}
				if (same(store.head(), head))
					commit({ type: "RECOVER", owner, verified: false });
				throw Error("UNCERTAIN", { cause: error });
			} finally {
				clearInterval(monitor);
				signal?.removeEventListener("abort", abort);
			}
			commit({ type: "RECOVER", owner, verified: true });
		} else {
			requireProof(!signal?.aborted, "STOP");
			store = openAutonomousStore(file, { owner, create: true });
			commit(
				{
					type: "SIMULATE",
					mode,
					run: plan.run,
					owner,
					hash: digest(plan),
					startAt: plan.startAt,
					watchUntil: now + 300000,
					leaseUntil: plan.startAt + dayMs + 350000,
				},
				plan,
			);
			ctx = {
				engine: createAutonomousEngine(),
				accounts: createAccounts(),
				history: [],
				prior: null,
				book: null,
			};
		}
		const watchLoss = new AbortController();
		watch = startAutonomousWatch(file, {
			intervalMs: 0,
			onAlert(status) {
				watchLoss.abort(Error(status === "STOPPED" ? "STOP" : "WATCH_LOST"));
			},
		});
		async function pulse() {
			const status = await watch.pulse(now).catch(() => null);
			watchLoss.signal.throwIfAborted();
			requireProof(["HEALTHY", "WAITING"].includes(status), "WATCH_LOST");
		}
		await pulse();
		async function advance(target) {
			requireProof(
				Number.isSafeInteger(target) && target >= now,
				"INVALID_TIME",
			);
			while (control().watchUntil - 60000 <= target) {
				now = Math.max(now, control().watchUntil - 60000);
				await pulse();
				commit({ type: "WATCH", watchUntil: now + 300000 });
			}
			now = target;
		}
		return {
			watchLoss: watchLoss.signal,
			file,
			plan,
			store,
			ctx,
			control,
			owner,
			now: () => now,
			advance,
			close,
			pulse,
			reserve,
			stop,
			send: (event, payload) => commit({ ...event, owner }, payload),
		};
	} catch (error) {
		try {
			stop(error.message);
		} finally {
			await close();
		}
		throw error;
	}
}
