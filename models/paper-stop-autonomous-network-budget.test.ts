import { describe, expect, it } from "vitest";
import { resolveAutonomousEgressBudget } from "./paper-stop-autonomous-egress.js";
import {
	type AutonomousNetworkProof,
	type AutonomousNetworkTarget,
	type AutonomousSharedNetworkProof,
	inspectAutonomousNetwork as inspect,
	inspectAutonomousSharedNetwork as shared,
} from "./paper-stop-autonomous-network-budget.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const now = grid.startAt - 1;
const target: AutonomousNetworkTarget = {
	run: "PAPER-C-20270131-v1",
	hash: "a".repeat(64),
	workerVersion: "7d626d84-2c77-48ac-b1b4-018804198300",
	configHash: "b".repeat(64),
	leaseUntil: grid.endAt + 120000,
	costLimit: 12,
};
const proof: AutonomousNetworkProof = {
	...target,
	profile: "FIXED_COLLECTOR_V1",
	routeHash: "c".repeat(64),
	collectorHash: "d".repeat(64),
	ipv4Hash: "e".repeat(64),
	transportHash: "f".repeat(64),
	exclusive: true,
	fallback: false,
	otherUsers: 0,
	unitsPerMinute: 192,
	otherUnitsPerMinute: 0,
	capacityPerMinute: 1200,
	validFrom: now,
	validUntil: target.leaseUntil,
	totalCost: 12,
	skewMs: 500,
};
const observed = { ...proof };
const blocked = { code: "BLOCKED", allocation: null };
// Mutate all three sources together to test policy rather than equality alone.
function agreed(delta: Record<string, unknown>, at: unknown = now) {
	const changes = Object.fromEntries(
		Object.entries(delta).filter(([key]) => Object.hasOwn(target, key)),
	);
	return inspect(
		{ ...proof, ...delta },
		{ ...target, ...changes },
		{ ...observed, ...delta },
		at,
	);
}

describe("P2.1z5 V1 — private network budget", () => {
	it("projects only a frozen, route-bound allocation accepted by the existing DAY ledger", () => {
		const result = inspect(proof, target, observed, now);
		expect(result).toEqual({
			code: "VERIFIED",
			allocation: {
				egress: proof.routeHash,
				actualEgress: proof.routeHash,
				verified: true,
				costsKnown: true,
				unitsPerMinute: 192,
				otherUnitsPerMinute: 0,
				validFrom: now,
				validUntil: target.leaseUntil,
				leaseUntil: target.leaseUntil,
			},
		});
		expect(Object.isFrozen(result)).toBe(true);
		expect(Object.isFrozen(result.allocation)).toBe(true);
		const slotAt = grid.firstDueAt;
		const group = grid.products.map((productId) => ({
			family: "CANDLE" as const,
			productId,
			slotAt,
			reservedAt: slotAt,
			revision: 1,
			generation: 1,
			parentHash: "9".repeat(64),
		}));
		expect(
			resolveAutonomousEgressBudget([], group, result.allocation, slotAt),
		).toBe("RESERVED");
	});
	it.each(Object.keys(proof))(
		"requires the exact signed and observed %s",
		(key) => {
			const missing = { ...proof } as Record<string, unknown>;
			delete missing[key];
			const altered = { ...proof, [key]: null };
			for (const row of [missing, altered]) {
				expect(inspect(row, target, observed, now)).toEqual(blocked);
				expect(inspect(proof, target, row, now)).toEqual(blocked);
				if (Object.hasOwn(target, key)) {
					const changed = { ...target } as Record<string, unknown>;
					if (row === missing) delete changed[key];
					else changed[key] = null;
					expect(inspect(proof, changed, observed, now)).toEqual(blocked);
				}
			}
		},
	);
	it("rejects individually valid substitutions and independent target mismatches", () => {
		for (const patch of [
			{ hash: "5".repeat(64) },
			{ configHash: "5".repeat(64) },
			{ workerVersion: "7d626d84-2c77-48ac-b1b4-018804198301" },
			{ costLimit: 13 },
			{ leaseUntil: target.leaseUntil - 1 },
			{ validFrom: now - 1 },
			{ validUntil: target.leaseUntil + 1 },
			{ totalCost: 1 },
			{ skewMs: 0 },
			...["routeHash", "collectorHash", "transportHash", "ipv4Hash"].map(
				(k) => ({ [k]: "5".repeat(64) }),
			),
		]) {
			expect(agreed(patch).code).toBe("VERIFIED");
			expect(inspect({ ...proof, ...patch }, target, observed, now)).toEqual(
				blocked,
			);
			expect(inspect(proof, target, { ...observed, ...patch }, now)).toEqual(
				blocked,
			);
			if (Object.keys(patch).every((k) => Object.hasOwn(target, k)))
				expect(inspect(proof, { ...target, ...patch }, observed, now)).toEqual(
					blocked,
				);
		}
	});
	it("blocks absent, opaque, aliased or open evidence and injected observations", () => {
		for (const row of [
			undefined,
			null,
			0,
			"opaque",
			JSON.stringify(proof),
			[proof],
			{},
			true,
		]) {
			expect(inspect(row, target, observed, now)).toEqual(blocked);
			expect(inspect(proof, row, observed, now)).toEqual(blocked);
			expect(inspect(proof, target, row, now)).toEqual(blocked);
		}
		expect(inspect(proof, target, proof, now)).toEqual(blocked);
		expect(inspect({ ...proof, observed }, target, observed, now)).toEqual(
			blocked,
		);
		expect(
			inspect(proof, { ...target, verified: true }, observed, now),
		).toEqual(blocked);
		expect(
			inspect(proof, target, { ...observed, ip: "192.0.2.1" }, now),
		).toEqual(blocked);
	});
	it("does not execute getters, accept hidden fields or propagate reflection errors", () => {
		let reads = 0;
		for (const row of [
			Object.create(proof),
			Object.defineProperty({ ...proof }, "routeHash", {
				get() {
					reads++;
					return proof.routeHash;
				},
			}),
			Object.defineProperty({ ...proof }, "hidden", { value: true }),
			{ ...proof, [Symbol()]: true },
			new Proxy(proof, {
				ownKeys() {
					throw Error("private");
				},
			}),
		])
			expect(inspect(row, target, observed, now)).toEqual(blocked);
		expect(reads).toBe(0);
	});
	it("rejects shared egress, fallback, foreign identity and deviations from the exact profile", () => {
		for (const patch of [
			{ profile: "OTHER" },
			{ run: "PAPER-C-OTHER" },
			{ workerVersion: "not-a-version" },
			{ workerVersion: "00000000-0000-0000-0000-000000000000" },
			{ exclusive: false },
			{ exclusive: 1 },
			{ fallback: true },
			{ otherUsers: 1 },
			{ otherUsers: -1 },
			{ unitsPerMinute: 191 },
			{ unitsPerMinute: 193 },
			{ otherUnitsPerMinute: 1 },
			{ capacityPerMinute: 1199 },
			{ capacityPerMinute: 1201 },
		])
			expect(agreed(patch)).toEqual(blocked);
	});
	it.each([
		"hash",
		"configHash",
		"routeHash",
		"collectorHash",
		"ipv4Hash",
		"transportHash",
	])("requires nonzero canonical %s", (key) => {
		for (const v of [
			"0".repeat(64),
			"A".repeat(64),
			"a".repeat(63),
			"a".repeat(65),
			null,
			{},
			[],
			33,
		])
			expect(agreed({ [key]: v })).toEqual(blocked);
	});
	it("enforces finite bounded costs including zero spend and the exact cap", () => {
		for (const totalCost of [0, 0.01, 12])
			expect(agreed({ totalCost }).code).toBe("VERIFIED");
		for (const v of [
			-1,
			-0,
			NaN,
			Infinity,
			"12",
			null,
			Number.MAX_SAFE_INTEGER + 1,
		]) {
			expect(agreed({ costLimit: v, totalCost: 0 })).toEqual(blocked);
			expect(agreed({ totalCost: v })).toEqual(blocked);
		}
		expect(agreed({ costLimit: 0, totalCost: 0 })).toEqual(blocked);
		expect(agreed({ totalCost: 12.000001 })).toEqual(blocked);
	});
	it("requires integer millisecond skew in [0,500] and continuous coverage through the lease", () => {
		for (const skewMs of [0, 1, 499, 500])
			expect(agreed({ skewMs }).code).toBe("VERIFIED");
		for (const v of [
			-1,
			0.5,
			NaN,
			Infinity,
			Number.MAX_SAFE_INTEGER,
			"0",
			null,
		]) {
			for (const key of ["skewMs", "leaseUntil", "validFrom", "validUntil"])
				expect(agreed({ [key]: v })).toEqual(blocked);
			expect(agreed({}, v)).toEqual(blocked);
		}
		for (const patch of [
			{ skewMs: 501 },
			{ validFrom: now + 1 },
			{ validUntil: target.leaseUntil - 1 },
			{ leaseUntil: grid.endAt + 110000 },
			{ leaseUntil: grid.endAt + 86400001, validUntil: grid.endAt + 86400001 },
		])
			expect(agreed(patch)).toEqual(blocked);
		for (const leaseUntil of [grid.endAt + 110001, grid.endAt + 86400000])
			expect(
				agreed({ leaseUntil, validUntil: leaseUntil }, leaseUntil - 1).code,
			).toBe("VERIFIED");
		expect(agreed({}, target.leaseUntil)).toEqual(blocked);
	});
});

const policy = {
	profile: "CLOUDFLARE_SHARED_V1",
	exclusive: false,
	fallback: false,
	otherUnitsPerMinute: "UNKNOWN",
	guaranteed: false,
	on429: "HALT",
	unitsPerMinute: 192,
	capacityPerMinute: 1200,
} as const;
const direct: AutonomousSharedNetworkProof = {
	...target,
	...policy,
	transportHash: proof.transportHash,
	validFrom: now,
	validUntil: target.leaseUntil,
	totalCost: 12,
};
describe("P2.1z7 V1 — explicit direct shared evidence", () => {
	it("projects a frozen internal budget without an IP or guarantee and accepts it in the DAY ledger", () => {
		const result = shared(direct, target, { ...direct }, now);
		expect(result).toStrictEqual({
			code: "VERIFIED",
			allocation: {
				...policy,
				transportHash: direct.transportHash,
				verified: true,
				costsKnown: true,
				validFrom: now,
				validUntil: target.leaseUntil,
				leaseUntil: target.leaseUntil,
			},
		});
		expect(Object.isFrozen(result)).toBe(true);
		expect(Object.isFrozen(result.allocation)).toBe(true);
		const slotAt = grid.firstDueAt;
		const group = grid.products.map((productId) => ({
			family: "CANDLE" as const,
			productId,
			slotAt,
			reservedAt: slotAt,
			generation: 1,
			revision: 1,
			parentHash: "9".repeat(64),
		}));
		expect(
			resolveAutonomousEgressBudget([], group, result.allocation, slotAt),
		).toBe("RESERVED");
	});
	it("never infers shared from missing or fixed evidence and never uses shared as fixed", () => {
		expect(shared(proof, target, observed, now)).toEqual(blocked);
		expect(inspect(direct, target, { ...direct }, now)).toEqual(blocked);
		expect(shared(direct, target, direct, now)).toEqual(blocked);
		for (const row of [
			undefined,
			null,
			{},
			proof,
			Object.create(direct),
			{ ...direct, transportHash: "9".repeat(64) },
		]) {
			expect(shared(row, target, direct, now)).toEqual(blocked);
			expect(shared(direct, target, row, now)).toEqual(blocked);
		}
		expect(
			shared(direct, { ...target, hash: "9".repeat(64) }, { ...direct }, now),
		).toEqual(blocked);
	});
	it.each(Object.keys(direct))(
		"requires the exact independent shared field %s",
		(key) => {
			const missing: Record<string, unknown> = { ...direct };
			delete missing[key];
			expect(shared(missing, target, { ...missing }, now)).toEqual(blocked);
			expect(shared(direct, target, { ...direct, [key]: null }, now)).toEqual(
				blocked,
			);
		},
	);
	it("rejects matching but invalid evidence, including hybrids and claims about other traffic", () => {
		for (const delta of [
			{ profile: "OTHER" },
			{ exclusive: true },
			{ fallback: true },
			{ otherUnitsPerMinute: 0 },
			{ guaranteed: true },
			{ on429: "RETRY" },
			{ unitsPerMinute: 193 },
			{ capacityPerMinute: 1199 },
			{ transportHash: "0".repeat(64) },
			{ routeHash: proof.routeHash },
			{ collectorHash: null },
			{ ipv4Hash: proof.ipv4Hash },
			{ skewMs: 0 },
			{ otherUsers: 0 },
			{ validFrom: now + 1 },
			{ validUntil: target.leaseUntil - 1 },
			{ totalCost: 12.01 },
			{ totalCost: NaN },
		]) {
			const row = { ...direct, ...delta };
			expect(shared(row, target, { ...row }, now)).toEqual(blocked);
		}
		expect(shared(direct, target, { ...direct }, target.leaseUntil)).toEqual(
			blocked,
		);
	});
});

it("P2.1z10 pins the EARLY proof, independent observation and rolling debit to the same calendar", () => {
	const startAt = Date.UTC(2026, 11, 30),
		leaseUntil = startAt + 87300000,
		qualifiedAt = startAt - 7200000;
	const pin = {
		...target,
		qualifiedAt,
		run: "PAPER-C-EARLY-20261230-v1",
		leaseUntil,
	};
	const row = {
		...direct,
		...pin,
		validFrom: qualifiedAt,
		validUntil: leaseUntil,
	};
	const result = shared(row, pin, { ...row }, qualifiedAt);
	expect(result.code).toBe("VERIFIED");
	expect(result.allocation?.qualifiedAt).toBe(qualifiedAt);
	expect(inspect(row, pin, { ...row }, qualifiedAt)).toEqual(blocked);
	expect(
		shared(row, pin, { ...row, qualifiedAt: qualifiedAt - 1 }, qualifiedAt),
	).toEqual(blocked);
	for (const delta of [
		{ run: target.run },
		{ qualifiedAt: qualifiedAt + 1 },
		{ leaseUntil: leaseUntil - 1 },
		{ qualifiedAt: undefined },
	]) {
		const invalid = { ...row, ...delta };
		expect(
			shared(invalid, { ...pin, ...delta }, { ...invalid }, startAt - 1),
		).toEqual(blocked);
	}
	function reserve(slotAt: number, revision: number) {
		const group = grid.products.map((productId) => ({
			family: "CANDLE" as const,
			slotAt,
			revision,
			productId,
			reservedAt: slotAt,
			generation: revision,
			parentHash: target.hash,
		}));
		return resolveAutonomousEgressBudget([], group, result.allocation, slotAt);
	}
	expect(reserve(startAt + 360000, 1)).toBe("RESERVED");
	expect(reserve(startAt + 86460000, 288)).toBe("RESERVED");
	expect(reserve(startAt + 355000, 1)).toBe("INVALID_JOURNAL");
	expect(reserve(grid.firstDueAt, 1)).toBe("BUDGET");
});
