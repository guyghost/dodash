import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
	comparePaperExecution,
	projectPaperAuditExport,
	summarizePaperDeployments,
} from "@dodash/models";
import { z } from "zod";

const id = z.string().trim().min(1);
const ms = z
	.union([
		z.int().nonnegative(),
		z.iso.datetime().transform((s) => Date.parse(s)),
	])
	.pipe(z.int().nonnegative());
const positive = z.number().positive();
const intervalMs = z.int().positive();
const side = z.enum(["BUY", "SELL"]);
const scope = { agent: id, session: id, productId: id };
const identity = { ...scope, cycleId: id };
const proof = {
	clientOrderId: id,
	executedAt: ms,
	price: positive,
	fee: z.number().nonnegative(),
	quantity: positive,
};
const mark = z.object({ at: ms, equity: z.number(), unrealized: z.number() });
const candle = z.object({
	start: ms,
	open: positive,
	high: positive,
	low: positive,
	close: positive,
});
const priorStop = z
	.object({ side: z.enum(["LONG", "SHORT"]), stopLossPrice: positive })
	.nullable()
	.optional();
const makerFeeBps = z.number().nonnegative().lt(10000);
const observation = candle.extend({
	observationId: id,
	productId: id,
	intervalMs,
});

const cancelReason = z.enum([
	"PRIOR_STOP",
	"STOP_REQUESTED",
	"KILL_SWITCH_ENGAGED",
	"PERMISSION_REVOKED",
]);
const expireReason = z.literal("LIMIT_NOT_CROSSED");
const revision = z.int().nonnegative();
const execution = z.object({
	...identity,
	convention: id,
	asOf: ms,
	type: z.enum(["MARKET", "LIMIT"]).nullable().default(null),
	order: z
		.object({
			clientOrderId: id,
			productId: id,
			side,
			quantity: positive,
			limitPrice: positive,
			decisionClose: ms,
			intervalMs,
			priorStop,
		})
		.nullable()
		.default(null),
	makerFeeBps: makerFeeBps.nullable().default(null),
	candles: z.array(candle.extend({ productId: id, intervalMs })).default([]),
	observed: z
		.union([
			z
				.object(proof)
				.partial()
				.extend({ kind: z.literal("FILL") }),
			z.object({
				kind: z.literal("EXPIRE"),
				reason: expireReason.optional(),
				clientOrderId: id,
				executedAt: ms,
			}),
			z.object({
				kind: z.literal("CANCEL"),
				reason: cancelReason.optional(),
				clientOrderId: id,
				executedAt: ms,
			}),
		])
		.nullable()
		.default(null),
});
const audit = z.object({
	executions: z.array(execution),
	cycles: z.array(
		z.object({
			...identity,
			at: ms,
			configuration: id,
			convention: id,
			fill: z
				.object({
					...proof,
					side,
					fillId: id.optional(),
					revision: revision.optional(),
					positionAfter: z.number(),
					realizedPnl: z.number().nullable(),
				})
				.nullable(),
		}),
	),
	versions: z
		.array(
			z.object({ ...identity, worker: id, version: id, sha: id.optional() }),
		)
		.default([]),
	bounds: z
		.array(
			z.object({
				...scope,
				firstCycleId: id,
				opening: mark,
				closing: mark,
				external: z.number(),
				internal: z.number(),
				history: z.enum(["COMPLETE", "TRUNCATED", "GAP", "RESET"]),
			}),
		)
		.default([]),
});
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

const author = z.strictObject({
	version: z.guid().nullable(),
	sha: z
		.string()
		.regex(/^[a-f0-9]{7,64}$/i)
		.nullable(),
});
const evidence = z.strictObject({
	state: z.enum(["recording", "pending", "executed", "sealed", "conflict"]),
	origin: z.strictObject({
		...identity,
		at: ms,
		author,
		configuration: id.nullable(),
		convention: z.enum(["IMMEDIATE", "NEXT_PRIMARY_CLOSE"]),
		history: z.enum(["TRUNCATED", "RESET"]),
	}),
	decision: z
		.strictObject({
			author,
			positionBefore: z.number(),
			decisionClose: ms.nullable(),
			intervalMs,
			makerFeeBps,
			feeBps: z.number().nonnegative(),
			slippageBps: z.number().nonnegative(),
			priorStop,
			order: z
				.strictObject({
					clientOrderId: id,
					side,
					type: z.enum(["MARKET", "LIMIT"]),
					quantity: positive,
					limitPrice: positive.nullable(),
				})
				.nullable(),
		})
		.optional(),
	fill: z
		.strictObject({
			...proof,
			author,
			fillId: id,
			exchangeOrderId: id,
			positionAfter: z.number(),
			realizedPnl: z.number().nullable(),
		})
		.optional(),
	acceptance: z
		.strictObject({ author, acceptedAt: ms, decisionId: id, clientOrderId: id })
		.optional(),
	settlement: z
		.strictObject({
			author,
			reason: z.union([cancelReason, expireReason]).nullable(),
			candle: observation.nullable(),
			effectiveAt: ms,
			revision,
		})
		.optional(),
	completion: z
		.strictObject({ author, outcome: id, completedAt: ms })
		.optional(),
});
const sqliteRow = z.object({
	cycle_id: id,
	evidence_json: z.string().nullable(),
	pruned: z.literal([0, 1]),
});
function fromEvidence(file, candles, asOf) {
	// Index temporel uniquement : le modèle vérifie produit, intervalle et relivraisons.
	const byTime = Map.groupBy(
		candles === undefined ? [] : z.array(observation).parse(read(candles)),
		(c) => c.start,
	);
	const rows = z
		.array(sqliteRow)
		.parse(read(file))
		.map(({ cycle_id: cycleId, evidence_json, pruned }) => {
			const facts =
				evidence_json === null
					? null
					: evidence.parse(JSON.parse(evidence_json));
			return {
				cycleId,
				evidence: facts,
				pruned: pruned === 1,
				candles: byTime.get(facts?.decision?.decisionClose) ?? [],
			};
		});
	return projectPaperAuditExport(rows, asOf);
}

// Les identifiants locaux reproduisent verify.mjs, sans inventer de jointure avec les logs Cloudflare.
function archive(directory) {
	const account = z.object({
		productId: id,
		cash: z.number(),
		positionQuantity: z.literal(0),
	});
	const session = z
		.object({
			agent: id,
			fromInclusiveMs: ms,
			toExclusiveMs: ms,
			configuration: z.object({
				intervalSeconds: intervalMs,
				broker: z.object({ makerFeeBps: z.number() }),
			}),
			observability: z.object({
				sessionRowsByOutcome: z.array(
					z.object({ product_id: id, outcome: id, n: z.int().nonnegative() }),
				),
			}),
			openingBalances: z.array(account).min(1),
			endingBook: z.array(account),
		})
		.parse(read(join(directory, "session.json")));
	const fills = z
		.array(
			z.object({
				productId: id,
				executedAt: ms,
				side,
				type: z.enum(["MARKET", "LIMIT"]),
				quantity: positive,
				limitPrice: positive.nullable(),
				decision: candle,
				next: candle.optional(),
				expected: z.object({
					price: positive,
					fee: z.number(),
					positionQuantity: z.number(),
					realizedPnl: z.number().nullable(),
				}),
			}),
		)
		.parse(read(join(directory, "fills.json")));
	const {
		agent,
		fromInclusiveMs: from,
		toExclusiveMs: to,
		configuration,
	} = session;
	const duration = configuration.intervalSeconds * 1000;
	const common = { agent, session: `archive-${from}`, convention: "IMMEDIATE" };
	const cycles = [],
		executions = [],
		bounds = [];
	const positions = new Map(
		session.openingBalances.map((b) => [b.productId, 0]),
	);
	for (const [i, f] of fills.entries()) {
		const { productId, side, quantity, executedAt, expected } = f;
		if (
			!positions.has(productId) ||
			executedAt < from ||
			executedAt >= to ||
			executedAt < cycles.at(-1)?.at
		)
			throw Error("INVALID_EXPORT");
		const key = { ...common, productId, cycleId: `decision-${i}` };
		const clientOrderId = `observed-${i}`;
		const fill = {
			clientOrderId,
			side,
			quantity,
			executedAt,
			price: expected.price,
			fee: expected.fee,
			positionAfter: expected.positionQuantity,
			realizedPnl: expected.realizedPnl,
		};
		cycles.push({
			...key,
			at: executedAt,
			configuration: `archive-${from}`,
			fill,
		});
		const order =
			f.type === "LIMIT"
				? {
						clientOrderId,
						productId,
						side,
						quantity,
						limitPrice: f.limitPrice,
						decisionClose: f.decision.start + duration,
						intervalMs: duration,
						...(positions.get(productId) === 0 ? { priorStop: null } : {}),
					}
				: null;
		executions.push({
			...key,
			asOf: to - 1,
			type: f.type,
			order,
			makerFeeBps: configuration.broker.makerFeeBps,
			candles: f.next ? [{ ...f.next, productId, intervalMs: duration }] : [],
			observed: { kind: "FILL", ...fill },
		});
		positions.set(productId, expected.positionQuantity);
	}
	for (const b of session.openingBalances) {
		const end = session.endingBook.find((x) => x.productId === b.productId);
		const rows = cycles.filter((c) => c.productId === b.productId);
		const first = rows[0];
		const expectedCount = session.observability.sessionRowsByOutcome.find(
			(r) => r.product_id === b.productId && r.outcome === "ORDER_CONFIRMED",
		)?.n;
		if (expectedCount !== rows.length) throw Error("INVALID_EXPORT");
		if (!end || positions.get(b.productId) !== 0) throw Error("INVALID_EXPORT");
		if (first)
			bounds.push({
				...common,
				productId: b.productId,
				firstCycleId: first.cycleId,
				opening: { at: from, equity: b.cash, unrealized: 0 },
				closing: { at: to, equity: end.cash, unrealized: 0 },
				internal: 0,
				external: 0,
				history: "COMPLETE",
			});
	}
	return { executions, cycles, bounds };
}

function loadAudit() {
	const path = { type: "string" };
	const { values, positionals, tokens } = parseArgs({
		options: {
			archive: path,
			evidence: path,
			candles: path,
			"as-of": { type: "string" },
		},
		allowPositionals: true,
		tokens: true,
	});
	const keys = Object.keys(values);
	if (tokens.filter((t) => t.kind === "option").length !== keys.length)
		throw Error("INVALID_EXPORT");
	if (positionals.length === 1 && !keys.length)
		return audit.parse(read(positionals[0]));
	if (positionals.length) throw Error("INVALID_EXPORT");
	if (values.archive && keys.length === 1)
		return audit.parse(archive(values.archive));
	if (!values.evidence || values.archive !== undefined)
		throw Error("INVALID_EXPORT");
	const cutoff = values["as-of"] ?? Date.now();
	const asOf = ms.parse(/^\d+$/.test(cutoff) ? Number(cutoff) : cutoff);
	const projected = fromEvidence(values.evidence, values.candles, asOf);
	return { ...audit.parse(projected), diagnostics: projected.diagnostics };
}

try {
	const input = loadAudit();
	const first = new Set();
	const checks = input.executions
		.sort(
			(a, b) => (a.order?.decisionClose ?? 0) - (b.order?.decisionClose ?? 0),
		)
		.map((e) => {
			const { agent, session, productId, cycleId, convention } = e;
			const result = comparePaperExecution(e);
			const key = JSON.stringify([agent, session, productId]);
			const firstDivergence =
				!first.has(key) &&
				(result.status === "MISMATCH" || result.timing !== null);
			if (firstDivergence) first.add(key);
			return {
				agent,
				session,
				productId,
				cycleId,
				convention,
				clientOrderId: e.order?.clientOrderId ?? e.observed?.clientOrderId,
				decisionClose: e.order?.decisionClose,
				...result,
				...(convention === "NEXT_PRIMARY_CLOSE" && e.type === "LIMIT"
					? {
							observed: e.observed?.kind ?? null,
							observedReason: e.observed?.reason ?? null,
							effectiveAt: e.observed?.executedAt,
						}
					: {}),
				firstDivergence,
			};
		});
	console.log(
		JSON.stringify(
			{
				state: "done",
				scope: "OBSERVED_INTENTIONS_ONLY",
				...summarizePaperDeployments(input),
				checks,
				diagnostics: input.diagnostics,
			},
			null,
			2,
		),
	);
} catch {
	console.error(JSON.stringify({ state: "failed", reason: "INVALID_EXPORT" }));
	process.exitCode = 1;
}
