import {
	ABC_CONTINUOUS,
	collectorDue,
	initialPaperStopCollector,
	resolvePaperStopCollector,
} from "@dodash/models";
import {
	createCollectorJournal,
	openCollectorJournal,
} from "./paper-stop-collector-storage.mjs";

const { products } = ABC_CONTINUOUS;
// Rebuild the per-cadence observations from accepted transitions, not HTTP receipts.
export function collectorReport(file) {
	const reader = openCollectorJournal(file, true);
	try {
		const { head, seq, events, state } = reader.snapshot();
		let prior = initialPaperStopCollector();
		const coverage = {
			FAST_5: { samples: 0, gaps: 0 },
			FAST_15: { samples: 0, gaps: 0 },
		};
		const pending = new Map();
		const publications = [],
			observations = [],
			candles = [],
			contacts = [];
		for (const event of events) {
			const next = resolvePaperStopCollector(prior, event);
			const { type, productId, revision, now, slotAt } = event;
			if (next.status === "failed") break;
			if (type === "PUBLISH")
				publications.push({
					revision,
					now,
					fingerprint: event.fingerprint,
					protectedProducts: products.filter((id) => event.positions[id]),
				});
			if (type === "RESULT_CANDLE" || type === "RESERVE_CANDLE")
				candles.push({ type, productId, revision, now });
			if (["MISS", "BOOK", "UNAVAILABLE", "RESERVE_L2"].includes(type)) {
				const accepted = next.totals.books > prior.totals.books;
				observations.push({ type, productId, revision, slotAt, now, accepted });
				const key = `${productId}:${slotAt}`;
				if (type === "RESERVE_L2" || type === "MISS") {
					const c = prior.contacts[productId];
					pending.set(key, [
						...(c.fast === null ? ["FAST_5"] : []),
						...(slotAt % 15000 === 0 && c.slow === null ? ["FAST_15"] : []),
					]);
				}
				if (type !== "RESERVE_L2") {
					for (const cadence of pending.get(key))
						coverage[cadence][accepted ? "samples" : "gaps"]++;
					pending.delete(key);
				}
				if (accepted)
					for (const cadence of ["fast", "slow"]) {
						const contact = next.contacts[productId][cadence];
						if (
							contact !== null &&
							contact !== prior.contacts[productId][cadence]
						)
							contacts.push({
								productId,
								revision,
								cadence,
								slotAt: contact,
								now,
							});
					}
			}
			prior = next;
		}
		return {
			version: "P2.1i",
			transport: events[0]?.public === true ? "PUBLIC_ONCE" : "INJECTED",
			head,
			seq,
			status: state.status,
			code: state.code,
			startedAt: state.startedAt,
			lastAt: state.lastAt,
			totals: state.totals,
			coverage,
			pending: state.inFlight.length,
			publications,
			candles,
			observations,
			contacts,
		};
	} finally {
		reader.close();
	}
}

// A single synchronous writer serializes publication, reservation and receipt.
// Market calls and the isolated C worker may remain pending across other slots.
export async function runStopCollector(
	file,
	{ market, engine, now = Date.now, signal, publicOnce = false },
) {
	const start = now();
	const first = {
		type: "START",
		now: start,
		...(publicOnce ? { public: true } : {}),
	};
	const initial = resolvePaperStopCollector(initialPaperStopCollector(), first);
	if (initial.status !== "running") throw Error("OUTSIDE_WINDOW");
	const T = initial.startAt;
	const journal = createCollectorJournal(file);
	const timers = new Set();
	let state,
		transport,
		worker,
		done = false,
		last = start;
	function clock() {
		const t = now();
		if (!Number.isSafeInteger(t) || t < last) throw Error("CLOCK_REGRESSION");
		last = t;
		return t;
	}
	function append(event) {
		if (done) throw Error("STOPPED");
		state = journal.append(event);
		if (state.status !== "running" && state.status !== "ended")
			throw Error("REFUSED");
	}
	function wait(until) {
		return new Promise((resolve, reject) => {
			function tick() {
				try {
					const delay = until - clock();
					if (delay <= 0) return resolve();
					const timer = setTimeout(() => {
						timers.delete(timer);
						tick();
					}, delay);
					timers.add(timer);
				} catch (error) {
					reject(error);
				}
			}
			tick();
		});
	}
	async function batch(revision) {
		const rows = await Promise.all(
			products.map(async (productId) => {
				const key = { productId, revision };
				append({ type: "RESERVE_CANDLE", ...key, now: clock() });
				if (clock() > T + (revision === 12 ? 120000 : 360500))
					throw Error("LATE_SEND");
				const row = await transport.candle(revision, productId);
				append({ type: "RESULT_CANDLE", ...key, now: clock() });
				return row;
			}),
		);
		const { positions, fingerprint } = await worker.compute(
			revision,
			start,
			rows,
		);
		append({ type: "PUBLISH", revision, positions, fingerprint, now: clock() });
	}
	async function observe(productId, slotAt) {
		if (!collectorDue(state, productId, slotAt)) return;
		const key = { productId, revision: state.revision, slotAt };
		const stamp = clock();
		if (stamp > slotAt + 500)
			return append({ type: "MISS", ...key, now: stamp });
		append({ type: "RESERVE_L2", ...key, now: stamp });
		const quote =
			clock() <= slotAt + 500 ? await transport.book(productId, slotAt) : null;
		append(
			quote
				? { type: "BOOK", ...key, ...quote, now: clock() }
				: { type: "UNAVAILABLE", ...key, now: clock() },
		);
	}
	async function collect() {
		await Promise.race([
			batch(12),
			wait(start + 45001).then(() => {
				throw Error("PREPARATION_TIMEOUT");
			}),
		]);
		const jobs = [];
		for (let slotAt = T + 350000; slotAt < T + 410000; slotAt += 5000) {
			await wait(slotAt);
			if (done) return;
			if (slotAt === T + 360000) jobs.push(batch(13).catch(fail));
			for (const id of products) jobs.push(observe(id, slotAt).catch(fail));
		}
		await wait(T + 410000);
		if (state.revision !== 13 || state.inFlight.length) throw Error("EXPIRED");
		await Promise.all(jobs);
		append({ type: "END", now: clock() });
	}
	const { promise: failure, reject: fail } = Promise.withResolvers();
	const abort = () => fail(Error("STOPPED"));
	try {
		append(first);
		if (signal?.aborted) throw Error("STOPPED");
		signal?.addEventListener("abort", abort, { once: true });
		transport = market(start);
		worker = engine();
		await Promise.race([collect(), failure]);
	} catch (error) {
		if (state?.status === "running") {
			const stoppedAt = now();
			journal.append({
				type: error.message === "RATE_LIMIT" ? "RATE_LIMIT" : "STOP",
				now: Number.isSafeInteger(stoppedAt) ? Math.max(last, stoppedAt) : last,
			});
		} else if (state?.status !== "failed" && state?.status !== "halted") {
			throw error;
		}
	} finally {
		done = true;
		signal?.removeEventListener("abort", abort);
		for (const timer of timers) clearTimeout(timer);
		journal.close();
		transport?.close();
		await worker?.close();
	}
	return collectorReport(file);
}
