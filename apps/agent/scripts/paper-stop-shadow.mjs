import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
	createPaperStopObserver,
	decodePaperStopShadow,
	paperStopShadowRequests,
	resolvePaperStopMarket,
	resolvePaperStopShadow,
} from "@dodash/models";
import { readCandleResponses } from "./abc-candles.mjs";
import { readStopSnapshot } from "./paper-stop-market.mjs";
import { runShadowBook } from "./paper-stop-shadow-book.mjs";

const state = (actor) => actor.getSnapshot().context.observation;
function send(actor, event) {
	actor.send(event);
	if (state(actor).status === "failed") throw Error("INVALID_OBSERVATION");
}
function summary(actor) {
	const { cadenceMs, samples, misses, contact } = state(actor);
	return { cadenceMs, samples, misses, contact };
}
async function watch(plan, publishedAt, io) {
	const tracks = plan.positions.map((position) => ({
		position,
		actors: [
			createPaperStopObserver().start(),
			createPaperStopObserver().start(),
		],
		previousBookAt: null,
	}));
	let rateLimited = false;
	const first = Math.ceil(publishedAt / 5000) * 5000;
	try {
		for (const { position, actors } of tracks)
			for (const [i, actor] of actors.entries())
				send(actor, {
					type: "START",
					start: plan.closeAt,
					cadenceMs: i ? 15000 : 5000,
					position: { ...position, publishedAt },
				});
		for (let i = 0; i < 12 && !rateLimited; i++) {
			const slotAt = first + i * 5000;
			if (slotAt >= plan.closeAt + 300000) break;
			const due = tracks.filter((t) =>
				t.actors.some((a) => state(a).nextAt === slotAt),
			);
			if (!due.length) {
				if (
					tracks.every((t) =>
						t.actors.every((a) => state(a).status === "contact"),
					)
				)
					break;
				continue;
			}
			const delay = slotAt - io.now();
			if (delay > 0) await io.sleep(delay);
			const frames = await Promise.all(
				due.map((t) =>
					readStopSnapshot(t.position.productId.split("-")[0], slotAt, io),
				),
			);
			if (io.regressed()) throw Error("CLOCK_REGRESSION");
			for (const [index, frame] of frames.entries()) {
				const track = due[index];
				const { productId, quantity } = track.position;
				if (frame.code === "RATE_LIMIT") rateLimited = true;
				const quote =
					frame.raw &&
					resolvePaperStopMarket({
						...frame,
						quantity,
						previousBookAt: track.previousBookAt,
					});
				let event = { type: "MISS", productId, requestAt: slotAt };
				if (quote?.ok && quote.bookAt >= publishedAt) {
					track.previousBookAt = quote.bookAt;
					event = {
						...event,
						type: "SAMPLE",
						book: quote.book,
						bookAt: quote.bookAt,
						receivedAt: frame.receivedAt,
					};
				}
				for (const actor of track.actors)
					if (state(actor).nextAt === slotAt) send(actor, event);
			}
		}
		return {
			status: rateLimited ? "RATE_LIMIT" : tracks.length ? "CENSORED" : "FLAT",
			observations: tracks.map(({ position, actors }) => ({
				position,
				fast: summary(actors[0]),
				slow: summary(actors[1]),
			})),
		};
	} finally {
		for (const { actors } of tracks)
			for (const actor of actors) {
				actor.send({ type: "HALT" });
				actor.stop();
			}
	}
}
// Independent check from the original wire columns, after observation, without a second fetch.
function checkDigest(raw, expected) {
	const keys = Array.from({ length: 12 }, (_, i) =>
		JSON.stringify(
			raw.map((series) => [
				`${series[0].s}-USD`,
				series
					.slice(i, i + 201)
					.map((c) => [
						c.t,
						Number(c.o),
						Number(c.h),
						Number(c.l),
						Number(c.c),
						Number(c.v),
					]),
			]),
		),
	);
	if (
		createHash("sha256").update(JSON.stringify(keys)).digest("hex") !== expected
	)
		throw Error("INVALID_GRID");
}
export async function prepareStopShadow(clock, request, step = runShadowBook) {
	const now = clock();
	const bodies = paperStopShadowRequests(now);
	if (!bodies) throw Error("OUTSIDE_WINDOW");
	const raw = await readCandleResponses(bodies, request);
	const receivedAt = clock();
	const windows = decodePaperStopShadow(now, raw);
	if (typeof windows === "string") throw Error(windows);
	const sha256 = createHash("sha256")
		.update(JSON.stringify(windows.map((x) => x.fingerprint)))
		.digest("hex");
	const rows = await step(windows);
	const publishedAt = clock();
	return {
		now,
		receivedAt,
		sha256,
		rows,
		publishedAt,
		candleRequests: bodies.length,
		steps: windows.length,
		verify: () => checkDigest(raw, sha256),
	};
}
// Clock and transport are supplied by the caller. Never persist the book.
export async function runPaperStopShadow(io, step = runShadowBook) {
	let last = 0,
		invalid = false,
		l2Requests = 0;
	const clock = () => {
		const value = io.now();
		if (!Number.isSafeInteger(value) || value < last) {
			invalid = true;
			throw Error("CLOCK_REGRESSION");
		}
		last = value;
		return value;
	};
	const {
		now,
		receivedAt,
		sha256,
		rows,
		publishedAt,
		verify,
		candleRequests,
		steps,
	} = await prepareStopShadow(clock, io.request, step);
	const plan = resolvePaperStopShadow({ now, publishedAt, rows });
	if (typeof plan === "string") throw Error(plan);
	const result = await watch(plan, publishedAt, {
		now: clock,
		sleep: io.sleep,
		regressed: () => invalid,
		request: (...args) => {
			l2Requests++;
			return io.request(...args);
		},
	});
	verify();
	return {
		scope: "PUBLIC_C_TECHNICAL_ONLY",
		requestedAt: now,
		receivedAt,
		publishedAt,
		endedAt: clock(),
		closeAt: plan.closeAt,
		publicationDelayMs: publishedAt - plan.closeAt,
		sha256,
		candleRequests,
		candlesPerProduct: 212,
		steps,
		l2Requests,
		...result,
	};
}
if (import.meta.main) {
	try {
		if (process.argv.length !== 3 || process.argv[2] !== "--public-once")
			throw Error("INVALID_COMMAND");
		console.log(
			JSON.stringify(
				await runPaperStopShadow({ now: Date.now, sleep, request: fetch }),
			),
		);
	} catch (error) {
		const code = [
			"INVALID_COMMAND",
			"OUTSIDE_WINDOW",
			"INVALID_GRID",
			"SOURCE_UNAVAILABLE",
			"INVALID_STEP",
			"EXPIRED",
			"INVALID_POSITION",
			"CLOCK_REGRESSION",
			"INVALID_OBSERVATION",
		].includes(error.message)
			? error.message
			: "REFUSED";
		console.log(JSON.stringify({ status: "FAILED", code }));
		process.exitCode = 1;
	}
}
