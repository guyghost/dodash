import { expect, it } from "vitest";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import {
	ABC_ENDURANCE,
	type EnduranceInput,
	enduranceSyntheticNow,
	resolvePaperAbcEndurance as resolve,
} from "./paper-abc-endurance.js";

const now = Date.UTC(2026, 11, 20);
const hashes = Array.from({ length: 144 }, (_, i) =>
	(i + 1).toString(16).padStart(64, "0"),
);
const manifest = {
	runId: "ABC-ENDURANCE-v1",
	version: "test-v1",
	hashes,
	issuedAt: now,
	expiresAt: now + 3600000,
	preflight: true,
} as const;
const evidence = {
	authorized: true,
	cursor: 0,
	attempts: 0,
	dbBytes: 0,
	rowsWritten: 0,
	elapsedMs: 0,
};
const input: EnduranceInput = {
	state: "waiting",
	manifest,
	event: "VERIFY",
	evidence,
	now,
};

it("V2 — contrôle privé et manifeste de 144 empreintes valides avant admission", () => {
	const initial: EnduranceInput = {
		...input,
		state: "idle",
		event: "PREFLIGHT",
	};
	expect(resolve(initial)).toEqual({
		state: "checking",
		code: "PREFLIGHT",
		effect: "CHECK",
	});
	for (const changed of [
		{ preflight: false },
		{ version: "" },
		{ version: "../other" },
		{ hashes: hashes.slice(1) },
		{ hashes: Array(144).fill(hashes[0]) },
		{ hashes: [...hashes.slice(1), "malformed"] },
		{ hashes: new Array<string>(144) },
		{ issuedAt: NaN },
		{ expiresAt: now },
		{ expiresAt: now + 3600001 },
	]) {
		expect(
			resolve({ ...initial, manifest: { ...manifest, ...changed } }),
		).toEqual({ state: "failed", code: "INVALID_CONFIG", effect: "NONE" });
	}
	const refused = resolve({
		...initial,
		manifest: { ...manifest, preflight: false },
		now: Infinity,
		evidence: { ...evidence, authorized: false, stopped: true },
	});
	expect(refused).toEqual({ state: "idle", code: "FORBIDDEN", effect: "NONE" });
});

it("V2 — limite réelle de 45 min et expiration plus courte ; horloge économique fixe", () => {
	expect(resolve({ ...input, now: now + 2699999 }).effect).toBe("ADMIT");
	expect(resolve({ ...input, now: now + 2700000 }).code).toBe("EXPIRED");
	expect(
		resolve({
			...input,
			manifest: { ...manifest, expiresAt: now + 1000 },
			now: now + 1000,
		}).code,
	).toBe("EXPIRED");
	for (const time of [NaN, Infinity, -1, now - 1, now + 0.5])
		expect(resolve({ ...input, now: time }).code).toBe("RUNTIME_ERROR");
	expect(enduranceSyntheticNow(0)).toBe(ABC_CONTINUOUS.firstClose + 60000);
	expect(enduranceSyntheticNow(143)).toBe(Date.UTC(2027, 1, 2, 12, 1));
	for (const cursor of [-1, 0.5, 144, NaN])
		expect(enduranceSyntheticNow(cursor)).toBeNull();
});

it.each([
	["elapsedMs", 30000],
	["dbBytes", 16 * 1024 * 1024],
	["rowsWritten", 25000],
] as const)(
	"V2 — %s contrôlé avant admission, calcul et transaction",
	(key, limit) => {
		for (const [state, event, effect] of [
			["waiting", "VERIFY", "ADMIT"],
			["recovering", "DUE", "RUN"],
			["comparing", "MATCH", "COMMIT"],
		] as const) {
			const run = (value: number) =>
				resolve({
					...input,
					state,
					event,
					evidence: {
						...evidence,
						attempts: 1,
						...(event === "MATCH" && { hash: hashes[0]!, revision: 1 }),
						[key]: value,
					},
				});
			expect(run(limit - 1).effect).toBe(effect);
			expect(run(limit)).toEqual({
				state: "halted",
				code: "BUDGET_LIMIT",
				effect: "NONE",
			});
			for (const invalid of [NaN, -1, 0.5, Infinity])
				expect(run(invalid).code).toBe("RUNTIME_ERROR");
		}
	},
);

it("V2 — la 152e réservation reste utilisable, jamais une 153e", () => {
	const last = { ...evidence, attempts: ABC_ENDURANCE.maxAttempts };
	expect(
		resolve({ ...input, evidence: { ...last, attempts: 151 } }).effect,
	).toBe("ADMIT");
	expect(resolve({ ...input, evidence: last }).code).toBe("BUDGET_LIMIT");
	expect(
		resolve({ ...input, state: "recovering", event: "DUE", evidence: last })
			.effect,
	).toBe("RUN");
	expect(
		resolve({
			...input,
			state: "recovering",
			event: "DUE",
			evidence: { ...last, attempts: 153 },
		}).code,
	).toBe("BUDGET_LIMIT");
});

it("V2 — pause réelle après 72, pas de nouveau calcul à 89,999 s", () => {
	const pause = {
		...input,
		evidence: {
			...evidence,
			attempts: 73,
			cursor: 72,
			interrupted48: true,
			pausedAt: now,
		},
	};
	expect(resolve({ ...pause, now: now + 89999 })).toEqual({
		state: "waiting",
		code: "PAUSE",
		effect: "NONE",
	});
	expect(resolve({ ...pause, now: now + 90000 }).effect).toBe("ADMIT");
	expect(
		resolve({ ...pause, evidence: { ...pause.evidence, pausedAt: now + 1 } })
			.code,
	).toBe("CONFLICT");
});

it("V2 — conflit, doublon, révision ou empreinte différente et absence sans raccord", () => {
	const proof = {
		...evidence,
		cursor: 2,
		attempts: 3,
		proof: "PRESENT" as const,
		revision: 2,
		hash: hashes[1]!,
	};
	const reread = { ...input, event: "COMMITTED" as const, evidence: proof };
	expect(resolve(reread)).toEqual({
		state: "waiting",
		code: "DUPLICATE",
		effect: "NONE",
	});
	for (const changed of [
		{ revision: 1 },
		{ hash: hashes[0]! },
		{ proof: "CONFLICT" as const },
		{ proof: "ABSENT" as const },
	])
		expect(
			resolve({ ...reread, evidence: { ...proof, ...changed } }).code,
		).toBe("CONFLICT");
	const absent: EnduranceInput = {
		...input,
		state: "recovering",
		event: "ABSENT",
		evidence: { ...proof, proof: "ABSENT", revision: 3 },
	};
	expect(resolve(absent)).toEqual({
		state: "waiting",
		code: "ABSENT",
		effect: "NONE",
	});
	expect(
		resolve({ ...absent, evidence: { ...absent.evidence, hash: hashes[2]! } })
			.code,
	).toBe("CONFLICT");
});
