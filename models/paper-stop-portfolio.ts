import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import { resolvePaperStopContinuity } from "./paper-stop-continuity.js";
import {
	initialStopInterlock,
	resolveStopInterlock,
} from "./paper-stop-interlock.js";
import type { StopInterlockState as Local } from "./paper-stop-interlock.types.js";
import type {
	StopPortfolioBook as Book,
	StopPortfolioEvent as Event,
	StopPortfolioPocket as Pocket,
	StopPortfolioState as State,
} from "./paper-stop-portfolio.types.js";

const { products, intervalMs } = ABC_CONTINUOUS;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function initialStopPortfolio(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		trialId: null,
		generation: 0,
		token: null,
		book: null,
		publishedAt: null,
		beganAt: null,
		locals: Object.freeze({}),
		exits: Object.freeze([]),
		receipts: Object.freeze({}),
	});
}
function fail(s: State, code: State["code"]): State {
	return Object.freeze({ ...s, status: "failed", code, token: null });
}
// La coquille authentifie les octets. Ne conserver ici que les champs du contrat compact.
function snapshot(
	input: Book,
	publishedAt: number,
	initial: boolean,
): Book | null {
	if (
		!input ||
		!Array.isArray(input.pockets) ||
		input.pockets.length !== products.length
	)
		return null;
	const { hash, revision, closeAt } = input;
	if (
		typeof hash !== "string" ||
		!/^[a-f0-9]{64}$/.test(hash) ||
		!time(revision) ||
		revision === 0 ||
		!time(closeAt) ||
		closeAt % intervalMs !== 0 ||
		!time(publishedAt) ||
		publishedAt < closeAt ||
		publishedAt >= closeAt + intervalMs ||
		!time(closeAt + 2 * intervalMs)
	)
		return null;
	const pockets: Pocket[] = [];
	let active = 0;
	for (const p of input.pockets) {
		if (
			!p ||
			!products.some((id) => id === p.productId) ||
			pockets.some((q) => q.productId === p.productId) ||
			p.revision !== revision ||
			p.closeAt !== closeAt ||
			typeof p.pending !== "boolean" ||
			(initial && p.pending) ||
			!Number.isFinite(p.positionQuantity)
		)
			return null;
		const {
			productId,
			positionQuantity,
			enteredAt,
			pending,
			protection: q,
		} = p;
		if (positionQuantity === 0) {
			if (q !== null || enteredAt !== null) return null;
		} else {
			if (
				!q ||
				q.productId !== productId ||
				q.side !== (positionQuantity > 0 ? "LONG" : "SHORT") ||
				q.quantity !== Math.abs(positionQuantity) ||
				enteredAt === null ||
				!time(enteredAt) ||
				enteredAt > closeAt + 1 ||
				enteredAt > publishedAt ||
				q.enteredAt !== enteredAt ||
				!Number.isFinite(q.stop) ||
				q.stop <= 0
			)
				return null;
			active++;
		}
		const protection =
			q &&
			Object.freeze({
				productId,
				side: q.side,
				quantity: q.quantity,
				enteredAt: q.enteredAt,
				stop: q.stop,
			});
		pockets.push(
			Object.freeze({
				productId,
				revision,
				closeAt,
				positionQuantity,
				enteredAt,
				pending,
				protection,
			}),
		);
	}
	return initial && active < 2
		? null
		: Object.freeze({
				hash,
				revision,
				closeAt,
				pockets: Object.freeze(pockets),
			});
}
function publish(s: State, e: Extract<Event, { type: "PUBLISH" }>): State {
	const { trialId, publishedAt } = e;
	const book = snapshot(e.book, publishedAt, true);
	if (
		!book ||
		typeof trialId !== "string" ||
		!/^[a-zA-Z0-9_-]{1,64}$/.test(trialId)
	)
		return fail(s, "INVALID_BOOK");
	if (s.status !== "idle")
		return trialId === s.trialId &&
			publishedAt === s.publishedAt &&
			JSON.stringify(book) === JSON.stringify(s.book)
			? s
			: fail(s, "INVALID_SEQUENCE");
	const locals: Record<string, Local> = {};
	for (const { productId, revision, closeAt, protection } of book.pockets) {
		if (!protection) continue;
		const local = resolveStopInterlock(initialStopInterlock(), {
			type: "PUBLISH",
			productId,
			revision,
			closeAt,
			publishedAt,
			position: protection,
		});
		if (local.status !== "watching") return fail(s, "INVALID_BOOK");
		locals[productId] = local;
	}
	return Object.freeze({
		...s,
		status: "watching",
		code: "WATCHING",
		trialId,
		book,
		publishedAt,
		generation: 1,
		locals: Object.freeze(locals),
	});
}
function begin(s: State, now: number): State {
	if (s.status === "computing" && now === s.beganAt) return s;
	if (s.status !== "watching" || !s.book || !s.trialId)
		return fail(s, "INVALID_SEQUENCE");
	const locals: Record<string, Local> = {};
	for (const [id, current] of Object.entries(s.locals)) {
		const local = resolveStopInterlock(current, { type: "BEGIN", now });
		if (local.status !== "computing") return fail(s, "INVALID_TIME");
		locals[id] = local;
	}
	const token = Object.freeze({
		trialId: s.trialId,
		hash: s.book.hash,
		revision: s.book.revision,
		generation: s.generation,
	});
	return Object.freeze({
		...s,
		status: "computing",
		code: "COMPUTING",
		token,
		beganAt: now,
		locals: Object.freeze(locals),
	});
}
function observe(
	s: State,
	e: Extract<Event, { type: "BOOK" | "MISS" }>,
): State {
	if (s.status !== "computing") return fail(s, "INVALID_SEQUENCE");
	const { productId, revision, generation, slotAt } = e;
	if (
		typeof productId !== "string" ||
		!Object.hasOwn(s.locals, productId) ||
		revision !== s.book?.revision ||
		generation !== 1 ||
		!time(slotAt)
	)
		return fail(s, "INVALID_FRAME");
	const local = s.locals[productId]!;
	if (local.status === "closed" || local.status === "halted") return s;
	// Une clé par créneau du relais borné. Ne jamais conserver une référence mutable au carnet.
	const key = `${productId}:${slotAt}`;
	let receipt: string;
	try {
		receipt = JSON.stringify(
			e.type === "BOOK" ? [e.type, e.sentAt, e.receivedAt, e.raw] : [e.type],
		);
	} catch {
		return fail(s, "INVALID_FRAME");
	}
	if (Object.hasOwn(s.receipts, key))
		return s.receipts[key] === receipt ? s : fail(s, "INVALID_FRAME");
	if (e.type === "BOOK" && e.sentAt < s.beganAt!)
		return fail(s, "INVALID_TIME");
	const next = resolveStopInterlock(local, e);
	if (next.status === "failed") return fail(s, "INVALID_FRAME");
	const revoked = next.status === "closed" || next.status === "halted";
	return Object.freeze({
		...s,
		generation: revoked ? 2 : s.generation,
		token: revoked ? null : s.token,
		locals: Object.freeze({ ...s.locals, [productId]: next }),
		exits: next.exit ? Object.freeze([...s.exits, next.exit]) : s.exits,
		receipts: Object.freeze({ ...s.receipts, [key]: receipt }),
	});
}
function result(s: State, e: Extract<Event, { type: "RESULT" }>): State {
	if (s.status !== "computing" || !s.book) return fail(s, "INVALID_SEQUENCE");
	const { token, parent, publishedAt } = e;
	// Comparer au jeton réservé, même révoqué : une autre livraison n'est jamais admissible.
	if (
		!token ||
		token.trialId !== s.trialId ||
		token.hash !== s.book.hash ||
		token.revision !== s.book.revision ||
		token.generation !== 1 ||
		parent !== s.book.hash
	)
		return fail(s, "INVALID_TOKEN");
	const book = snapshot(e.book, publishedAt, false);
	if (
		!book ||
		book.hash === parent ||
		book.revision !== s.book.revision + 1 ||
		book.closeAt !== s.book.closeAt + intervalMs
	)
		return fail(s, "INVALID_BOOK");
	const locals: Record<string, Local> = {};
	let shallow = false;
	for (const { productId, protection, revision, closeAt } of book.pockets) {
		const current = s.locals[productId];
		if (current && publishedAt < current.lastAt!)
			return fail(s, "INVALID_TIME");
		if (!current && !protection) continue;
		const fields = {
			productId,
			revision,
			closeAt,
			publishedAt,
			position: protection,
		};
		if (current?.status === "halted" || current?.status === "closed") {
			// Même révoqué, le résultat de C doit être cohérent avec la protection source.
			const relay = resolvePaperStopContinuity(current.relay!, {
				...fields,
				type: "PUBLISH",
			});
			if (relay.status === "failed") return fail(s, "INVALID_BOOK");
			shallow ||= current.status === "halted";
			continue;
		}
		const next = current
			? resolveStopInterlock(current, {
					...fields,
					type: "RESULT",
					token: current.token!,
				})
			: resolveStopInterlock(initialStopInterlock(), {
					...fields,
					type: "PUBLISH",
				});
		if (next.status !== "flat" && next.status !== "watching")
			return fail(s, "INVALID_BOOK");
		locals[productId] = next;
	}
	// Rien du livre candidat n'est publié en présence d'un seul veto.
	if (shallow)
		return Object.freeze({
			...s,
			status: "halted",
			code: "INSUFFICIENT_DEPTH",
			token: null,
		});
	if (s.exits.length)
		return Object.freeze({
			...s,
			status: "reconcileRequired",
			code: "RECONCILE_REQUIRED",
			token: null,
		});
	return Object.freeze({
		...s,
		status: "accepted",
		code: "ACCEPTED",
		generation: 2,
		book,
		publishedAt,
		token: null,
		locals: Object.freeze(locals),
	});
}
export function resolveStopPortfolio(s: State, e: Event): State {
	if (
		s.status !== "idle" &&
		s.status !== "watching" &&
		s.status !== "computing"
	)
		return s;
	switch (e.type) {
		case "PUBLISH":
			return publish(s, e);
		case "BEGIN":
			return begin(s, e.now);
		case "BOOK":
		case "MISS":
			return observe(s, e);
		case "RESULT":
			return result(s, e);
		case "HALT":
			return time(e.now) &&
				Object.values(s.locals).every((local) => e.now >= local.lastAt!)
				? Object.freeze({ ...s, status: "halted", code: "HALTED", token: null })
				: fail(s, "INVALID_TIME");
		default:
			return fail(s, "INVALID_SEQUENCE");
	}
}
