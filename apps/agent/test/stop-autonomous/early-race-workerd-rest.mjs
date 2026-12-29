// Reattach the actual inert profiles to the test's two existing namespaces.
import { createRequire } from "node:module";
import { expect } from "vitest";
import { x64Bundle } from "./x64-bundle.mjs";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");
export async function assertRaceRest(path, steps) {
	let outbound = 0;
	const base = {
		modules: true,
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		outboundService: () => {
			outbound++;
			throw Error("UNSAFE");
		},
	};
	const [control, owner] = await Promise.all(
		["x64-control-rest", "x64-rest"].map(x64Bundle),
	);
	const options = convertV4MiniflareOptions({
		workers: [
			{
				...base,
				name: "control",
				script: control,
				durableObjects: {
					CONTROL: { className: "EarlyControl", useSQLite: true },
				},
			},
			{
				...base,
				name: "owner",
				script: owner,
				bindings: { VERSION: { id: "rest" }, IMAGE: "offline" },
				durableObjects: {
					OWNER: { className: "AutonomousOwner", useSQLite: true },
				},
			},
		],
		durableObjectsPersist: path,
		unsafeInspectDurableObjects: true,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		for (const [worker, binding, role, name] of [
			["control", "CONTROL", "EarlyControl", "P2.1z10-v1-control"],
			["owner", "OWNER", "AutonomousOwner", "P2.1z10-v1-qualification"],
		]) {
			const ns = await mf.getDurableObjectNamespace(binding, worker);
			const id = ns.idFromName(name);
			expect(await mf.listDurableObjectIds(role, worker)).toEqual([
				id.toString(),
			]);
			const stub = ns.get(id);
			if (worker === "owner") {
				expect(JSON.parse(await stub.inspectDormant())).toEqual({
					alarm: null,
					running: null,
					version: "rest",
					image: "offline",
				});
				await expect(async () => stub.qualify()).rejects.toThrow(
					/does not implement/,
				);
			} else {
				expect((await stub.fetch("http://local/start")).status).toBe(403);
				await expect(async () => stub.start()).rejects.toThrow(
					/does not implement/,
				);
			}
			const db = await mf.unsafeGetDurableObjectStorage(worker, role, { name });
			if (worker === "owner")
				expect(
					await db.exec("SELECT phase,due,steps FROM early_owner"),
				).toEqual([{ phase: "FAILED", due: 0, steps }]);
			else
				expect(await db.exec("SELECT phase,due FROM early_control")).toEqual([
					{ phase: "FAILED", due: 0 },
				]);
		}
	} finally {
		await mf.dispose();
		expect(outbound).toBe(0);
	}
}
