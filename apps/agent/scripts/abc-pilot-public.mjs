// Operator-only, single closed snapshot. No schedule, account, journal or ARM.
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { decodePublicPilot, publicPilotRequests } from "@dodash/models";

export async function readPublicPilot(now, request = fetch) {
	const bodies = publicPilotRequests(now);
	if (!bodies) throw Error("INVALID_GRID");
	const responses = [];
	const signal = AbortSignal.timeout(30000);
	try {
		for (const body of bodies) {
			const res = await request("https://api.hyperliquid.xyz/info", {
				method: "POST",
				headers: { "content-type": "application/json" },
				redirect: "error",
				credentials: "omit",
				signal,
				body: JSON.stringify(body),
			});
			if (!res.ok || !res.body) throw Error("SOURCE_UNAVAILABLE");
			const reader = res.body.getReader();
			const chunks = [];
			let size = 0;
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > 262144) {
					await reader.cancel();
					throw Error("SOURCE_UNAVAILABLE");
				}
				chunks.push(value);
			}
			responses.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
		}
	} catch {
		throw Error("SOURCE_UNAVAILABLE");
	}
	const batch = decodePublicPilot(now, responses);
	if (typeof batch === "string") throw Error(batch);
	return batch;
}

export async function observePublicPilot(now, request) {
	const batch = await readPublicPilot(now, request);
	// Same local TypeScript resolution as abc-demo-replay, scoped to the two source trees.
	const roots = ["../../../packages/backtest/", "../test/abc-endurance/"].map(
		(p) => new URL(p, import.meta.url).href,
	);
	const hook = registerHooks({
		resolve(specifier, context, next) {
			if (
				context.parentURL?.endsWith(".ts") &&
				roots.some((r) => context.parentURL.startsWith(r)) &&
				specifier.startsWith(".") &&
				specifier.endsWith(".js")
			)
				return next(`${specifier.slice(0, -3)}.ts`, context);
			return next(specifier, context);
		},
	});
	const [{ stepPaperAbcBook }, { enduranceIndicators }] = await Promise.all([
		import("../../../packages/backtest/scripts/abc-book.ts"),
		import("../test/abc-endurance/indicators.ts"),
	]).finally(() => hook.deregister());
	const inputs = await enduranceIndicators(batch, { control: { cursor: 0 } });
	const books = {};
	for (const arm of ["A", "B", "C"]) {
		const result = await stepPaperAbcBook({ arm, previous: null, ...inputs });
		if (
			result === "INVALID" ||
			result.decisions.length !== 4 ||
			result.decisions.some(
				(d, i) =>
					d.closeAt !== batch.close ||
					d.productId !== batch.series[i].productId,
			)
		)
			throw Error("INVALID_STEP");
		books[arm] = {
			decisions: result.decisions.map(
				({ productId, admission, order, signals, rejection }) => ({
					productId,
					admission,
					side: order?.side ?? null,
					signals,
					rejection,
				}),
			),
			simulatedOperations: result.operations.length,
		};
	}
	return {
		scope: "PUBLIC_SNAPSHOT_ONLY",
		requestedAt: new Date(now).toISOString(),
		closedAt: new Date(batch.close).toISOString(),
		sha256: createHash("sha256").update(batch.fingerprint).digest("hex"),
		market: batch.series.map(({ productId, candles }) => ({
			productId,
			count: candles.length,
			close: candles.at(-1).close,
		})),
		books,
	};
}
if (import.meta.main) {
	if (process.argv.length !== 2) throw Error("NO_ARGUMENTS_ALLOWED");
	console.log(JSON.stringify(await observePublicPilot(Date.now()), null, 2));
}
