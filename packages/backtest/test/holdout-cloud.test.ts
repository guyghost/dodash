import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Candle } from "@dodash/domain";
import { ABC_HOLDOUT, BREAKOUT_HOLDOUT } from "@dodash/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportHoldout } from "../scripts/export-holdout.js";
import {
	captureEnvelope,
	SourceUnavailable,
	verifyEnvelope,
} from "../scripts/holdout-cloud.js";
import { rollingIndicators } from "../scripts/parity-indicators.js";

vi.mock("../scripts/parity-indicators.js", () => ({
	rollingIndicators: vi.fn((bars: readonly Candle[]) =>
		bars.map(({ start }) => ({
			candleClosedAt: start,
			periodicReturns: { 1: 0, 5: 0, 20: 0 },
		})),
	),
}));

function response(options?: RequestInit) {
	const {
		req: { coin: s, startTime },
	} = JSON.parse(String(options?.body));
	return Response.json(
		Array.from({ length: 4808 }, (_, n) => {
			const t = startTime + n * 300_000;
			return {
				s,
				t,
				T: t + 299999,
				i: "5m",
				o: "5",
				h: "6",
				l: "4",
				c: "5",
				v: "10",
			};
		}),
	);
}
const dummy = vi.fn<typeof fetch>(async (_url, options) => response(options));
const guard = vi.fn<() => void>();
const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const hash = (value: string) =>
	createHash("sha256").update(value).digest("hex");
let root: string, source: string, out: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "holdout-cloud-dummy-"));
	source = join(root, "archive.jsonl");
	out = join(root, "export");
	vi.spyOn(Date, "now").mockReturnValue(ABC_HOLDOUT.endAt);
	// Aucun accès au réseau, y compris dans la branche de format opérationnel.
	vi.stubGlobal(
		"fetch",
		vi.fn<typeof fetch>(async (_url, options) => response(options)),
	);
	vi.clearAllMocks();
});
afterEach(async () => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

describe.each([
	["ABC", ABC_HOLDOUT, "abc-holdout", "P1.6-ABC-v1"],
	["BREAKOUT", BREAKOUT_HOLDOUT, "holdout", "P1.1b"],
] as const)("P1.6b / V2 %s", (study, grid, prefix, protocol) => {
	it("isole la simulation dans l’en-tête, les données et le manifeste et interdit l’export", async () => {
		const bytes = await captureEnvelope(study, dummy, guard, true);
		expect(guard).toHaveBeenCalledTimes(4);
		expect(dummy).toHaveBeenCalledTimes(4);
		expect(fetch).not.toHaveBeenCalled();
		const [header, data, proof] = Buffer.from(bytes).toString().split("\n");
		expect(JSON.parse(header!)).toEqual({
			version: 1,
			study,
			simulation: true,
		});
		expect(JSON.parse(data!).simulation).toBe(true);
		expect(JSON.parse(proof!).simulation).toBe(true);
		expect(verifyEnvelope(study, bytes, grid.endAt, true)).toBe(
			hash(`${data}\n`),
		);
		const relabelled = Buffer.from(
			`${line({ version: 1, study, simulation: false })}${data}\n${proof}\n`,
		);
		for (const invalid of [bytes, relabelled]) {
			await writeFile(source, invalid);
			await expect(exportHoldout(study, source, out)).rejects.toThrow("INPUT");
		}
		expect(await readdir(root)).toEqual(["archive.jsonl"]);
		expect(rollingIndicators).not.toHaveBeenCalled();
	});
	it("exporte les octets exacts du format réel, relit via le chargeur et n’écrase rien", async () => {
		vi.mocked(Date.now).mockReturnValue(grid.endAt + 1);
		const bytes = await captureEnvelope(study, fetch, guard, false);
		const [header, data, proof, tail] = Buffer.from(bytes)
			.toString()
			.split("\n");
		expect(tail).toBe("");
		expect(JSON.parse(header!)).toEqual({
			version: 1,
			study,
			simulation: false,
		});
		const raw = JSON.parse(data!);
		expect(Object.keys(raw)).toEqual(["fetchedAt", "products"]);
		expect(Object.keys(raw.products)).toEqual(grid.products);
		for (const id of grid.products) expect(raw.products[id]).toHaveLength(4808);
		const sha256 = hash(`${data}\n`);
		expect(JSON.parse(proof!)).toMatchObject({
			protocol,
			grid,
			sha256,
			file: `${prefix}-5m.json`,
		});
		expect(
			verifyEnvelope(study, new Uint8Array(bytes), grid.endAt + 1, false),
		).toBe(sha256);
		expect(rollingIndicators).not.toHaveBeenCalled();
		await writeFile(source, bytes);
		vi.mocked(Date.now).mockReturnValue(grid.endAt + 86_400_000);
		expect(await exportHoldout(study, source, out)).toBe(sha256);
		expect(rollingIndicators).toHaveBeenCalledTimes(4);
		await expect(exportHoldout(study, source, out)).rejects.toThrow("EXISTS");
		expect(await readFile(join(out, `${prefix}-5m.json`), "utf8")).toBe(
			`${data}\n`,
		);
		expect(await readFile(join(out, `${prefix}-manifest.json`), "utf8")).toBe(
			`${proof}\n`,
		);
		expect(fetch).toHaveBeenCalledTimes(4);
	});
});

it("V2 : refuse changement d’étude, version, date future, SHA, suffixe et grille même après recalcul", async () => {
	const now = ABC_HOLDOUT.endAt;
	vi.mocked(Date.now).mockReturnValue(now + 1);
	const bytes = await captureEnvelope("ABC", fetch, guard, false);
	expect(() => verifyEnvelope("ABC", bytes, now, false)).toThrow("INPUT");
	expect(() => verifyEnvelope("BREAKOUT", bytes, now + 1, false)).toThrow(
		"INPUT",
	);
	const [header, data, proof] = Buffer.from(bytes).toString().split("\n");
	const corrupt = JSON.parse(data!);
	corrupt.products["SOL-USD"][1] = corrupt.products["SOL-USD"][0];
	const changed = line(corrupt);
	for (const invalid of [
		`${header!.replace('"version":1', '"version":2')}\n${data}\n${proof}\n`,
		`${header}\n${data}\n${proof}\n\n`,
		`${header}\n${data}\n${line({ ...JSON.parse(proof!), sha256: "0".repeat(64) })}`,
		`${header}\n${changed}${line({ ...JSON.parse(proof!), sha256: hash(changed) })}`,
	])
		expect(() =>
			verifyEnvelope("ABC", Buffer.from(invalid), now + 1, false),
		).toThrow("INPUT");
});

it("V1 : refuse un transport croisé et contrôle chaque requête jusqu’à la limite exclue", async () => {
	await expect(captureEnvelope("ABC", dummy, guard, false)).rejects.toThrow(
		"INPUT",
	);
	await expect(captureEnvelope("ABC", fetch, guard, true)).rejects.toThrow(
		"INPUT",
	);
	vi.mocked(Date.now).mockReturnValue(ABC_HOLDOUT.endAt - 1);
	await expect(captureEnvelope("ABC", fetch, guard, false)).rejects.toThrow(
		"WAITING",
	);
	await expect(exportHoldout("ABC", source, out)).rejects.toThrow("WAITING");
	expect(fetch).not.toHaveBeenCalled();
	const limit = ABC_HOLDOUT.endAt + 16 * 3600_000;
	vi.mocked(Date.now).mockReturnValue(limit - 1);
	vi.mocked(fetch).mockImplementationOnce(async (_url, options) => {
		vi.mocked(Date.now).mockReturnValue(limit);
		return response(options);
	});
	await expect(captureEnvelope("ABC", fetch, guard, false)).rejects.toThrow(
		SourceUnavailable,
	);
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(guard).toHaveBeenCalledTimes(2);
});

it("V3 : classe les erreurs de source sans avaler un refus de la garde", async () => {
	for (const result of [
		new Response(null, { status: 503 }),
		Response.json([]),
		new Response("broken"),
	]) {
		await expect(
			captureEnvelope("ABC", async () => result, guard, true),
		).rejects.toThrow(SourceUnavailable);
	}
	await expect(
		captureEnvelope(
			"ABC",
			async () => {
				throw new Error("IO_FAILED");
			},
			guard,
			true,
		),
	).rejects.toThrow(SourceUnavailable);
	await expect(
		captureEnvelope(
			"ABC",
			dummy,
			() => {
				throw new Error("CONTROL");
			},
			true,
		),
	).rejects.toThrow("CONTROL");
	expect(dummy).not.toHaveBeenCalled();
});
