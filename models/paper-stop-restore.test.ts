import { describe, expect, it } from "vitest";
import { events, first, second } from "./paper-stop-restore.fixture.js";
import {
	initialPaperStopRestore as init,
	resolvePaperStopRestore as step,
} from "./paper-stop-restore.js";

const prefix = (i: number) => events.slice(0, i).reduce(step, init());
describe("P2.1k — deux démarrages, une seule reprise", () => {
	it("publie SOL à 12, le conserve hors ligne et pendant le calcul, puis publie à plat à 13 avant la fin", () => {
		expect(prefix(0).revision).toBe(0);
		expect(prefix(1).revision).toBe(0);
		for (const i of [2, 3, 4])
			expect(prefix(i)).toMatchObject({ revision: 12, first, second: null });
		expect(prefix(5)).toMatchObject({
			status: "restored",
			revision: 13,
			first,
			second,
		});
		expect(prefix(6)).toMatchObject({
			status: "ended",
			code: "MATCH",
			first,
			second,
		});
	});
	it("refuse toute transition hors séquence et tout doublon de réservation ou sauvegarde", () => {
		for (const [i, expected] of events.entries())
			for (const e of events) {
				if (e.type === expected.type) continue;
				const state = prefix(i);
				const refused = step(state, { ...e, now: state.lastAt ?? 1 });
				expect(refused.code).toBe("INVALID_SEQUENCE");
				expect(refused.revision).toBe(state.revision);
			}
	});
	it("borne chaque processus séparément à cinq minutes, arrêt inclus", () => {
		for (const i of [1, 2, 4, 5]) {
			const s = prefix(i),
				e = events[i]!,
				deadline = s.startedAt! + 300000;
			expect(step(s, { ...e, now: deadline - 1 }).status).toBe(
				prefix(i + 1).status,
			);
			expect(step(s, { ...e, now: deadline }).code).toBe("EXPIRED");
		}
	});
	it("interdit un recul de l’horloge et les dates non entières", () => {
		for (const now of [-1, 0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
			expect(step(prefix(1), { ...events[1], now }).code).toBe("INVALID_TIME");
	});
	it("refuse les preuves étrangères, tronquées, altérées ou surnuméraires sans changer la publication", () => {
		for (const i of [1, 4]) {
			const e = i === 1 ? events[1] : events[4],
				s = prefix(i);
			for (const patch of [
				{ scenario: "P2.1j" },
				{ platform: "darwin" },
				{ arch: "arm64" },
				{ node: "v22.23.2" },
				{ elapsedMs: 0 },
				{ elapsedMs: NaN },
				{ elapsedMs: Infinity },
				{ revision: 11 },
				{ bootId: "unknown" },
				{ snapshotHash: "0".repeat(64) },
				{ snapshotBytes: e.proof.snapshotBytes - 1 },
				{ snapshotBytes: 1048577 },
				{ fingerprint: "f".repeat(64) },
				{ positions: {} },
				{ positions: i === 1 ? second.positions : first.positions },
				{ snapshot: "payload" },
			]) {
				const bad = step(s, { ...e, proof: { ...e.proof, ...patch } });
				expect(bad).toMatchObject({
					status: "failed",
					code: "INVALID_PROOF",
					revision: s.revision,
					first: s.first,
					second: null,
				});
			}
		}
	});
	it("lie la reprise au parent, à un second démarrage et à un pas unique", () => {
		for (const patch of [
			{ parent: null },
			{ parent: first.fingerprint },
			{ bootId: first.bootId },
			{ steps: 12 },
			{ steps: 13 },
		])
			expect(
				step(prefix(4), { ...events[4], proof: { ...second, ...patch } }).code,
			).toBe("INVALID_PROOF");
	});
	it("revalide le témoin relu avant le départ et avant la clôture", () => {
		const s = prefix(3);
		const proof = {
			...first,
			positions: {
				...first.positions,
				"SOL-USD": { ...first.positions["SOL-USD"], stop: 1 },
			},
		};
		expect(step({ ...s, first: proof }, events[3]).code).toBe("INVALID_PROOF");
		expect(
			step({ ...prefix(5), second: { ...second, parent: null } }, events[5])
				.code,
		).toBe("INVALID_PROOF");
	});
	it("ne reprend qu’après l’arrêt confirmé ; la perte avant ou après sauvegarde interdit tout renvoi", () => {
		for (const i of [1, 2, 4, 5])
			expect(step(prefix(i), { type: "RECOVER", now: 600100 })).toMatchObject({
				status: "halted",
				code: "LOST",
			});
		const safe = step(prefix(3), { type: "RECOVER", now: 600000 });
		expect(safe.status).toBe("offline");
		expect(step(safe, events[3]).status).toBe("computing13");
	});
	it("conserve STOP, FAIL et les états terminaux", () => {
		for (const type of ["STOP", "FAIL"] as const) {
			const s = step(prefix(4), { type, now: 600001 });
			expect(s.status).toBe(type === "STOP" ? "halted" : "failed");
			expect(step(s, events[4])).toBe(s);
		}
		const ended = prefix(6);
		expect(step(ended, events[0])).toBe(ended);
	});
});
