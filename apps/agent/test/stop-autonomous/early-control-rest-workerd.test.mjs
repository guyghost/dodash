import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");
const name = "dodash-paper-autonomous-control";
async function denied(target) {
	for (const method of ["GET", "POST"]) {
		const response = await target.fetch("http://local/start", { method });
		expect(response.status).toBe(403);
		expect(await response.text()).toBe("");
	}
}
async function absent(target, methods) {
	for (const method of methods)
		await expect(async () => target[method]()).rejects.toThrow(
			/does not implement/,
		);
}
it("I2: unbundled standby rejects private RPC and HTTP, discards Cron and preserves both namespaces", async () => {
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
	const script = await readFile(
		new URL("./early-control-rest.mjs", import.meta.url),
		"utf8",
	);
	const path = await mkdtemp(join(tmpdir(), "early-control-rest-"));
	const options = convertV4MiniflareOptions({
		durableObjectsPersist: path,
		workers: [
			{
				...base,
				name,
				script,
				durableObjects: {
					CONTROL: { className: "EarlyControl", useSQLite: true },
					SUPERVISOR: { className: "EarlySupervisor", useSQLite: true },
				},
			},
			{
				...base,
				name: "caller",
				script: "export default {};",
				serviceBindings: { PRIVATE: { name, entrypoint: "ControlService" } },
			},
		],
	});
	const files = [];
	try {
		const mf = new Miniflare({ ...options, resourcePersistencePath: path });
		try {
			const worker = await mf.getWorker(name);
			const { PRIVATE } = await mf.getBindings("caller");
			for (const target of [worker, PRIVATE]) {
				await denied(target);
				await absent(target, [
					"start",
					"stop",
					"inspect",
					"supervisorInspect",
					"supervisorStop",
					"alert",
				]);
			}
			const result = await worker.scheduled({
				scheduledTime: Date.UTC(2026, 11, 29, 1, 2),
				cron: "2 1 29 12 *",
			});
			expect(result).toMatchObject({ noRetry: true, outcome: "ok" });
			for (const [role, klass, id] of [
				["CONTROL", "EarlyControl", "P2.1z10-v1-control"],
				["SUPERVISOR", "EarlySupervisor", "P2.1z10a-supervisor"],
			]) {
				expect(await mf.listDurableObjectIds(klass)).toEqual([]);
				const ns = await mf.getDurableObjectNamespace(role, name);
				const key = ns.idFromName(id);
				const stub = ns.get(key);
				await denied(stub);
				await absent(stub, ["launch", "start", "stop", "inspect", "alert"]);
				expect(await mf.listDurableObjectIds(klass)).toEqual([key.toString()]);
				files.push(join(path, "do", `${name}-${klass}`, `${key}.sqlite`));
			}
			expect(outbound).toBe(0);
		} finally {
			await mf.dispose();
		}
		for (const file of files) {
			const db = new DatabaseSync(file, { readOnly: true });
			try {
				expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
			} finally {
				db.close();
			}
		}
	} finally {
		await rm(path, { recursive: true, force: true });
	}
});
