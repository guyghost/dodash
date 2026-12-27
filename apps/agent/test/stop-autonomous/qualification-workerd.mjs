import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { autonomousQualificationImage as image } from "@dodash/models";
import { probeQualificationImage } from "./linux.mjs";
import { qualificationBundle } from "./qualification-stage.mjs";

const tool = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = tool("miniflare");
async function local(path, script, serviceBindings, check) {
	const options = convertV4MiniflareOptions({
		workers: [
			{
				name: "qualification",
				modules: true,
				script,
				compatibilityDate: "2026-12-22",
				compatibilityFlags: ["nodejs_compat"],
				bindings: {
					VERSION: { id: randomUUID() },
					IMAGE: image,
					PROBE_AT: Date.UTC(2026, 11, 29, 1, 7),
				},
				durableObjects: {
					OWNER: { className: "AutonomousOwner", useSQLite: true },
				},
				serviceBindings,
				outboundService: () => {
					throw Error("UNSAFE");
				},
			},
		],
		durableObjectsPersist: path,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		return await check(mf);
	} finally {
		await mf.dispose();
	}
}
export async function checkQualificationDenial(path, script) {
	await local(path, script, {}, async (mf) => {
		for (const method of ["GET", "POST"])
			assert.equal(
				(await mf.dispatchFetch("http://local/start", { method })).status,
				403,
			);
		const worker = await mf.getWorker();
		await worker.scheduled({
			scheduledTime: Date.UTC(2025, 11, 29, 1, 7),
			cron: "7 1 29 12 *",
		});
		assert.deepEqual(await mf.listDurableObjectIds("AutonomousOwner"), []);
	});
}
export async function rehearseQualification(dir) {
	await checkQualificationDenial(
		join(dir, "denial"),
		await qualificationBundle(),
	);
	const script = await qualificationBundle(true);
	return probeQualificationImage(async (request) => {
		let gets = 0,
			posts = 0;
		const services = {
			COMPUTE: async (req) => {
				assert.equal(req.url, "http://engine/v1");
				if (req.method === "GET") {
					gets++;
					return new Response(null, { status: 403 });
				}
				assert.equal(req.method, "POST");
				const body = await req.text();
				assert.equal(JSON.parse(body).seq, ++posts);
				const res = await request(req.url, {
					body,
					method: req.method,
					signal: req.signal,
				});
				return new Response(res.body, {
					status: res.status,
					headers: res.headers,
				});
			},
		};
		return local(join(dir, "rehearsal"), script, services, async (mf) => {
			const result = await (await mf.dispatchFetch("http://local/test")).json();
			assert.deepEqual(
				{ ...result, gets, posts },
				{
					result: "RECORDED",
					duplicate: "DUPLICATE",
					calls: 2,
					phase: "ended",
					code: "RECORDED",
					seq: 8,
					sales: 1,
					generation: 5,
					gets: 1,
					posts: 8,
				},
			);
			assert.equal(
				(await mf.listDurableObjectIds("AutonomousOwner")).length,
				1,
			);
			return { ...result, gets, posts };
		});
	});
}
