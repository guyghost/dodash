let fixtureClose: number | null = null;

interface MarketFixtureEnv {
	CANDLE_CLOSE?: string | number;
}

interface MarketFixtureBody {
	close?: number | null;
	sources?: unknown[];
	productId?: string;
	timeframe?: string;
	end?: number;
}

export default {
	async fetch(request: Request, env: MarketFixtureEnv) {
		const body = (await request.json()) as MarketFixtureBody;
		if (new URL(request.url).pathname === "/control") {
			fixtureClose = body.close ?? null;
			return Response.json({ ok: true });
		}
		const source =
			typeof body.sources?.[0] === "string"
				? body.sources[0].toLowerCase()
				: "hyperliquid";
		if (new URL(request.url).pathname.endsWith("/ticker"))
			return Response.json({
				productId: body.productId,
				price: 10,
				observedAt: Number(fixtureClose ?? env.CANDLE_CLOSE),
				source,
				cached: false,
			});
		const close = Number(
			fixtureClose ?? env.CANDLE_CLOSE ?? (body.end ?? 0) * 1_000 + 60_000,
		);
		return Response.json({
			productId: body.productId,
			timeframe: body.timeframe,
			candles: Array.from({ length: 100 }, (_, i) => ({
				start: close - (100 - i) * 60_000,
				open: 10,
				high: 11,
				low: 9,
				close: 10,
				volume: 10,
			})),
			source,
			cached: false,
		});
	},
};
