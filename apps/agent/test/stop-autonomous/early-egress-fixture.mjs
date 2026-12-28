// Local Miniflare ports only. Not imported by either deployed Worker. The
// native engine runs one independent fetch-disabled IPC child per used lane.
import { STOP_DAY } from "@dodash/models";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import {
	autonomousMarketBody,
	autonomousMarketUrl,
} from "../../scripts/paper-stop-autonomous-market.mjs";
import { projectPositions } from "../../scripts/paper-stop-autonomous-proof.mjs";
import {
	earlyEndpoint,
	earlyHead,
	earlyIdentity,
} from "./early-engine-wire.mjs";
import { check, decode, limit, reply } from "./wire.mjs";

const empty = (status) => new Response(null, { status });
function instance() {
	let binding, positions, closeAt, closing;
	const lanes = new Map();
	function stop() {
		closing ??= Promise.all(
			[...lanes.values()].map((lane) => lane.engine.close()),
		);
		return closing;
	}
	async function compute(req) {
		check(
			req.headers.get("content-type") === "application/json" &&
				!req.headers.has("content-encoding"),
		);
		const input = decode(new Uint8Array(await req.arrayBuffer()));
		check(!closing);
		binding ??= earlyIdentity(input);
		const lane = lanes.get(input.lane) ?? {
			head: earlyHead(binding, input.lane),
		};
		const frame = lane.head.reserve(input.kind, input.data);
		check(JSON.stringify(frame) === JSON.stringify(input));
		lane.engine ??= createAutonomousEngine();
		lanes.set(input.lane, lane);
		let value;
		if (frame.kind === "CANDIDATE") {
			value = await lane.engine.candidate(frame.data);
			lane.step = value;
		} else if (frame.kind === "PUBLISH") {
			value = await lane.engine.publish(lane.step);
			lane.step = null;
		} else value = await lane.engine.book(frame.data);
		check(!closing);
		lane.head.accept(frame, value);
		if (frame.lane === "producer" && frame.kind !== "CANDIDATE") {
			const book = frame.kind === "PUBLISH" ? value : value.book;
			positions = projectPositions(book);
			closeAt = book.closeAt;
		}
		const unchanged = frame.kind === "BOOK" && value.fill === null;
		const text = JSON.stringify(
			reply(frame, unchanged ? { unchanged: frame.parentHash } : value),
		);
		check(Buffer.byteLength(text) <= limit);
		return new Response(text, {
			headers: { "content-type": "application/json" },
		});
	}
	// Fixed accelerated fixture: deterministic first-slot contact, even when
	// the host's clock still reads the alarm lead time during Worker waitUntil.
	function source(startAt) {
		check(
			!closing &&
				(!binding ||
					(binding.startAt === startAt && !binding.run.startsWith("SIM-"))),
		);
		return autonomousRequest(
			startAt,
			() => closeAt + STOP_DAY.wakeDelayMs + STOP_DAY.observers.FAST_5,
			(id) => {
				check(positions?.[id]);
				return positions[id];
			},
			() => true,
		);
	}
	return { compute, source, stop };
}

export function earlySyntheticServices({ startAt, rateLimit = false }) {
	let active,
		closing,
		closed = false,
		starts = 0,
		requests = 0,
		marketCalls = 0;
	async function stop() {
		if (closing) return closing;
		if (!active) return;
		const box = active;
		active = null;
		closing = box.stop();
		await closing;
		closing = null;
	}
	async function service(req) {
		if (closed) return empty(409);
		if (req.method === "POST" && req.url === "http://local/start") {
			if (active || closing) return empty(409);
			starts++;
			active = instance();
			return empty(204);
		}
		if (req.method === "POST" && req.url === "http://local/stop") {
			await stop();
			return empty(204);
		}
		if (req.url !== earlyEndpoint || req.method !== "POST") return empty(403);
		const box = active;
		if (!box) return empty(409);
		requests++;
		try {
			return await box.compute(req);
		} catch {
			if (active === box) await stop();
			return empty(400);
		}
	}
	async function market(req) {
		marketCalls++;
		const box = active;
		check(
			box &&
				!closed &&
				req.url === autonomousMarketUrl &&
				req.method === "POST" &&
				req.headers.get("content-type") === "application/json" &&
				!["cookie", "authorization", "proxy-authorization"].some((k) =>
					req.headers.has(k),
				),
			"INVALID_SOURCE",
		);
		const body = await req.text(),
			query = JSON.parse(body),
			candle = query.type === "candleSnapshot";
		const revision = candle
			? (query.req.endTime + 1 - startAt) / STOP_DAY.intervalMs
			: 0;
		const expected = autonomousMarketBody(startAt, {
			family: candle ? "CANDLE" : "L2",
			productId: `${candle ? query.req.coin : query.coin}-USD`,
			revision,
			slotAt: startAt + revision * STOP_DAY.intervalMs + STOP_DAY.wakeDelayMs,
		});
		check(
			active === box &&
				!closed &&
				revision <= STOP_DAY.count &&
				JSON.stringify(expected) === body,
			"INVALID_SOURCE",
		);
		if (rateLimit) return empty(429);
		const result = await box.source(startAt)(req.url, {
			body,
			method: "POST",
			credentials: "omit",
			redirect: "error",
		});
		return new Response(result.body, {
			headers: { "content-type": "application/json" },
		});
	}
	return Object.freeze({
		service,
		market,
		async close() {
			closed = true;
			await stop();
		},
		summary: () => ({
			starts,
			requests,
			stopped: !active && !closing,
			marketCalls,
		}),
	});
}
