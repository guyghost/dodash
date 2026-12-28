// Executed in a fresh, read-only verifier, and on recovery before reclaiming
// ownership. The original process, its Tau caches and its book are not inputs.
import { lstatSync, readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";
import { resolvePaperStopMarket } from "@dodash/models";
import { createAutonomousEngine } from "./paper-stop-autonomous-engine.mjs";
import { autonomousBatch } from "./paper-stop-autonomous-market.mjs";
import {
	createAccounts,
	digest,
	emptyBook,
	products,
	projectPositions,
	requireProof,
	simulationPlan,
} from "./paper-stop-autonomous-proof.mjs";
import {
	openAutonomousStore,
	validateAutonomousSnapshot,
} from "./paper-stop-autonomous-store.mjs";
import { genesis } from "./paper-stop-autonomous-store-proof.mjs";

export function verifyAutonomousArchive(file, row, segment) {
	const name = `${file}.segment-${segment}.json`,
		info = lstatSync(name);
	requireProof(
		info.isFile() &&
			info.nlink === 1 &&
			(info.mode & 0o777) === 0o600 &&
			info.size <= 256 * 1024 * 1024,
		"INVALID_JOURNAL",
	);
	const copy = JSON.parse(readFileSync(name, "utf8"));
	requireProof(
		digest(copy) === row.payload.archiveHash &&
			copy.head.root === row.payload.root &&
			copy.head.seq === row.seq - 1 &&
			validateAutonomousSnapshot(copy),
	);
}
export function readReplay({ file }, seq) {
	const reader = openAutonomousStore(file, { readOnly: true });
	try {
		const { rows, acks, head } = reader.snapshot();
		requireProof(
			Number.isSafeInteger(seq) &&
				seq > 0 &&
				seq <= rows.length &&
				seq <= acks.length,
			"INCOMPLETE",
		);
		requireProof(
			!["failed", "halted", "ended"].includes(head.state.status),
			"UNCERTAIN",
		);
		let segment = 0;
		for (const row of rows.slice(0, seq))
			if (row.event.type === "RENEW")
				verifyAutonomousArchive(file, row, ++segment);
		const last = rows[seq - 1];
		if (last.event.type === "FINISH")
			requireProof(
				seq === head.seq &&
					last.root === head.root &&
					last.state.status === "verifying",
			);
		return rows
			.slice(0, seq)
			.map(({ seq, root: head, event, state, payload }, i) => {
				const ack = acks[i];
				// In this injected clock the commit and its actual reread have the same
				// logical time. Do not recover that timestamp from the row if it is lost.
				requireProof(
					ack?.seq === seq && ack.root === head && ack.time === event.now,
					"UNCERTAIN",
				);
				return {
					seq,
					head,
					event,
					state,
					payload,
					manifest: state.hash,
					generation: 1,
					ackAt: ack.time,
				};
			});
	} finally {
		reader.close();
	}
}

function init(row) {
	const plan = simulationPlan(row.event.mode);
	requireProof(
		row.event.type === "SIMULATE" &&
			row.event.run === plan.run &&
			same(row.payload, plan) &&
			row.manifest === digest(plan),
		"INVALID_JOURNAL",
	);
	return economy();
}
function economy() {
	return {
		engine: createAutonomousEngine(),
		head: genesis().root,
		seq: 0,
		book: null,
		accounts: createAccounts(),
		prior: null,
		raw: {},
		step: null,
		control: null,
		history: [],
	};
}
function verifySale(ctx, e, payload, result) {
	const pos = ctx.control.positions[e.productId];
	const market = resolvePaperStopMarket({
		coin: e.productId.split("-")[0],
		slotAt: e.slotAt,
		sentAt: e.sentAt,
		receivedAt: e.receivedAt,
		previousBookAt: pos.lastBookAt,
		raw: payload.raw,
		quantity: pos.quantity,
	});
	requireProof(
		market.ok &&
			market.bookAt === e.bookAt &&
			market.book.bids[0].price === e.bid,
	);
	requireProof(same(result.fill, payload.fill));
	if (result.fill) {
		requireProof(
			e.bid <= pos.stop &&
				digest(result.fill) === e.fillHash &&
				same(result.book, payload.book) &&
				digest(result.book) === e.bookHash,
		);
		ctx.accounts.sale(payload, e);
		ctx.book = result.book;
	} else
		requireProof(
			e.bid > pos.stop && e.fillHash === null && same(ctx.book, result.book),
		);
}
async function advance(ctx, { seq, head, event: e, state: s, payload: p }) {
	requireProof(
		seq === ctx.seq + 1 && digest([ctx.head, seq, e, s, p]) === head,
		"INVALID_JOURNAL",
	);
	if (e.type === "RESULT" || e.type === "BOOK") {
		const family = e.type === "RESULT" ? "CANDLE" : "L2";
		const attempt = ctx.control.inFlight.find(
			(a) => a.productId === e.productId && a.family === family,
		);
		requireProof(attempt, "INVALID_JOURNAL");
		ctx.history.push({ ...attempt, sentAt: e.sentAt });
	}
	switch (e.type) {
		case "SIMULATE":
			requireProof(seq === 1 && s.simulated);
			break;
		case "RESERVE":
		case "RESERVE_L2":
			// Only confirmed attempts can be recovered. Rebuild rolling limits
			// from actual sends below, never from earlier reservation times.
			break;
		case "RESULT":
			ctx.raw[e.productId] = p.raw;
			break;
		case "GRID_VERIFIED": {
			const raw = products.map((id) => ctx.raw[id]);
			const batch = autonomousBatch(s.startAt, e.revision, raw, ctx.prior);
			requireProof(
				digest(batch) === e.hash &&
					s.token.parentHash ===
						(ctx.engine.parent() ? digest(ctx.engine.parent()) : emptyBook),
			);
			// Recompute from the reservation parent. Never feed an asserted CANDIDATE
			// back to the engine, even when its financial effects were rejected.
			ctx.step = await ctx.engine.candidate(batch);
			ctx.prior = raw;
			ctx.raw = {};
			break;
		}
		case "BOOK": {
			const { productId, receivedAt, sentAt, slotAt } = e;
			verifySale(
				ctx,
				e,
				p,
				await ctx.engine.book({
					productId,
					receivedAt,
					sentAt,
					slotAt,
					raw: p.raw,
				}),
			);
			break;
		}
		case "CANDIDATE":
			requireProof(same(ctx.step, p.step) && digest(ctx.step) === e.hash);
			break;
		case "PUBLISH": {
			const book = await ctx.engine.publish(ctx.step);
			requireProof(
				same(projectPositions(book), e.positions) &&
					digest(book) === e.hash &&
					same(book, p.book),
			);
			ctx.accounts.publication(ctx.step, book, e.merged);
			ctx.book = book;
			ctx.step = null;
			break;
		}
		case "FINISH":
			requireProof(
				!ctx.step &&
					!s.inFlight.length &&
					s.status === "verifying" &&
					same(ctx.accounts.summary(ctx.book), p.accounts),
			);
			break;
		case "RENEW":
			requireProof(
				p.root === ctx.head && p.bookHash === s.bookHash && p.seq === seq - 1,
			);
			break;
		case "RECOVER":
		case "WATCH":
			break;
		default:
			throw Error("INVALID_JOURNAL");
	}
	ctx.seq = seq;
	ctx.head = head;
	ctx.control = s;
	const bookHash = ctx.book ? digest(ctx.book) : emptyBook;
	requireProof(bookHash === s.bookHash);
	return {
		state: ctx,
		head,
		bookHash,
		published: e.type === "PUBLISH",
		complete: e.type === "FINISH",
	};
}
// Keep the injected verifier's entry point simulation-only. A signed follower
// binds the first row to its private reference before starting a fresh engine;
// all subsequent native calculations use the same implementation.
export async function replayStep(previous, row) {
	requireProof(!previous || previous.control.simulated, "INVALID_JOURNAL");
	return replay(previous ?? init(row), row);
}
export function replaySignedStep(previous, row, binding) {
	const { event, payload, seq, head, state } = row;
	requireProof(
		state.simulated === false &&
			state.mode === "DAY" &&
			state.hash === binding.event.manifest.hash &&
			state.run === binding.event.manifest.run,
		"INVALID_JOURNAL",
	);
	if (previous) {
		requireProof(
			previous.control.simulated === false && event.type !== "ARM",
			"INVALID_JOURNAL",
		);
		return replay(previous, row);
	}
	requireProof(
		seq === 1 &&
			event.type === "ARM" &&
			event.authenticated === true &&
			state.code === "ARMED" &&
			state.bookHash === emptyBook &&
			same(event, binding.event) &&
			same(payload, binding.payload) &&
			digest([genesis().root, seq, binding.event, state, binding.payload]) ===
				head,
		"INVALID_JOURNAL",
	);
	return {
		state: { ...economy(), seq, head, control: state },
		head,
		bookHash: emptyBook,
		published: false,
		complete: false,
	};
}
async function replay(ctx, row) {
	try {
		return await advance(ctx, row);
	} catch (error) {
		await ctx.engine.close();
		throw error;
	}
}
