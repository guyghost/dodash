import { execFileSync } from "node:child_process";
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
import type { Candle } from "@dodash/domain";
import {
	ABC_HOLDOUT,
	BREAKOUT_HOLDOUT,
	type PaperHoldoutStudy,
} from "@dodash/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureHoldout } from "../scripts/collect-breakout-holdout.js";
import { runLocalStudy } from "../scripts/holdout-local.js";
import { holdoutPlist, scheduleCommand } from "../scripts/holdout-schedule.js";

vi.mock("../scripts/parity-indicators.js", () => ({
	rollingIndicators: (bars: readonly Candle[]) =>
		bars.map(({ start }) => ({
			candleClosedAt: start,
			periodicReturns: { 1: 0, 5: 0, 20: 0 },
		})),
}));

const end = BREAKOUT_HOLDOUT.endAt;
const limit = end + 16 * 3_600_000;
let root: string, folder: string, breakout: string;
const fake: typeof fetch = async (_url, options) => {
	const {
		req: { coin: s, startTime },
	} = JSON.parse(String(options?.body));
	return Response.json(
		Array.from({ length: 4808 }, (_, n) => {
			const t = startTime + n * 300_000;
			return {
				s,
				t,
				T: t + 299_999,
				i: "5m",
				o: "5",
				h: "6",
				l: "4",
				c: "5",
				v: "100",
			};
		}),
	);
};
const fetcher = vi.fn(fake);
function run(
	study: PaperHoldoutStudy = "BREAKOUT",
	command: Parameters<typeof runLocalStudy>[1] = "TICK",
) {
	return runLocalStudy(study, command, { root, fetcher });
}
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "dodash-schedule-"));
	folder = join(root, ".dodash-holdout");
	breakout = join(root, "dodash-holdout-20270105");
	vi.spyOn(Date, "now").mockReturnValue(end);
	fetcher.mockReset();
});
afterEach(async () => {
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

describe("P1.6a — ordonnanceur local isolé", () => {
	it.each([
		["BREAKOUT", end, "dodash-holdout-20270105"],
		["ABC", ABC_HOLDOUT.endAt, "dodash-abc-20270122"],
	] as const)(
		"V1/V4 %s : borne UTC, capture, relecture, statut et répétition",
		async (study, close, name) => {
			vi.mocked(Date.now).mockReturnValue(close - 1);
			expect((await run(study)).code).toBe("WAITING");
			expect(fetcher).not.toHaveBeenCalled();
			vi.mocked(Date.now).mockReturnValue(close);
			const first = await run(study);
			expect(first).toMatchObject({
				study,
				at: close,
				code: "COMPLETE",
				control: {
					state: "COMPLETE",
					sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
				},
			});
			expect(await readdir(join(root, name))).toHaveLength(2);
			expect(await run(study, "STATUS")).toEqual(first);
			vi.mocked(Date.now).mockReturnValue(close + 86_400_000);
			expect((await run(study)).code).toBe("COMPLETE");
			expect(fetcher).toHaveBeenCalledTimes(4);
			expect(await readdir(folder)).toEqual([`${study}.json`]);
		},
	);
	it("V1 : conserve l’échec pour une horloge invalide jusqu’au RESET", async () => {
		vi.mocked(Date.now).mockReturnValue(Number.NaN);
		expect(await run()).toMatchObject({ code: "FAILED", at: null });
		vi.mocked(Date.now).mockReturnValue(end);
		expect((await run()).code).toBe("FAILED");
		expect((await run("BREAKOUT", "RESET")).code).toBe("WAITING");
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("V1 : contrôle chaque appel et n’empêche pas ABC après expiration", async () => {
		vi.mocked(Date.now).mockReturnValue(limit - 1);
		fetcher.mockImplementationOnce((...args) => {
			vi.mocked(Date.now).mockReturnValue(limit);
			return fake(...args);
		});
		expect((await run()).code).toBe("EXPIRED");
		expect(fetcher).toHaveBeenCalledTimes(1);
		vi.mocked(Date.now).mockReturnValue(ABC_HOLDOUT.endAt);
		expect((await run()).code).toBe("EXPIRED");
		expect((await run("ABC")).code).toBe("COMPLETE");
		expect(fetcher).toHaveBeenCalledTimes(5);
	});
	it("V2 : une capture manuelle tardive reste recevable après interruption ; verrou orphelin conservé", async () => {
		vi.mocked(Date.now).mockReturnValue(limit);
		expect((await run()).code).toBe("EXPIRED");
		const lock = join(folder, "BREAKOUT.lock");
		await mkdir(lock);
		await captureHoldout(breakout, fake);
		expect((await run()).code).toBe("BUSY");
		expect((await run("BREAKOUT", "STATUS")).code).toBe("BUSY");
		await rm(lock, { recursive: true });
		expect((await run()).code).toBe("COMPLETE");
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("V2 : réveil concurrent occupé et conflit avec une capture manuelle, sans nouvel essai", async () => {
		let concurrent: string | undefined;
		fetcher.mockImplementationOnce(async (...args) => {
			concurrent = (await run()).code;
			await captureHoldout(breakout, fake);
			return fake(...args);
		});
		expect((await run()).code).toBe("COMPLETE");
		expect(concurrent).toBe("BUSY");
		expect(fetcher).toHaveBeenCalledTimes(4);
	});
	it("V2/V3 : preuve altérée puis absente après RESET, empreinte conservée", async () => {
		const first = await run();
		if (!("control" in first)) throw new Error("CONTROL");
		const { sha256 } = first.control;
		await writeFile(join(breakout, "holdout-manifest.json"), "{}");
		expect((await run()).code).toBe("FAILED");
		await rm(breakout, { recursive: true });
		expect((await run()).code).toBe("FAILED");
		expect(await run("BREAKOUT", "RESET")).toMatchObject({
			code: "WAITING",
			control: { sha256 },
		});
		expect(await run()).toMatchObject({ code: "FAILED", control: { sha256 } });
		expect(fetcher).toHaveBeenCalledTimes(4);
	});
	it("V2 : refuse lien, dossier partiel et contrôle corrompu sans les réparer", async () => {
		const other = join(root, "other");
		await captureHoldout(other, fake);
		await symlink(other, breakout);
		vi.mocked(Date.now).mockReturnValue(end - 1);
		expect((await run()).code).toBe("WAITING");
		vi.mocked(Date.now).mockReturnValue(end);
		expect((await run()).code).toBe("FAILED");
		await rm(breakout);
		await mkdir(breakout);
		await run("BREAKOUT", "RESET");
		expect((await run()).code).toBe("FAILED");
		const file = join(folder, "BREAKOUT.json");
		await writeFile(file, "{}");
		expect((await run("BREAKOUT", "RESET")).code).toBe("FAILED");
		expect(await readFile(file, "utf8")).toBe("{}");
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("V3 : aucun retry immédiat ni transition sur le texte, STOP et RESET explicites", async () => {
		fetcher
			.mockRejectedValueOnce(new Error("EXISTS"))
			.mockResolvedValueOnce(Response.json([]))
			.mockResolvedValueOnce(new Response(null, { status: 503 }));
		for (let n = 1; n <= 3; n++) {
			expect((await run()).code).toBe("SOURCE_UNAVAILABLE");
			expect(fetcher).toHaveBeenCalledTimes(n);
		}
		expect((await run("BREAKOUT", "STOP")).code).toBe("HALTED");
		expect((await run()).code).toBe("HALTED");
		expect((await run("BREAKOUT", "RESET")).code).toBe("WAITING");
		expect((await run()).code).toBe("COMPLETE");
		expect(fetcher).toHaveBeenCalledTimes(7);
	});
	it("V3 : erreur disque avant capture et simulation hors dossier autorisé", async () => {
		await writeFile(folder, "not a directory");
		expect((await run()).code).toBe("FAILED");
		expect(
			(await runLocalStudy("ABC", "TICK", { root: tmpdir(), fetcher })).code,
		).toBe("FAILED");
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("V4 : plist sans shell, chemins absolus avec espaces et caractères XML, aucune date CLI", async () => {
		const xml = holdoutPlist(
			"/Program Files/bun",
			"/folder & <other>/job.ts",
			"/SWI Prolog/bin",
		);
		expect(xml).toContain("<string>/Program Files/bun</string>");
		expect(xml).toContain(
			"<string>/folder &amp; &lt;other&gt;/job.ts</string>",
		);
		expect(xml).toContain("<key>StartInterval</key><integer>300</integer>");
		expect(xml).toContain("<key>RunAtLoad</key><true/>");
		expect(xml).not.toMatch(/launchctl|\/bin\/sh/);
		if (process.platform === "darwin")
			execFileSync("/usr/bin/plutil", ["-lint", "-"], { input: xml });
		expect(() => holdoutPlist("bun", "/job.ts", "/bin")).toThrow("PATH");
		await expect(scheduleCommand(["tick", "2027-01-05"])).rejects.toThrow(
			"INPUT",
		);
	});
});
