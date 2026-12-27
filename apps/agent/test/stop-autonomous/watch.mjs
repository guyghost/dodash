import { inspectPaperStopAutonomous } from "@dodash/models";
import { boundedRelease } from "./control-limit.mjs";

const live = (status) => status === "WAITING" || status === "HEALTHY";
const time = Number.isSafeInteger;
// Projection reads must use the acknowledged head, not an optimistic state
// supplied by the calculation. Never send that state to the alert channel.
function sample(read, at) {
	try {
		const { head, confirmed } = read();
		if (
			confirmed === true &&
			time(head.seq) &&
			head.seq > 0 &&
			typeof head.root === "string" &&
			/^[a-f0-9]{64}$/.test(head.root) &&
			head.root !== "0".repeat(64)
		)
			return { status: inspectPaperStopAutonomous(head.state, at), head };
	} catch {}
	return { status: "UNAVAILABLE" };
}

async function notify(alert, status, at, now, ms) {
	const id = crypto.randomUUID();
	const ack = await boundedRelease(ms, (signal) =>
		alert(Object.freeze({ id, status, at }), signal),
	);
	const received = now();
	if (
		ack?.id !== id ||
		!time(ack.ackAt) ||
		ack.ackAt < at ||
		ack.ackAt > received ||
		!time(received) ||
		received >= at + ms
	)
		throw Error("WATCH_LOST");
	return received;
}

// Only the supervisor receives the renewal capability. Its alert port receives
// a one-use challenge and a model verdict, never the owner's projection.
export function createReleaseWatch({ read, alert, renew, stop, now }) {
	const inspect = () => sample(read, now()).status;
	let pending,
		revoked = false;
	async function lose() {
		revoked = true;
		await boundedRelease(11000, () => stop("WATCH_LOST"));
	}
	async function check() {
		const at = now();
		const { status, head } = sample(read, at);
		if (status === "COMPLETE") return status;
		if (!live(status)) {
			const alarm = notify(alert, status, at, now, 2000);
			const stopping =
				status === "STOPPED" || status === "FAILED" ? undefined : lose();
			const [receipt, veto] = await Promise.allSettled([alarm, stopping]);
			if (veto.status === "rejected") throw Error("UNCERTAIN");
			return receipt.status === "fulfilled" ? status : "UNAVAILABLE";
		}
		try {
			const { state } = head;
			const deadline = Math.min(state.watchUntil, state.leaseUntil);
			const received = await notify(
				alert,
				status,
				at,
				now,
				Math.min(2000, deadline - at),
			);
			const current = sample(read, received);
			if (
				!live(current.status) ||
				current.head.seq < head.seq ||
				current.head.state.run !== state.run ||
				current.head.state.owner !== state.owner ||
				current.head.state.hash !== state.hash ||
				(current.head.seq === head.seq && current.head.root !== head.root)
			)
				throw Error("WATCH_LOST");
			const until = Math.min(received + 300000, state.leaseUntil);
			if (until > current.head.state.watchUntil) {
				await boundedRelease(Math.min(2000, deadline - received), (signal) =>
					renew(current.head, until, signal),
				);
				const after = now();
				const next = sample(read, after);
				if (
					after < received ||
					after >= deadline ||
					!live(next.status) ||
					next.head.seq <= current.head.seq ||
					next.head.state.watchUntil !== until ||
					next.head.state.owner !== state.owner ||
					next.head.state.hash !== state.hash ||
					next.head.state.run !== state.run
				)
					throw Error("WATCH_LOST");
				return next.status;
			}
			return current.status;
		} catch {
			await lose();
			return "UNAVAILABLE";
		}
	}
	function pulse() {
		if (revoked) return Promise.resolve("UNAVAILABLE");
		pending ??= check().finally(() => {
			pending = null;
		});
		return pending;
	}
	return Object.freeze({ inspect, pulse });
}
