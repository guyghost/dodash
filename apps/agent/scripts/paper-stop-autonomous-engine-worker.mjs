import { registerHooks } from "node:module";
import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

// Keep exactly one economic prefix, constructed from zero. The parent cannot
// inject a book, an indicator, a previously computed candidate or a sale flag.
if (
	!process.connected ||
	!process.send ||
	typeof globalThis.fetch !== "undefined"
)
	throw Error("INVALID_CONFIG");
process.once("disconnect", () => process.exit(1));
// Scope the parallel transport to this one child and the native input module.
// All other consumers, including the ordinary replay guards, remain unchanged.
const source = new URL(
	"../../../packages/backtest/src/autonomous-replay.ts",
	import.meta.url,
).href;
const pool = new URL("./paper-stop-autonomous-engine-tau.mjs", import.meta.url)
	.href;
const hook = registerHooks({
	resolve(name, context, next) {
		if (context.parentURL === source && name === "@dodash/indicators-prolog")
			return next(pool, context);
		return next(name, context);
	},
});
try {
	await loadShadowEngine();
} finally {
	hook.deregister();
}
const { createAutonomousAbcSession } = await import(
	"../../../packages/backtest/scripts/abc-book.ts"
);
const session = createAutonomousAbcSession();
let step = null,
	busy = false;
process.on("message", async ({ id, kind, quotes, batch }) => {
	if (busy) process.exit(1);
	busy = true;
	try {
		if (!Array.isArray(quotes) || quotes.length > 4)
			throw Error("INVALID_JOURNAL");
		for (const quote of quotes) {
			if (!session.book(quote).fill) throw Error("INVALID_SETTLEMENT");
		}
		let result;
		if (kind === "CANDIDATE" && !step) {
			step = await session.candidate(batch);
			result = step;
		} else if (kind === "PUBLISH" && step) {
			result = session.publish(step);
			step = null;
		} else throw Error("INVALID_STEP");
		busy = false;
		process.send({ id, result }, (error) => {
			if (error) process.exit(1);
		});
	} catch (error) {
		process.send({ id, code: error?.message }, () => process.exit(1));
	}
});
