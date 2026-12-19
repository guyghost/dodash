import {
	ABC_HOLDOUT,
	BREAKOUT_HOLDOUT,
	type PaperHoldoutControl,
} from "@dodash/models";
import { afterEach, expect, it, vi } from "vitest";
import { holdoutR2Key, runR2Study } from "../../src/holdouts/holdout-r2.js";

const initial: PaperHoldoutControl = { state: "WAITING", sha256: null };
const namespace = "e43ce882-f929-4827-bf50-0961c9965078";
const end = BREAKOUT_HOLDOUT.endAt;
const limit = end + 16 * 3_600_000;

const snapshot: typeof fetch = async (_url, options) => {
	const {
		req: { coin, startTime },
	} = JSON.parse(String(options?.body));
	return Response.json(
		Array.from({ length: 4808 }, (_, index) => {
			const t = startTime + 300_000 * index;
			return {
				s: coin,
				i: "5m",
				t,
				T: t + 299_999,
				o: "10",
				h: "11",
				l: "9",
				c: "10",
				v: "15",
			};
		}),
	);
};

function fixture(time = end) {
	const store = new Map<string, Uint8Array>();
	const get = vi.fn(async (key: string) => {
		const bytes = store.get(key);
		return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
	});
	const put = vi.fn(
		async (key: string, bytes: Uint8Array, options: R2PutOptions) => {
			const condition = options.onlyIf;
			if (
				condition &&
				"etagDoesNotMatch" in condition &&
				condition.etagDoesNotMatch === "*" &&
				store.has(key)
			)
				return null;
			store.set(key, Uint8Array.from(bytes));
			return { key };
		},
	);
	const bucket = { get, put } as unknown as Pick<R2Bucket, "get" | "put">;
	const simulation = {
		namespace,
		now: vi.fn(() => time),
		fetcher: vi.fn(snapshot),
	};
	return { store, get, put, bucket, simulation };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it.each([
	["ABC", ABC_HOLDOUT.endAt],
	["BREAKOUT", end],
] as const)(
	"V2/V3 %s : quatre séries, création conditionnelle, relecture, reprise sans nouvel appel",
	async (study, time) => {
		const { store, get, put, bucket, simulation } = fixture(time);
		const result = await runR2Study(study, initial, bucket, simulation);
		expect(result.code).toBe("COMPLETE");
		expect(result.control.sha256).toMatch(/^[a-f0-9]{64}$/);
		const key = holdoutR2Key(study, namespace);
		expect([...store.keys()]).toEqual([
			`simulation/${namespace}/v1/${study}.jsonl`,
		]);
		expect(put.mock.calls[0]?.[2]).toEqual({
			onlyIf: { etagDoesNotMatch: "*" },
		});
		expect(get.mock.calls).toEqual([[key], [key]]);
		expect(await runR2Study(study, initial, bucket, simulation)).toEqual(
			result,
		);
		expect(await runR2Study(study, result.control, bucket, simulation)).toEqual(
			result,
		);
		expect(simulation.fetcher).toHaveBeenCalledTimes(4);
		expect(put).toHaveBeenCalledTimes(1);
	},
);

it("V1 : aucune lecture anticipée ni requête après expiration, même entre deux séries", async () => {
	const { get, put, bucket, simulation } = fixture(end - 1);
	const tick = () => runR2Study("BREAKOUT", initial, bucket, simulation);
	expect((await tick()).code).toBe("WAITING");
	expect(get).not.toHaveBeenCalled();
	simulation.now.mockReturnValue(limit);
	expect((await tick()).code).toBe("EXPIRED");
	expect(simulation.fetcher).not.toHaveBeenCalled();
	simulation.now.mockReturnValue(end);
	simulation.fetcher.mockImplementationOnce(async (url, options) => {
		simulation.now.mockReturnValue(limit);
		return snapshot(url, options);
	});
	expect((await tick()).code).toBe("EXPIRED");
	expect(simulation.fetcher).toHaveBeenCalledTimes(1);
	expect(put).not.toHaveBeenCalled();
});

it("V3 : source indisponible, nouvel essai au prochain réveil uniquement", async () => {
	const { put, bucket, simulation } = fixture();
	simulation.fetcher.mockRejectedValueOnce(Error("IO_FAILED"));
	const retry = await runR2Study("BREAKOUT", initial, bucket, simulation);
	expect(retry).toEqual({ code: "SOURCE_UNAVAILABLE", control: initial });
	expect(simulation.fetcher).toHaveBeenCalledTimes(1);
	expect(put).not.toHaveBeenCalled();
	expect(
		(await runR2Study("BREAKOUT", retry.control, bucket, simulation)).code,
	).toBe("COMPLETE");
});

it("V3 : un objet concurrent invalide reste intact, sa relecture bloque tout succès", async () => {
	const { store, get, put, bucket, simulation } = fixture();
	const key = holdoutR2Key("BREAKOUT", namespace);
	const concurrent = new Uint8Array([0]);
	simulation.fetcher.mockImplementation(async (url, options) => {
		if (simulation.fetcher.mock.calls.length === 4) store.set(key, concurrent);
		return snapshot(url, options);
	});
	expect((await runR2Study("BREAKOUT", initial, bucket, simulation)).code).toBe(
		"FAILED",
	);
	expect(store.get(key)).toBe(concurrent);
	expect(get).toHaveBeenCalledTimes(2);
	expect(put).toHaveBeenCalledTimes(1);
});

it.each(["conflict", "uncertain", "absent"])(
	"V3 : PUT %s, une relecture décide sans réécriture",
	async (mode) => {
		const { store, get, put, bucket, simulation } = fixture();
		put.mockImplementationOnce(async (key, bytes) => {
			if (mode !== "absent") store.set(key, Uint8Array.from(bytes));
			if (mode === "conflict") return null;
			throw Error("UNKNOWN");
		});
		const result = await runR2Study("BREAKOUT", initial, bucket, simulation);
		expect(result.code).toBe(mode === "absent" ? "FAILED" : "COMPLETE");
		expect(get).toHaveBeenCalledTimes(2);
		expect(put).toHaveBeenCalledTimes(1);
		expect(simulation.fetcher).toHaveBeenCalledTimes(4);
	},
);

it("V3 : échec de lecture ou objet corrompu bloquant, pas de requête ni réparation", async () => {
	const { store, get, put, bucket, simulation } = fixture();
	get.mockRejectedValueOnce(Error("ARCHIVE_ABSENT"));
	expect((await runR2Study("BREAKOUT", initial, bucket, simulation)).code).toBe(
		"FAILED",
	);
	store.set(holdoutR2Key("BREAKOUT", namespace), new Uint8Array([1]));
	const failed = await runR2Study("BREAKOUT", initial, bucket, simulation);
	expect(failed.code).toBe("FAILED");
	expect(
		await runR2Study("BREAKOUT", failed.control, bucket, simulation),
	).toEqual(failed);
	expect(get).toHaveBeenCalledTimes(2);
	expect(put).not.toHaveBeenCalled();
	expect(simulation.fetcher).not.toHaveBeenCalled();
});

it("V2/V4 : préfixe réservé, impossible de faire passer une simulation pour une preuve", async () => {
	const { store, put, bucket, simulation } = fixture();
	const fetcher = vi.fn<typeof fetch>();
	vi.stubGlobal("fetch", fetcher);
	vi.spyOn(Date, "now").mockReturnValue(end);
	for (const invalid of ["", "../", "v1", `${namespace}/x`])
		expect(() => holdoutR2Key("BREAKOUT", invalid)).toThrow("NAMESPACE");
	expect((await runR2Study("BREAKOUT", initial, bucket, simulation)).code).toBe(
		"COMPLETE",
	);
	const key = holdoutR2Key("BREAKOUT");
	expect(key).toBe("v1/BREAKOUT.jsonl");
	store.set(key, store.get(holdoutR2Key("BREAKOUT", namespace))!);
	expect((await runR2Study("BREAKOUT", initial, bucket)).code).toBe("FAILED");
	expect(put).toHaveBeenCalledTimes(1);
	expect(fetcher).not.toHaveBeenCalled();
});
