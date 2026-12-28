import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	autonomousQualificationImage,
	autonomousSharedProbeOwner,
} from "@dodash/models";
import { expect, it } from "vitest";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { sharedBundle } from "./shared-stage.mjs";
import { sharedProbeReport } from "./shared-worker.mjs";
import { workerBytes } from "./workerd.mjs";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");
const start = Date.UTC(2026, 11, 29),
	probeAt = start + 4200000,
	slot = probeAt + 60000,
	version = randomUUID();
const fake = autonomousRequest(
	start,
	() => slot,
	() => ({ quantity: 2, stop: 120 }),
);
async function local(script, outboundService, run) {
	const path = await mkdtemp(join(tmpdir(), "shared-workerd-"));
	const options = convertV4MiniflareOptions({
		workers: [
			{
				name: "shared",
				modules: true,
				script,
				compatibilityDate: "2026-12-22",
				compatibilityFlags: ["nodejs_compat"],
				bindings: {
					VERSION: { id: version },
					IMAGE: autonomousQualificationImage,
					PROBE_AT: probeAt,
				},
				durableObjects: {
					OWNER: { className: "AutonomousOwner", useSQLite: true },
				},
				outboundService,
			},
		],
		durableObjectsPersist: path,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		return await run(mf);
	} finally {
		await mf.dispose();
		await rm(path, { recursive: true, force: true });
	}
}
it("V3: deployed entry bundle denies HTTP and an unrelated Cron without creating an object or fetching", async () => {
	let calls = 0;
	await local(
		await sharedBundle(),
		() => {
			calls++;
			return new Response(null, { status: 403 });
		},
		async (mf) => {
			for (const method of ["GET", "POST"])
				expect(
					(await mf.dispatchFetch("http://local/start", { method })).status,
				).toBe(403);
			await (await mf.getWorker()).scheduled({
				scheduledTime: probeAt - 86400000,
				cron: "10 1 29 12 *",
			});
			expect(await mf.listDurableObjectIds("AutonomousOwner")).toEqual([]);
		},
	);
	expect(calls).toBe(0);
}, 30000);
it.each(["RECORDED", "RATE_LIMIT", "INVALID_SOURCE", "INCOMPLETE"])(
	"V3: intercepted workerd fetch, SQLite and RPC give %s with no second claim",
	async (code) => {
		const calls = [];
		await local(
			await workerBytes("shared-workerd-fixture"),
			async (req) => {
				const body = await req.text(),
					q = JSON.parse(body);
				calls.push({
					url: req.url,
					method: req.method,
					auth: req.headers.get("authorization"),
					cookie: req.headers.get("cookie"),
					q,
				});
				if (code === "RATE_LIMIT") return new Response(null, { status: 429 });
				if (code === "INCOMPLETE")
					return new Response(null, {
						status: 302,
						headers: { location: "https://redirect.invalid/" },
					});
				const res = await fake(req.url, {
					method: req.method,
					body,
					credentials: "omit",
					redirect: "error",
				});
				if (code === "INVALID_SOURCE" && q.type === "l2Book")
					return Response.json({
						...(await new Response(res.body).json()),
						time: slot - 2001,
					});
				return new Response(res.body);
			},
			async (mf) => {
				const trigger = async () =>
					await (await mf.dispatchFetch("http://local/test")).json();
				expect(await trigger()).toEqual({ code });
				const count = calls.length;
				expect(await trigger()).toEqual({ code: "DUPLICATE" });
				expect(calls.length).toBe(count);
				const ns = await mf.getDurableObjectNamespace("OWNER");
				const obj = ns.get(ns.idFromName(autonomousSharedProbeOwner));
				const report = sharedProbeReport(await obj.projection(), {
					probeAt,
					scheduledTime: probeAt + 38000,
					version,
				});
				expect(report.code).toBe(code);
				expect(await mf.listDurableObjectIds("AutonomousOwner")).toHaveLength(
					1,
				);
			},
		);
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.length).toBeLessThanOrEqual(8);
		for (const c of calls)
			expect(c).toMatchObject({
				url: "https://api.hyperliquid.xyz/info",
				method: "POST",
				auth: null,
				cookie: null,
			});
		if (code === "RECORDED") {
			const coins = ["BTC", "ETH", "SOL", "XRP"];
			// The intercept sees completion of request body reads, not dispatch order.
			expect(calls).toHaveLength(8);
			expect(calls.map((c) => c.q)).toEqual(
				expect.arrayContaining([
					...coins.map((coin) => ({ type: "l2Book", coin })),
					...coins.map((coin) => ({
						type: "candleSnapshot",
						req: {
							coin,
							interval: "5m",
							startTime: probeAt - 600000,
							endTime: probeAt - 1,
						},
					})),
				]),
			);
		}
	},
	30000,
);
