import { isDeepStrictEqual as same } from "node:util";
import {
	initialPaperStopCloud,
	nextPaperStopCloudSlot,
	paperStopPilotRequests,
	resolvePaperStopCloud,
	resolvePaperStopPilot,
} from "@dodash/models";
import {
	captureStopMarket,
	readStopSnapshot,
	replayStopMarket,
} from "../../scripts/paper-stop-market.mjs";
import { prepareStopShadow } from "../../scripts/paper-stop-shadow.mjs";

// Always use the actual UTC clock. A transport error must not mask clock regression.
function bounded(io) {
	let last = 0,
		fault = null,
		limited = false;
	const counts = { candleRequests: 0, l2Requests: 0 };
	function refuse(code) {
		fault = code;
		throw Error(code);
	}
	function now() {
		if (fault) throw Error(fault);
		const t = io.now();
		if (!Number.isSafeInteger(t) || t < last) refuse("CLOCK_REGRESSION");
		last = t;
		return t;
	}
	const start = now(),
		bodies = paperStopPilotRequests(start);
	if (!bodies) throw Error("OUTSIDE_WINDOW");
	const end = bodies[0].req.endTime + 300001;
	const request = async (url, options) => {
		const time = now();
		if (limited) refuse("RATE_LIMIT");
		if (time >= end) refuse("EXPIRED");
		const body = JSON.parse(options.body);
		if (
			url !== "https://api.hyperliquid.xyz/info" ||
			options.method !== "POST" ||
			options.redirect !== "error" ||
			options.credentials !== "omit"
		)
			refuse("INVALID_REQUEST");
		if (body.type === "candleSnapshot") {
			if (
				!same(body, bodies[counts.candleRequests]) ||
				!paperStopPilotRequests(time)
			)
				refuse("INVALID_REQUEST");
			counts.candleRequests++;
		} else {
			if (
				counts.candleRequests !== 4 ||
				counts.l2Requests >= 48 ||
				!bodies.some((b) => same(body, { type: "l2Book", coin: b.req.coin }))
			)
				refuse("INVALID_REQUEST");
			counts.l2Requests++;
		}
		const response = await io.request(url, options);
		if (response.status === 429) limited = true;
		return response;
	};
	return { now, request, sleep: io.sleep, counts, end, limited: () => limited };
}
function channel(transport, p) {
	const { productId, sessionId } = p;
	let seq = 0,
		state = initialPaperStopCloud(sessionId, productId);
	function verify(snapshot) {
		if (!same(snapshot, { seq, state })) throw Error("REMOTE_DIVERGENCE");
	}
	async function append(data) {
		const event = { productId, sessionId, ...data };
		state = resolvePaperStopCloud(state, event);
		if (state.status === "failed") throw Error("INVALID_OBSERVATION");
		verify(await transport.append(productId, ++seq, event));
	}
	return {
		productId,
		get state() {
			return state;
		},
		append,
		check: async () => verify(await transport.snapshot(productId)),
	};
}
async function watch(tracks, io, publishedAt) {
	const first = Math.ceil(publishedAt / 5000) * 5000;
	for (let i = 0; i < 12 && !io.limited(); i++) {
		const slotAt = first + i * 5000;
		if (slotAt >= io.end) break;
		const due = tracks.filter(
			(t) => nextPaperStopCloudSlot(t.state) === slotAt,
		);
		if (!due.length) continue;
		const delay = slotAt - io.now();
		if (delay > 0) await io.sleep(delay + 1);
		if (io.now() < slotAt) throw Error("CLOCK_REGRESSION");
		// Complete all durable reservations before starting the parallel L2 batch.
		const slot = { slotAt, revision: 12 };
		if (io.now() - slotAt > 500) {
			for (const t of due) await t.append({ ...slot, type: "MISS" });
			continue;
		}
		for (const t of due) await t.append({ ...slot, type: "RESERVE" });
		const frames = await Promise.all(
			due.map((t) => readStopSnapshot(t.productId.slice(0, -4), slotAt, io)),
		);
		io.now();
		for (const [index, t] of due.entries()) {
			const { raw, sentAt, receivedAt, code } = frames[index];
			if (code === "RATE_LIMIT")
				await t.append({ type: "RATE_LIMIT", now: io.now() });
			else if (raw)
				await t.append({ ...slot, type: "BOOK", raw, sentAt, receivedAt });
			else await t.append({ ...slot, type: "UNAVAILABLE" });
		}
	}
}
async function witness(io) {
	const capture = await captureStopMarket(io);
	io.now();
	const { valid, complete, assets } = replayStopMarket(capture);
	const summary = {};
	for (const [coin, a] of Object.entries(assets))
		summary[coin] = a.cadences.map(
			({
				cadenceMs,
				planned,
				valid,
				medianRttMs,
				medianAgeMs,
				medianSpreadBps,
			}) => ({
				cadenceMs,
				planned,
				valid,
				medianRttMs,
				medianAgeMs,
				medianSpreadBps,
			}),
		);
	return {
		scope: "LIQUIDITY_ONLY",
		start: capture.start,
		valid,
		complete,
		assets: summary,
	};
}
export async function runStopPilot(source, transport, step) {
	const io = bounded(source);
	let prepared;
	try {
		prepared = await prepareStopShadow(io.now, io.request, step);
	} catch (error) {
		if (io.limited()) throw Error("RATE_LIMIT");
		io.now();
		throw error;
	}
	const { now: requestedAt, receivedAt, publishedAt, sha256, steps } = prepared;
	const plan = resolvePaperStopPilot(prepared);
	if (typeof plan === "string") throw Error(plan);
	const tracks = plan.publications.map((p) => channel(transport, p));
	for (const t of tracks) await t.check();
	for (const [i, t] of tracks.entries()) await t.append(plan.publications[i]);
	const confirmedAt = io.now();
	if (confirmedAt > io.end - 75000) throw Error("EXPIRED");
	const active = tracks.filter((t) => t.state.status === "watching");
	if (active.length) await watch(active, io, publishedAt);
	for (const t of tracks) {
		if (t.state.status !== "halted")
			await t.append({ type: "STOP", now: io.now() });
		await t.check();
	}
	const liquidity = active.length ? null : await witness(io);
	prepared.verify();
	const endedAt = io.now();
	if (endedAt >= io.end) throw Error("EXPIRED");
	const observations = active.map(({ productId, state }) => {
		const { attempts, sharedAttempts, relay } = state;
		const summary = ({ samples, misses, contact }) => ({
			samples,
			misses,
			contact,
		});
		return {
			productId,
			attempts,
			sharedAttempts,
			fast: summary(relay.fast),
			slow: summary(relay.slow),
		};
	});
	return {
		scope: "PUBLIC_LOCAL_RELAY_ONLY",
		status: io.limited() ? "RATE_LIMIT" : active.length ? "CENSORED" : "FLAT",
		closeAt: plan.closeAt,
		requestedAt,
		receivedAt,
		publishedAt,
		confirmedAt,
		endedAt,
		steps,
		sha256,
		...io.counts,
		publications: tracks.length,
		observations,
		witness: liquidity,
	};
}
