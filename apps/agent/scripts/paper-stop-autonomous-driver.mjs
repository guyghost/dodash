import { isDeepStrictEqual as same } from "node:util";
import { autonomousRequest } from "./paper-stop-autonomous-fixture.mjs";
import {
	autonomousBatch,
	createAutonomousMarket,
} from "./paper-stop-autonomous-market.mjs";
import {
	digest,
	emptyBook,
	products,
	projectPositions,
	requireProof,
} from "./paper-stop-autonomous-proof.mjs";
import { settleAutonomousQuote } from "./paper-stop-autonomous-quote.mjs";

// Move the synthetic bid through the *actual* published stop. No position,
// candidate, order or response is manufactured to force a particular trade.
function contact(position, slotAt) {
	const concurrent = ["ETH-USD", "XRP-USD"].includes(position.productId);
	return slotAt - position.enteredAt >= (concurrent ? 365000 : 120000);
}
export function simulationDriver(session) {
	const { ctx, control, store, now, plan, advance, send } = session;
	const { engine, accounts } = ctx;
	const { startAt } = plan;
	const transport = createAutonomousMarket({
		startAt,
		now,
		history: ctx.history,
		request: autonomousRequest(
			startAt,
			now,
			(id) => control().positions[id],
			contact,
		),
		reserve(entries) {
			const { state } = store.guard();
			requireProof(
				state.simulated &&
					state.hash === digest(plan) &&
					same(state.inFlight, entries),
				"INVALID_JOURNAL",
			);
			return state.inFlight;
		},
		check(entry) {
			return store.guard().state.inFlight.some((a) => same(a, entry));
		},
	});
	async function observe(slotAt, candles) {
		await advance(slotAt);
		const revision = control().revision + 1;
		session.reserve(candles, slotAt);
		const entries = control().inFlight;
		// Every member is committed, acknowledged and re-read before dispatch.
		// This is injected time, not measured network latency.
		await advance(slotAt + 20);
		const replies = await Promise.all(transport.dispatch(entries));
		const raw = {};
		let thin;
		for (const [i, attempt] of entries.entries()) {
			const quote = replies[i];
			requireProof(
				quote.productId === attempt.productId &&
					quote.slotAt === attempt.slotAt,
				"INVALID_SOURCE",
			);
			if (attempt.family === "CANDLE") {
				const { productId, sentAt, receivedAt } = quote;
				send(
					{ type: "RESULT", revision, productId, sentAt, receivedAt, ok: true },
					{ raw: quote.raw },
				);
				raw[productId] = quote.raw;
			} else {
				// Defer a shallow halt only until the other, already received, fills in
				// this same injected slot are durable. Never issue another observation.
				const missing = await settleAutonomousQuote(
					ctx,
					control,
					send,
					attempt,
					quote,
				);
				if (missing) thin ??= missing;
			}
		}
		if (thin) send(thin.event, thin.payload);
		return products.map((id) => raw[id]);
	}
	async function before(boundary) {
		while (control().nextAt !== null && control().nextAt < boundary)
			await observe(control().nextAt, false);
	}
	async function cycle() {
		const { closeAt, revision: prior } = control(),
			revision = prior + 1;
		const wake = closeAt + plan.delayMs;
		await before(wake);
		const raw = await observe(wake, true);
		const batch = autonomousBatch(startAt, revision, raw, ctx.prior);
		send({ type: "GRID_VERIFIED", revision, hash: digest(batch) });
		const { token } = control();
		const parent = engine.parent();
		requireProof(token.parentHash === (parent ? digest(parent) : emptyBook));
		store.guard();
		const job = engine.candidate(batch);
		// A failure while serving L2 must not leave a rejected native job unhandled.
		job.catch(() => {});
		const delivery = wake + plan.deliveryMs;
		await before(delivery);
		const step = await job;
		await advance(delivery);
		send(
			{ type: "CANDIDATE", token, hash: digest(step), deliveredAt: now() },
			{ step },
		);
		const book = await engine.publish(step);
		const merged = control().late !== null;
		accounts.publication(step, book, merged);
		const head = send(
			{
				type: "PUBLISH",
				token,
				hash: digest(book),
				positions: projectPositions(book),
				decidedAt: now(),
				merged,
			},
			{ book },
		);
		ctx.book = book;
		ctx.prior = raw;
		return head;
	}
	return { cycle, close: transport.close };
}
