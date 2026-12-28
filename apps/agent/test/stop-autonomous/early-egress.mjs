// Sole public transport of the operational EARLY Worker. The shared transport
// already owns group preflight, durable debits, cancellation and response limits.
import { autonomousPolicy } from "@dodash/models";
import {
	autonomousMarketBody,
	autonomousMarketUrl,
} from "../../scripts/paper-stop-autonomous-market.mjs";
import { isEarlyBinding } from "./early-admission.mjs";
import { check } from "./wire.mjs";

export function earlyEgress({ binding, storage, now, projection, guard }) {
	check(
		isEarlyBinding(binding, storage) &&
			binding.event.type === "ARM" &&
			binding.event.authenticated === true &&
			[now, projection, guard].every((f) => typeof f === "function"),
		"INVALID_CONFIG",
	);
	const {
		plan,
		event: { manifest },
	} = binding;
	const sent = new Map();
	return (url, options) => {
		const { method, headers, credentials, redirect, signal, body } = options;
		check(
			url === autonomousMarketUrl &&
				method === "POST" &&
				credentials === "omit" &&
				redirect === "error" &&
				Reflect.ownKeys(options).length === 6 &&
				typeof body === "string" &&
				signal instanceof AbortSignal &&
				headers?.["content-type"] === "application/json" &&
				Reflect.ownKeys(headers).length === 1,
			"INVALID_SOURCE",
		);
		const allowed = guard();
		check(
			(allowed === true || allowed === undefined) && !signal.aborted,
			"STOP",
		);
		const { confirmed, head } = projection();
		const s = head.state;
		check(
			confirmed === true &&
				s.mode === "EARLY" &&
				s.simulated === false &&
				s.run === plan.run &&
				s.qualifiedAt === plan.qualifiedAt &&
				s.startAt === plan.startAt &&
				s.leaseUntil === plan.leaseUntil &&
				s.hash === manifest.hash &&
				s.owner &&
				s.owner === head.owner &&
				["collecting", "watching", "computing", "ready"].includes(s.status),
			"INVALID_JOURNAL",
		);
		// Reconstruct from the confirmed attempt rather than forwarding even an
		// internal caller's URL, init object, headers or arbitrary JSON payload.
		const attempt = s.inFlight.find(
			(a) => JSON.stringify(autonomousMarketBody(plan.startAt, a)) === body,
		);
		check(attempt, "INVALID_JOURNAL");
		const { slotAt, reservedAt, family, productId } = attempt;
		const at = now();
		check(
			Number.isSafeInteger(at) &&
				slotAt >= plan.firstDueAt &&
				slotAt <= plan.lastDueAt &&
				slotAt <= reservedAt &&
				reservedAt <= at &&
				at >= s.lastAt &&
				at <= slotAt + autonomousPolicy.sendMs &&
				at < s.watchUntil &&
				at < s.leaseUntil,
			"INVALID_TIME",
		);
		const key = `${family}:${productId}`;
		check(slotAt > (sent.get(key) ?? 0), "BUDGET");
		sent.set(key, slotAt);
		return globalThis.fetch(autonomousMarketUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			credentials: "omit",
			redirect: "error",
			signal,
			body,
		});
	};
}
