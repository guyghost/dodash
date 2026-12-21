import assert from "node:assert/strict";
import { ABC_EXPERIMENT, resolvePaperStopComparison } from "@dodash/models";
import {
	createPaperStopFeed,
	readStopPublications,
} from "./paper-stop-bridge.mjs";

const cases = [
	"SUSTAINED",
	"REBOUND",
	"CLEAR",
	"GAP",
	"THIN",
	"SHARED",
	"DELAYED",
];
// Only the current protection and elapsed time are available to the quote generator.
export function syntheticStopFrame({
	scenario,
	side,
	stop,
	quantity,
	productId,
	openedAt,
	slotAt,
}) {
	const elapsed = slotAt - openedAt;
	const first = elapsed === 65000;
	if (scenario === "GAP" && first) return null;
	let adverse;
	switch (scenario) {
		case "SUSTAINED":
			adverse = first ? 1 : 5;
			break;
		case "REBOUND":
			adverse = first ? 1 : -5;
			break;
		case "CLEAR":
			adverse = -5;
			break;
		case "SHARED":
			adverse = elapsed >= 75000 ? 2 : -5;
			break;
		case "DELAYED":
			adverse = elapsed >= 300000 ? 2 : -5;
			break;
		case "THIN":
		case "GAP":
			adverse = 2;
			break;
		default:
			throw Error("INVALID_SCENARIO");
	}
	const long = side === "LONG";
	const price = stop * (1 + ((long ? -1 : 1) * adverse) / 10000);
	const level = (px) => [
		{
			px: px.toFixed(10),
			sz: (quantity * (scenario === "THIN" ? 0.5 : 2)).toFixed(10),
			n: 1,
		},
	];
	return {
		sentAt: slotAt + 5,
		receivedAt: slotAt + 75,
		raw: {
			coin: productId.split("-")[0],
			time: slotAt + 10,
			levels: [
				level(long ? price : price - stop / 10000),
				level(long ? price + stop / 10000 : price),
			],
		},
	};
}
function aggregate(rows) {
	const result = resolvePaperStopComparison(rows);
	if (!result.ok) throw Error(result.code);
	return result;
}
function ledger({ fast, slow, missingPublication, ...trade }) {
	return trade;
}
export async function simulateStopComparison(file) {
	const source = readStopPublications(file);
	if (!source) throw Error("INVALID_HISTORY");
	const { control, publications } = source;
	const contexts = new Map(
		ABC_EXPERIMENT.products.map((id) => [
			id,
			{ feed: createPaperStopFeed(id), rank: 0, lastSlot: -1 },
		]),
	);
	const closed = [],
		scenarios = [];
	let reads = 0,
		missing = 0;
	try {
		for (const event of publications) {
			const { productId, closeAt } = event.row;
			const ctx = contexts.get(productId);
			const { feed } = ctx;
			const summary = feed.publish({ ...event, publishedAt: closeAt + 60001 });
			const state = feed.state();
			assert.equal(state.revision, event.revision);
			assert.notEqual(state.status, "failed");
			if (summary) {
				closed.push(summary);
				ctx.active = null;
			}
			const p = state.position;
			if (!p) continue;
			if (!ctx.active) {
				ctx.active = {
					productId,
					entryId: p.entryId,
					scenario: cases[ctx.rank++ % cases.length],
					openedAt: closeAt,
					reads: 0,
				};
				scenarios.push(ctx.active);
			}
			assert.equal(ctx.active.entryId, p.entryId);
			while (feed.next() !== null) {
				const slot = feed.next();
				assert.ok(
					slot > ctx.lastSlot &&
						slot >= closeAt + 65000 &&
						slot < closeAt + 300000,
				);
				ctx.lastSlot = slot;
				await feed.sample(slot, ({ slotAt }) => {
					reads++;
					ctx.active.reads++;
					const frame = syntheticStopFrame({
						...ctx.active,
						side: p.side,
						quantity: p.quantity,
						stop: p.stop,
						slotAt,
					});
					if (!frame) missing++;
					return frame;
				});
				assert.notEqual(feed.state().status, "failed");
			}
		}
		const open = [];
		for (const [productId, { feed }] of contexts) {
			const { revision, position } = feed.state();
			assert.equal(revision, control.cursor);
			if (position) {
				const { entryId, enteredAt, side, entryPrice, quantity, stop } =
					position;
				open.push({
					productId,
					entryId,
					enteredAt,
					side,
					entryPrice,
					quantity,
					stop,
				});
			}
		}
		assert.deepEqual(open, control.open);
		assert.deepEqual(closed.map(ledger), control.closed.map(ledger));
		return {
			scope: "SYNTHETIC_ONLY",
			runId: control.runId,
			cursor: control.cursor,
			reads,
			missing,
			control: aggregate(control.closed),
			injected: aggregate(closed),
			scenarios,
			closed,
			open,
		};
	} finally {
		for (const { feed } of contexts.values()) feed.stop();
	}
}
if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		if (args.length !== 2 || args[0] !== "simulate")
			throw Error("INVALID_COMMAND");
		console.log(JSON.stringify(await simulateStopComparison(args[1])));
	} catch {
		console.log(JSON.stringify({ status: "COMPARISON_REFUSED" }));
		process.exitCode = 1;
	}
}
