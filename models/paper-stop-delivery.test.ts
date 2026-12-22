import { describe, expect, it } from "vitest";
import {
	initialPaperStopDelivery as init,
	STOP_DELIVERY,
	resolvePaperStopDelivery as step,
} from "./paper-stop-delivery.js";

const firstClose = 1801523700000;
const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const start = { type: "START" as const, firstClose };
const hash = (n: number) => n.toString(16).padStart(64, "0");
function commit(revision: number) {
	return {
		type: "COMMIT" as const,
		revision,
		closeAt: firstClose + (revision - 1) * 300000,
		head: hash(revision),
		previous: revision === 1 ? null : hash(revision - 1),
		projections:
			revision < 10
				? []
				: products.map((productId, i) => ({
						productId,
						seq: revision - 9,
						digest: hash(100 * revision + i),
					})),
	};
}
const ack = (revision: number, index: number) => ({
	type: "ACK" as const,
	revision,
	...commit(revision).projections[index]!,
});
function prefix(n: number) {
	let state = step(init(), start);
	for (let r = 1; r <= n; r++) {
		state = step(state, commit(r));
		if (r >= 10) for (let i = 0; i < 4; i++) state = step(state, ack(r, i));
	}
	return state;
}
describe("P2.1b V1 — livraison du livre C", () => {
	it("fige la session C, les produits et les treize clôtures", () => {
		expect(STOP_DELIVERY).toMatchObject({
			arm: "C",
			firstClose,
			products,
			intervalMs: 300000,
			count: 13,
			publicationDelayMs: 90000,
		});
		expect(Object.isFrozen(STOP_DELIVERY.products)).toBe(true);
		expect(commit(13).closeAt).toBe(1801527300000);
		expect(
			step(init(), { ...start, firstClose: firstClose + 300000 }).code,
		).toBe("INVALID_GRID");
		expect(step(init(), commit(1)).status).toBe("failed");
		expect(step(prefix(0), start).status).toBe("failed");
		expect(prefix(9)).toMatchObject({
			status: "ready",
			revision: 9,
			confirmed: 0,
			head: hash(9),
			batches: [],
		});
	});
	it("refuse saut, répétition, décalage, lien divergent et empreinte invalide sans avancer le livre", () => {
		const s = prefix(1),
			c = commit(2);
		for (const event of [
			commit(1),
			commit(3),
			{ ...c, closeAt: c.closeAt + 1 },
			{ ...c, previous: null },
			{ ...c, previous: hash(99) },
			{ ...c, head: s.head! },
			{ ...c, head: "X".repeat(64) },
			{ ...c, head: "a".repeat(63) },
		])
			expect(step(s, event)).toMatchObject({
				status: "failed",
				revision: 1,
				head: s.head,
			});
	});
	it("exige quatre projections ordonnées, complètes et à la bonne séquence seulement dès 10", () => {
		const s = prefix(9),
			c = commit(10),
			p = c.projections;
		expect(step(prefix(8), { ...commit(9), projections: p }).status).toBe(
			"failed",
		);
		for (const projections of [
			[],
			p.slice(1),
			[...p, p[0]!],
			Array(4),
			p.slice().reverse(),
			[p[1]!, ...p.slice(1)],
			[{ ...p[0]!, seq: 2 }, ...p.slice(1)],
			[{ ...p[0]!, digest: "bad" }, ...p.slice(1)],
		])
			expect(step(s, { ...c, projections }).code).toBe("INVALID_PROJECTIONS");
	});
	it("ne confirme que le prochain produit exact et bloque le pas suivant même après trois accusés", () => {
		const c = commit(10),
			a = ack(10, 0);
		let state = step(prefix(9), c);
		c.projections[0]!.digest = hash(999);
		expect(state.batches[0]![0]!.digest).toBe(a.digest);
		for (const event of [
			ack(10, 1),
			{ ...a, productId: "DOGE-USD" },
			{ ...a, revision: 11 },
			{ ...a, seq: 2 },
			{ ...a, digest: hash(999) },
		])
			expect(step(state, event)).toMatchObject({
				status: "failed",
				confirmed: 0,
			});
		for (let i = 0; i < 4; i++) {
			expect(state).toMatchObject({ status: "pending", confirmed: i });
			expect(step(state, commit(11)).status).toBe("failed");
			state = step(state, ack(10, i));
		}
		expect(state).toMatchObject({ status: "ready", confirmed: 4 });
		expect(step(state, commit(11))).toMatchObject({
			status: "pending",
			confirmed: 0,
		});
	});
	it("ignore uniquement les doublons stricts, même anciens et après la dernière livraison", () => {
		const a = ack(10, 0);
		for (const s of [
			step(step(prefix(9), commit(10)), a),
			prefix(10),
			step(prefix(11), commit(12)),
			prefix(13),
		]) {
			expect(step(s, a)).toBe(s);
			expect(step(s, { ...a, digest: hash(321) }).status).toBe("failed");
			expect(step(s, { ...a, seq: 4 }).status).toBe("failed");
		}
		const ended = prefix(13);
		expect(ended).toMatchObject({
			status: "ended",
			confirmed: 4,
			revision: 13,
			head: hash(13),
		});
		expect(step(ended, ack(13, 3))).toBe(ended);
		expect(step(ended, commit(14))).toBe(ended);
	});
	it.each(["STOP", "FAIL"] as const)(
		"conserve le préfixe lors du veto %s et interdit le recyclage après RESET",
		(type) => {
			const partial = step(step(prefix(9), commit(10)), ack(10, 0));
			const veto = step(partial, { type });
			expect(veto).toMatchObject({
				status: type === "STOP" ? "halted" : "failed",
				revision: 10,
				confirmed: 1,
			});
			expect(step(veto, ack(10, 1))).toBe(veto);
			expect(step(veto, start)).toBe(veto);
			const reset = step(veto, { type: "RESET" });
			expect(reset.status).toBe("idle");
			expect(step(reset, start).code).toBe("SESSION_USED");
		},
	);
});
