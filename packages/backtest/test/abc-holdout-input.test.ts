import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Candle } from "@dodash/domain";
import {
	ABC_PROTOCOL,
	BREAKOUT_HOLDOUT,
	ABC_HOLDOUT as grid,
} from "@dodash/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	loadAbcHoldoutFixture,
	loadAbcHoldoutInput,
} from "../scripts/abc-holdout-input.js";
import { loadHoldoutInput } from "../scripts/breakout-holdout-input.js";
import { captureAbcHoldout } from "../scripts/collect-abc-holdout.js";

vi.mock("../scripts/parity-indicators.js", () => ({
	rollingIndicators: (bars: readonly Candle[]) =>
		bars.map(({ start }) => ({
			candleClosedAt: start,
			periodicReturns: { 1: 0, 5: 0, 20: 0 },
		})),
}));

const start = Date.UTC(2027, 0, 5, 7, 20);
const end = Date.UTC(2027, 0, 22);
function snapshot(s: string) {
	return Array.from({ length: 4808 }, (_, index) => {
		const t = start + index * 300_000;
		return {
			s,
			i: "5m",
			t,
			T: t + 299_999,
			o: "20",
			h: "21",
			l: "19",
			c: "20",
			v: "100",
		};
	});
}
const fetcher = vi.fn<typeof fetch>(async (url, options): Promise<Response> => {
	expect(url).toBe("https://api.hyperliquid.xyz/info");
	expect(options).toMatchObject({
		method: "POST",
		credentials: "omit",
		redirect: "error",
	});
	const coin = ["BTC", "ETH", "SOL", "XRP"][fetcher.mock.calls.length - 1]!;
	expect(JSON.parse(String(options?.body))).toEqual({
		type: "candleSnapshot",
		req: { coin, interval: "5m", startTime: start, endTime: end - 1 },
	});
	return Response.json(snapshot(coin));
});
const digest = (bytes: string) =>
	createHash("sha256").update(bytes).digest("hex");
const encode = (value: unknown) => `${JSON.stringify(value)}\n`;
let root: string, dir: string, data: string, manifest: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "abc-simulation-"));
	dir = join(root, "capture");
	data = join(dir, "abc-holdout-5m.json");
	manifest = join(dir, "abc-holdout-manifest.json");
	vi.spyOn(Date, "now").mockReturnValue(end);
	fetcher.mockClear();
});
afterEach(async () => {
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

describe("P1.6 / V1 — archive ABC indépendante", () => {
	it.each([
		[end - 1, "WAITING"],
		[Number.NaN, "INPUT"],
	] as const)("bloque avant tout accès à %s", async (now, code) => {
		vi.mocked(Date.now).mockReturnValue(now);
		const missing = join(dir, "absent");
		await expect(captureAbcHoldout(missing, fetcher)).rejects.toThrow(code);
		await expect(loadAbcHoldoutInput(missing)).rejects.toThrow(code);
		await expect(loadAbcHoldoutFixture(missing)).rejects.toThrow(code);
		expect(fetcher).not.toHaveBeenCalled();
		expect(await readdir(root)).toEqual([]);
	});
	it("prépare 200 + 4 608 par série après P1.1b sans écraser ni publier la simulation", async () => {
		expect(grid.archiveStart).toBe(start);
		expect(grid.archiveStart - BREAKOUT_HOLDOUT.endAt).toBe(440 * 60_000);
		const proof = await captureAbcHoldout(dir, fetcher);
		const bytes = await readFile(data, "utf8");
		expect(proof).toMatchObject({
			protocol: "P1.6-ABC-v1",
			parameters: ABC_PROTOCOL,
			grid,
			fetchedAt: end,
			sha256: digest(bytes),
			simulation: true,
		});
		expect(JSON.parse(bytes).simulation).toBe(true);
		await expect(captureAbcHoldout(dir, fetcher)).rejects.toThrow("EXISTS");
		expect(fetcher).toHaveBeenCalledTimes(4);
		expect(await readFile(manifest, "utf8")).toBe(encode(proof));
		expect(await readFile(data, "utf8")).toBe(bytes);
		await expect(loadHoldoutInput(dir)).rejects.toThrow("INPUT");
		await expect(loadAbcHoldoutInput(dir)).rejects.toThrow("INPUT");
		const run = await loadAbcHoldoutFixture(dir);
		expect(run.datasetHash).toBe(proof.sha256);
		expect(run.configHash).toBe(ABC_PROTOCOL.arms.A.configHash);
		expect(run.products).toEqual(["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"]);
		expect(run.warmup).toBe(200);
		for (const product of run.products) {
			const bars = run.candles[product]!;
			expect(bars).toHaveLength(4808);
			expect(bars[0]?.start).toBe(start);
			expect(bars[200]!.start + run.intervalMs).toBe(
				Date.UTC(2027, 0, 6, 0, 5),
			);
			expect(bars.at(-1)!.start + run.intervalMs).toBe(end);
		}
	});
	it.each(["trou", "doublon", "prix", "rétention"])(
		"ne crée aucun fichier en cas de %s",
		async (cause) => {
			const bars = snapshot("BTC");
			if (cause === "rétention") bars.pop();
			else if (cause === "prix") bars[1]!.h = "18";
			else bars[1] = bars[cause === "trou" ? 2 : 0]!;
			await expect(
				captureAbcHoldout(dir, async () => Response.json(bars)),
			).rejects.toThrow("INPUT");
			expect(await readdir(root)).toEqual([]);
		},
	);
	it("rejette date future, protocole étranger, paramètres modifiés et mélange de fichiers", async () => {
		vi.mocked(Date.now).mockReturnValue(end + 1);
		const proof = await captureAbcHoldout(dir, fetcher);
		vi.mocked(Date.now).mockReturnValue(end);
		await expect(loadAbcHoldoutFixture(dir)).rejects.toThrow("INPUT");
		vi.mocked(Date.now).mockReturnValue(end + 2);
		for (const change of [
			{ protocol: "P1.1b" },
			{ grid: BREAKOUT_HOLDOUT },
			{ parameters: { ...ABC_PROTOCOL, warmup: 199 } },
			{ configHashes: {} },
		]) {
			await writeFile(manifest, encode({ ...proof, ...change }));
			await expect(loadAbcHoldoutFixture(dir)).rejects.toThrow("INPUT");
		}
		await writeFile(manifest, encode(proof));
		await writeFile(join(dir, "holdout-5m.json"), "{}");
		await expect(loadAbcHoldoutFixture(dir)).rejects.toThrow("INPUT");
	});
	it("contrôle le SHA et revalide les bougies même après recalcul", async () => {
		const proof = await captureAbcHoldout(dir, fetcher);
		const altered = JSON.parse(await readFile(data, "utf8"));
		const last = altered.products["XRP-USD"][4807];
		last.v = "101";
		await writeFile(data, encode(altered));
		await expect(loadAbcHoldoutFixture(dir)).rejects.toThrow("INPUT");
		last.s = "BTC";
		const bytes = encode(altered);
		await writeFile(data, bytes);
		await writeFile(manifest, encode({ ...proof, sha256: digest(bytes) }));
		await expect(loadAbcHoldoutFixture(dir)).rejects.toThrow("INPUT");
	});
});
