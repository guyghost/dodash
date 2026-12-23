import { describe, expect, it } from "vitest";
import {
	resolvePaperStopContainer as check,
	initialContainerProbe as init,
	resolveContainerProbe as step,
	resolveContainerTick as tick,
} from "./paper-stop-container.js";

it("V4 borne le tick et la réception à la minute configurée sans arrondi", () => {
	const t = Date.UTC(2026, 11, 23, 14),
		stamp = String(t);
	expect(tick(undefined, t, t)).toBe("DISARMED");
	for (const config of [
		null,
		t,
		"",
		`0${t}`,
		String(t + 1),
		String(t - 86400000),
		String(t + 86400000),
	])
		expect(tick(config, t, t)).toBe("INVALID_CONFIG");
	for (const time of [t - 1, t + 60000, t + 0.5, NaN])
		expect(tick(stamp, time, t)).toBe("WRONG_TICK");
	for (const now of [t, t + 60000, t + 1.5, Infinity])
		expect(tick(stamp, t + 1, now)).toBe("OUTSIDE_WINDOW");
	for (const time of [t, t + 1, t + 59999])
		expect(tick(stamp, time, time)).toBe("ADMIT");
});
const flat = {
	"BTC-USD": null,
	"ETH-USD": null,
	"SOL-USD": null,
	"XRP-USD": null,
};
const sol = {
	side: "LONG",
	quantity: 5.183766069736804,
	enteredAt: Date.UTC(2026, 11, 23, 12),
	stop: 165.1895926307038,
};
const first = {
	revision: 12,
	positions: { ...flat, "SOL-USD": sol },
	fingerprint:
		"7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021",
	elapsedMs: 101.375,
};
const second = {
	revision: 13,
	positions: flat,
	fingerprint:
		"24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6",
	elapsedMs: 0.25,
};
const proof = {
	scenario: "P2.1j",
	node: "v22.23.3",
	platform: "linux",
	arch: "x64",
	steps: [first, second],
};
const start = { type: "PROBE", now: 1 } as const;
const result = { type: "RESULT", now: 501, proof } as const;
const running = step(init(), start);
describe("P2.1j — preuve synthétique", () => {
	it("accepte les deux livres de référence et conserve un instantané immuable", () => {
		expect(check(proof)).toBe("MATCH");
		const pos = { ...sol };
		const input = {
			...proof,
			steps: [{ ...first, positions: { ...flat, "SOL-USD": pos } }, second],
		};
		const ended = step(running, { ...result, proof: input });
		pos.quantity = 0;
		expect(ended).toMatchObject({ status: "ended", code: "MATCH", proof });
		expect(Object.isFrozen(ended.proof?.steps[0].positions["SOL-USD"])).toBe(
			true,
		);
		expect(step(ended, start)).toBe(ended);
	});
	it("refuse scénario et runtime non qualifiés", () => {
		for (const patch of [
			{ scenario: "P2.1i" },
			{ node: "v22.23.2" },
			{ platform: "darwin" },
			{ arch: "arm64" },
		])
			expect(check({ ...proof, ...patch })).toBe("INVALID_PROOF");
	});
	it("refuse les preuves manquantes, hors schéma ou dans le désordre", () => {
		for (const p of [
			null,
			undefined,
			{},
			{ ...proof, market: true },
			...[
				[first],
				[second, first],
				[first, first],
				[first, second, second],
				[{ ...first, extra: 0 }, second],
				[first, { ...second, positions: {} }],
				[first, { ...second, fingerprint: "x".repeat(64) }],
				[
					{ ...first, positions: { ...flat, "SOL-USD": { ...sol, extra: 1 } } },
					second,
				],
			].map((steps) => ({ ...proof, steps })),
		])
			expect(check(p)).toBe("INVALID_PROOF");
		expect(step(running, { type: "RESULT", now: 501 })).toMatchObject({
			status: "failed",
			proof: null,
			code: "INVALID_PROOF",
		});
	});
	it("exige deux mesures strictement positives finies", () => {
		for (const elapsedMs of [0, -1, Infinity, NaN, "10"])
			for (const i of [0, 1])
				expect(
					check({
						...proof,
						steps: proof.steps.map((s, index) =>
							index === i ? { ...s, elapsedMs } : s,
						),
					}),
				).toBe("INVALID_PROOF");
	});
	it("classe la moindre divergence du livre, de la protection ou de sa révocation", () => {
		for (const steps of [
			[{ ...first, fingerprint: "0".repeat(64) }, second],
			[first, { ...second, fingerprint: "0".repeat(64) }],
			[{ ...first, positions: flat }, second],
			[first, { ...second, positions: first.positions }],
			[{ ...first, positions: { ...first.positions, "BTC-USD": sol } }, second],
			...[
				{ side: "SHORT" },
				{ enteredAt: sol.enteredAt + 1 },
				{ quantity: sol.quantity + 1e-14 },
				{ stop: sol.stop + 1e-13 },
			].map((patch) => [
				{ ...first, positions: { ...flat, "SOL-USD": { ...sol, ...patch } } },
				second,
			]),
		]) {
			const changed = { ...proof, steps };
			expect(check(changed)).toBe("DIVERGENT");
			expect(step(running, { ...result, proof: changed })).toMatchObject({
				status: "failed",
				code: "DIVERGENT",
				proof: changed,
			});
		}
	});
	it("admission unique sans prolonger les cinq minutes", () => {
		const duplicate = step(running, { type: "PROBE", now: 300000 });
		expect(duplicate.startedAt).toBe(1);
		expect(step(duplicate, { ...result, now: 300000 }).status).toBe("ended");
		expect(step(duplicate, { ...result, now: 300001 })).toMatchObject({
			status: "failed",
			code: "EXPIRED",
			proof: null,
		});
		expect(step(init(), result).code).toBe("INVALID_SEQUENCE");
	});
	it("refuse recul et horodatages invalides, conserve les veto", () => {
		for (const now of [0, NaN, Infinity, 2.25, Number.MAX_SAFE_INTEGER + 1])
			expect(step(running, { ...result, now }).code).toBe("INVALID_TIME");
		for (const type of ["STOP", "RECOVER", "FAIL"] as const) {
			const terminal = step(running, { type, now: 2 });
			expect(terminal.status).toBe(type === "FAIL" ? "failed" : "halted");
			expect(step(terminal, result)).toBe(terminal);
			expect(step(terminal, { type: "PROBE", now: 502 })).toBe(terminal);
		}
	});
});
