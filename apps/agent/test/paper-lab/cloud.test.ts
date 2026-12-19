import { expect, it, vi } from "vitest";
import { createHoldoutWake } from "../../src/holdouts/wake.js";
import { verifyEconomic } from "./economic.js";
import { verifyR2 } from "./holdout-probe.js";

it("V3 real allocation and ATR protection differ only on their registered arms", () => {
	expect(verifyEconomic()).toEqual([
		{ arm: "A", veto: false, adaptive: false },
		{ arm: "B", veto: true, adaptive: false },
		{ arm: "C", veto: true, adaptive: true },
	]);
});
it("V3 serializes a named DO and preserves STOP after restart without R2 access", async () => {
	const bucket = { get: vi.fn(), put: vi.fn() };
	const storage = {
		get: vi.fn().mockResolvedValue({ state: "HALTED", sha256: null }),
		put: vi.fn(),
	};
	const wake = createHoldoutWake(storage, bucket);
	const pair = await Promise.all([wake("ABC"), wake("ABC")]);
	expect(pair.map((r) => r.code)).toEqual(["HALTED", "BUSY"]);
	expect(storage.put).toHaveBeenCalledWith("ABC", {
		state: "HALTED",
		sha256: null,
	});
	expect((await createHoldoutWake(storage, bucket)("ABC")).code).toBe("HALTED");
	storage.get.mockResolvedValue({ state: "WAITING" });
	await expect(wake("ABC")).rejects.toThrow("CONTROL");
	expect(bucket.get).not.toHaveBeenCalled();
	expect(bucket.put).not.toHaveBeenCalled();
});
it("V4 verifies both full synthetic grids, never targets a real key", async () => {
	const objects = new Map<string, Uint8Array>();
	const store = {
		async head(key: string) {
			return objects.has(key) ? { etag: "original" } : null;
		},
		async get(key: string) {
			const b = objects.get(key);
			return b
				? {
						arrayBuffer: async () =>
							b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
					}
				: null;
		},
		async put(key: string, bytes: Uint8Array, opts: R2PutOptions) {
			expect(opts.onlyIf).toEqual({ etagDoesNotMatch: "*" });
			if (objects.has(key)) return null;
			objects.set(key, bytes);
			return { etag: "original" };
		},
	} as unknown as R2Bucket;
	const version = "00000000-0000-0000-0000-000000000001";
	for (const requests of [4, 0])
		expect(await verifyR2(store, version)).toEqual(
			["BREAKOUT", "ABC"].map((study) => ({
				study,
				requests,
				bars: 19232,
				exclusive: true,
			})),
		);
	expect([...objects.keys()]).toEqual(
		["BREAKOUT", "ABC"].map(
			(study) => `simulation/${version}/v1/${study}.jsonl`,
		),
	);
});
