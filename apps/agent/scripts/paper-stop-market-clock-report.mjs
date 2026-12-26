import { T } from "./paper-stop-market-relay-fixture.mjs";

export function marketClockReport({
	mode,
	state,
	events,
	journalHash,
	traceHash,
}) {
	const select = (type) => events.filter((e) => e.event?.type === type);
	const books = select("BOOK"),
		requests = select("RESERVE"),
		pubs = select("PUBLISH");
	const timings = events.filter((e) => e.type === "DELIVER");
	const max = (values) => (values.length ? Math.max(...values) : null);
	const spans = books.map(({ event: b }, i) => [
		b.slotAt - T,
		requests[i].event.now - b.slotAt,
		requests[i].now - b.slotAt,
		b.sentAt - b.slotAt,
		b.receivedAt - b.slotAt,
		b.revision,
	]);
	return {
		protocol: "P2.1w",
		mode,
		node: process.versions.node,
		code: state.code,
		relay: state.relay.code,
		journalHash,
		traceHash,
		verified: select("VERIFIED")[0]?.event.hash ?? null,
		reservations: requests.length,
		observations: books.length,
		maxSendLagMs: max(spans.map((r) => r[3])),
		maxReceiveLagMs: max(spans.map((r) => r[4])),
		maxCivilDeltaMs: max(events.map((e) => Math.abs(e.civil - e.now))),
		sales: books
			.filter((e) => e.event.fill)
			.map(({ event: b, now }) => ({
				revision: b.revision,
				slotMs: b.slotAt - T,
				receivedMs: b.receivedAt - T,
				committedMs: now - T,
			})),
		closes: select("BEGIN").map((begin, i) => {
			const d = T + (i + 1) * 300000,
				p = pubs[i],
				t = timings[i];
			const during = (from, to) =>
				books.filter(({ event: e }) => e.sentAt >= from && e.receivedAt <= to)
					.length;
			return {
				revision: 13 + i,
				beginLagMs: begin.now - begin.event.now,
				launchedMs:
					events.filter((e) => e.type === "LAUNCH")[i]?.launchedAt - d || null,
				...(t
					? {
							workerMs: t.workerAt - d,
							startedMs: t.startedAt - d,
							finishedMs: t.finishedAt - d,
							deliveredMs: t.deliveredAt - d,
							observationsInFlight: during(t.launchedAt, t.deliveredAt),
							observationsDuringCompute: during(t.startedAt, t.finishedAt),
						}
					: {}),
				...(p
					? {
							publishedMs: p.event.now - d,
							confirmedMs: p.now - d,
							hash: p.event.hash,
							oldParentReads: books.filter(
								({ event: e }) => e.revision === 12 + i && e.slotAt >= d,
							).length,
						}
					: {}),
			};
		}),
		columns: [
			"slotMs",
			"reservationLagMs",
			"commitLagMs",
			"sendLagMs",
			"receiptLagMs",
			"revision",
		],
		slots: spans,
	};
}
