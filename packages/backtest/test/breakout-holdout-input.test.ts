import { createHash } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Candle, createProductId } from "@dodash/domain";
import { BREAKOUT_CONFIGS, BREAKOUT_HOLDOUT as grid } from "@dodash/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	loadHoldoutInput,
	validateSnapshot,
} from "../scripts/breakout-holdout-input.js";
import { captureHoldout } from "../scripts/collect-breakout-holdout.js";
import { loadParityInput } from "../scripts/parity-input.js";

// Le test V1 isole la préparation ; les indicateurs Prolog ont leurs propres témoins.
vi.mock("../scripts/parity-indicators.js", () => ({
	rollingIndicators: (bars: readonly Candle[]) =>
		bars.map(({ start }) => ({
			candleClosedAt: start,
			periodicReturns: { 1: 0, 5: 0, 20: 0 },
		})),
}));

function snapshot(s: string) {
	return Array.from({ length: 4808 }, (_, index) => {
		const t = Date.UTC(2026, 11, 19, 7, 20) + index * 300_000;
		return {
			s,
			t,
			T: t + 299_999,
			i: "5m",
			o: "100",
			h: "101",
			l: "99",
			c: "100.5",
			v: "10",
		};
	});
}

const fakeFetch = vi.fn<typeof fetch>(
	async (url, options): Promise<Response> => {
		expect(url).toBe("https://api.hyperliquid.xyz/info");
		expect(options).toMatchObject({
			method: "POST",
			credentials: "omit",
			redirect: "error",
		});
		const request = JSON.parse(String(options?.body));
		const coin = ["BTC", "ETH", "SOL", "XRP"][
			(fakeFetch.mock.calls.length - 1) % 4
		];
		expect(request).toEqual({
			type: "candleSnapshot",
			req: {
				coin,
				interval: "5m",
				startTime: Date.UTC(2026, 11, 19, 7, 20),
				endTime: Date.UTC(2027, 0, 5) - 1,
			},
		});
		return Response.json(snapshot(coin!));
	},
);

let root: string;
let dir: string;
let data: string;
let manifest: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "holdout-"));
	dir = join(root, "capture");
	data = join(dir, "holdout-5m.json");
	manifest = join(dir, "holdout-manifest.json");
	vi.spyOn(Date, "now").mockReturnValue(grid.endAt);
	fakeFetch.mockClear();
});
afterEach(async () => {
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

describe("P1.1b / V1 — collecte manuelle et préparation prospective", () => {
	it("refuse la capture et la lecture avant la clôture UTC, sans effet", async () => {
		vi.mocked(Date.now).mockReturnValue(Date.UTC(2027, 0, 5) - 1);
		await expect(captureHoldout(dir, fakeFetch)).rejects.toThrow("WAITING");
		await expect(loadHoldoutInput(dir)).rejects.toThrow("WAITING");
		expect(fakeFetch).not.toHaveBeenCalled();
		expect(await readdir(root)).toEqual([]);
	});
	it("prépare 200 + 4 608 par actif, sans cache partagé ni ordre d’échauffement", async () => {
		const historic = await loadParityInput("PORTFOLIO");
		const proof = await captureHoldout(dir, fakeFetch);
		expect(fakeFetch).toHaveBeenCalledTimes(4);
		expect(proof.sha256).toBe(
			createHash("sha256")
				.update(await readFile(data))
				.digest("hex"),
		);
		vi.mocked(Date.now).mockReturnValue(grid.endAt + 86_400_000);
		const run = await loadHoldoutInput(dir);
		expect(run.configHash).toBe(BREAKOUT_CONFIGS.A0_5M_LIVE);
		expect(run.configHash).toBe(historic.configHash);
		expect(run.datasetHash).toBe(proof.sha256);
		expect(run.datasetHash).not.toBe(historic.datasetHash);
		expect(run.scope).toBe("PORTFOLIO");
		expect(run.products).toEqual(["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"]);
		expect(run.warmup).toBe(200);
		for (const id of run.products) {
			const bars = run.candles[id]!;
			expect(bars).toHaveLength(4808);
			expect(bars[200]?.start).toBe(Date.UTC(2026, 11, 20));
			expect(bars.at(-1)?.start).toBe(Date.UTC(2027, 0, 4, 23, 55));
			expect(run.snapshots[id]?.[198]).toBeNull();
			expect(run.snapshots[id]?.[199]?.candleClosedAt).toBe(bars[199]!.start);
			const product = createProductId(id);
			if (!product.ok) throw new Error("INPUT");
			const signals = run.strategies.evaluateAll({
				productId: product.value,
				candles: bars.slice(0, 200),
				indicators: run.snapshots[id]![199]!,
				previousIndicators: null,
			});
			expect(signals.ok && signals.value.map((s) => s.reasonCode)).toEqual(
				Array(3).fill("WARMUP_GATE"),
			);
		}
		expect(run.leaderIndicatorsByStart[grid.startAt]).toBe(
			run.snapshots["BTC-USD"]![200],
		);
		expect((await loadParityInput("PORTFOLIO")).snapshots).toBe(
			historic.snapshots,
		);
	});
	it("ne compense pas une rétention dépassée par un déplacement de la grille", async () => {
		vi.mocked(Date.now).mockReturnValue(grid.endAt + 17 * 3_600_000);
		await expect(
			captureHoldout(dir, async () => Response.json(snapshot("BTC").slice(12))),
		).rejects.toThrow("INPUT");
		expect(await readdir(root)).toEqual([]);
	});
	it.each([
		["doublon", { t: grid.archiveStart, T: grid.archiveStart + 299999 }],
		["trou", { t: grid.archiveStart + 600000, T: grid.archiveStart + 899999 }],
		["symbol", { s: "SOL" }],
		["intervalle", { i: "1h" }],
		["clôture", { T: grid.endAt }],
		["prix", { h: "98" }],
		["volume", { v: "" }],
		["non fini", { o: "Infinity" }],
		["type", { c: true }],
	] as const)("refuse %s même à longueur correcte", (_, mutation) => {
		const bars = snapshot("BTC");
		Object.assign(bars[1]!, mutation);
		expect(() => validateSnapshot("BTC-USD", bars)).toThrow("INPUT");
	});
	it("protège les archives existantes, y compris via un lien vers P0", async () => {
		await mkdir(dir);
		const old = join(root, "evidence-paper-optimization-2026-12-15");
		await mkdir(old);
		await symlink(old, join(root, "alias"));
		await expect(captureHoldout(dir, fakeFetch)).rejects.toThrow("EXISTS");
		await expect(
			captureHoldout(join(root, "alias", "new"), fakeFetch),
		).rejects.toThrow("INPUT");
		expect(fakeFetch).not.toHaveBeenCalled();
	});
	it("rejette date future, contrôle incompatible, empreinte altérée et fichier parasite", async () => {
		vi.mocked(Date.now).mockReturnValue(grid.endAt + 1);
		const proof = await captureHoldout(dir, fakeFetch);
		vi.mocked(Date.now).mockReturnValue(grid.endAt);
		await expect(loadHoldoutInput(dir)).rejects.toThrow("INPUT");
		vi.mocked(Date.now).mockReturnValue(grid.endAt + 2);
		for (const changed of [
			{ configHashes: {} },
			{ grid: { ...grid, count: 4607 } },
			{ sha256: "0".repeat(64) },
		]) {
			await writeFile(
				manifest,
				`${JSON.stringify({ ...proof, ...changed })}\n`,
			);
			await expect(loadHoldoutInput(dir)).rejects.toThrow("INPUT");
		}
		await writeFile(manifest, `${JSON.stringify(proof)}\n`);
		await writeFile(join(dir, "candles-5m.json"), "{}");
		await expect(loadHoldoutInput(dir)).rejects.toThrow("INPUT");
	});
	it("revalide la série même si l’empreinte d’une archive contaminée a été recalculée", async () => {
		const proof = await captureHoldout(dir, fakeFetch);
		const altered = JSON.parse(await readFile(data, "utf8"));
		altered.products["XRP-USD"][4807].s = "ETH";
		const bytes = `${JSON.stringify(altered)}\n`;
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		await writeFile(data, bytes);
		await writeFile(manifest, `${JSON.stringify({ ...proof, sha256 })}\n`);
		await expect(loadHoldoutInput(dir)).rejects.toThrow("INPUT");
	});
});
