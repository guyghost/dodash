import { expect, it } from "vitest";
import { runPaperStopShadow } from "./paper-stop-shadow.mjs";

const closeAt = Date.UTC(2026, 11, 22, 9, 40);
function fixture(count = 1) {
	let time = closeAt + 60001;
	const calls = [];
	const step = async (windows) =>
		windows
			.at(-1)
			.series.map(({ productId }, i) => ({
				productId,
				closeAt,
				positionQuantity: i < count ? 1 : 0,
				averagePrice: i < count ? 100 : 0,
				lastTradeAt: closeAt,
				protection:
					i < count
						? {
								enteredAt: closeAt,
								averagePrice: 100,
								side: "LONG",
								extremePrice: 101,
								stopLossPrice: 99,
								takeProfitPrice: 103,
							}
						: null,
			}));
	const io = {
		now: () => time,
		sleep: async (ms) => {
			time += ms;
		},
		quote: () => 101,
		request: async (url, opts) => {
			const body = JSON.parse(opts.body);
			calls.push({ url, opts, body });
			if (body.req) {
				const { startTime, coin } = body.req;
				return Response.json(
					Array.from({ length: 212 }, (_, i) => {
						const t = startTime + i * 300000;
						return {
							s: coin,
							i: "5m",
							t,
							T: t + 299999,
							o: "100",
							h: "101",
							l: "99",
							c: "100",
							v: "1",
							n: 1,
						};
					}),
				);
			}
			const bid = io.quote(time);
			if (!bid) return new Response("", { status: 429 });
			return Response.json({
				coin: body.coin,
				time,
				levels: [
					[{ px: String(bid), sz: "3", n: 1 }],
					[{ px: "102", sz: "3", n: 1 }],
				],
			});
		},
	};
	return { io, step, calls };
}
it("V2 flat: four fixed public calls, no L2 or economic report", async () => {
	const { io, step, calls } = fixture(0);
	const a = await runPaperStopShadow(io, step);
	expect(a).toMatchObject({
		status: "FLAT",
		steps: 12,
		l2Requests: 0,
		observations: [],
	});
	expect(calls).toHaveLength(4);
	expect(a).not.toHaveProperty("rows");
});
it("V2 shared depth: 48 L2 maximum, no retries or credentials", async () => {
	const { io, step, calls } = fixture(4);
	const r = await runPaperStopShadow(io, step);
	expect(r.l2Requests).toBe(48);
	expect(calls).toHaveLength(52);
	for (const c of calls) {
		expect(c.url).toBe("https://api.hyperliquid.xyz/info");
		expect(c.opts).toMatchObject({
			method: "POST",
			credentials: "omit",
			redirect: "error",
		});
	}
	for (const t of r.observations) {
		expect(t.fast.samples).toBe(12);
		expect(t.slow.samples).toBe(4);
	}
});
it("V2 stop after contacts and skip non-useful slots", async () => {
	const { io, step } = fixture();
	io.quote = () => 98;
	const r = await runPaperStopShadow(io, step);
	expect(r.l2Requests).toBe(2);
	expect(r.observations[0].fast.contact.requestAt).toBe(closeAt + 65000);
	expect(r.observations[0].slow.contact.requestAt).toBe(closeAt + 75000);
});
it("V2 holes and rate limit end the run without retry", async () => {
	const { io, step } = fixture();
	io.quote = (t) => (t === closeAt + 65000 ? 103 : null);
	const r = await runPaperStopShadow(io, step);
	expect(r.status).toBe("RATE_LIMIT");
	expect(r.l2Requests).toBe(2);
	expect(r.observations[0].fast.misses).toBe(2);
});
it("V2 outside window and clock regression fail closed", async () => {
	const { io, step, calls } = fixture();
	io.now = () => closeAt;
	await expect(runPaperStopShadow(io, step)).rejects.toThrow("OUTSIDE_WINDOW");
	expect(calls).toHaveLength(0);
	let time = closeAt + 67000;
	io.now = () => time--;
	await expect(runPaperStopShadow(io, step)).rejects.toThrow(
		"CLOCK_REGRESSION",
	);
});
