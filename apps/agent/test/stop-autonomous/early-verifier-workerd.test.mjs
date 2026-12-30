import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { earlyVerifierRoles } from "@dodash/models";
import { expect, it } from "vitest";
import { earlyVerifierSample } from "../../../../models/paper-stop-autonomous-verifier.fixture.ts";
import { canonical, encoder, roles } from "./early-admission-codec.mjs";
import {
	verifierProfile,
	verifierProfiles,
} from "./early-verifier-profiles.mjs";
import { verifierBundle } from "./early-verifier-stage.mjs";
import { compileAutonomousProfile } from "./stage.mjs";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("miniflare");

it("L3_SCOPE: only the nine non-human roles map to fixed, container-free modes", async () => {
	const services = [
		...roles.filter((r) => r !== "APPROVAL" && r !== "STOP"),
		"OBSERVER",
	];
	expect(services).toHaveLength(9);
	expect(earlyVerifierRoles).toEqual(services);
	expect(verifierProfiles.map((p) => p.role)).toEqual(services);
	expect(Object.isFrozen(verifierProfiles)).toBe(true);
	for (const role of services) {
		const mode = `verify-${role.toLowerCase().replace("_", "-")}`;
		const profile = verifierProfile(role);
		expect(profile).toEqual({ role, mode, name: `dodash-paper-${mode}` });
		expect(Object.isFrozen(profile)).toBe(true);
		for (const args of [
			["image"],
			[undefined, 123],
			[undefined, undefined, {}],
		])
			await expect(
				compileAutonomousProfile(null, mode, ...args),
			).rejects.toThrow("INVALID_PROFILE");
	}
	for (const role of [
		"APPROVAL",
		"STOP",
		"AUDITOR",
		"command",
		"",
		null,
		["WATCH"],
		"__proto__",
	])
		expect(() => verifierProfile(role)).toThrow("INVALID_PROFILE");
	for (const mode of [
		"verify-",
		"verify-command-other",
		"verify-approval",
		"verify-observer/..",
	])
		await expect(compileAutonomousProfile(null, mode)).rejects.toThrow(
			"INVALID_PROFILE",
		);
});

async function denyHttp(target) {
	for (const method of ["GET", "POST"]) {
		const response = await target.fetch("http://local/inspect", { method });
		expect(response.status).toBe(403);
		expect(await response.text()).toBe("");
	}
}

it("L2_RPC: all nine private entrypoints check only their own projection and never call out", async () => {
	let outbound = 0;
	const base = {
		modules: true,
		compatibilityDate: "2026-12-22",
		outboundService: () => {
			outbound++;
			throw Error("UNSAFE");
		},
	};
	const serviceBindings = {};
	const workers = [];
	const samples = new Map();
	for (const { role, name } of verifierProfiles) {
		workers.push({ ...base, name, script: await verifierBundle(role) });
		serviceBindings[role] = { name, entrypoint: "VerifierService" };
		samples.set(role, canonical(earlyVerifierSample(role)));
	}
	// Local-only caller. No deployed Worker is granted any of these bindings.
	const options = convertV4MiniflareOptions({
		workers: [
			...workers,
			{
				...base,
				name: "local-caller",
				script: "export default {};",
				serviceBindings,
			},
		],
	});
	const path = await mkdtemp(join(tmpdir(), "verify-roles-"));
	try {
		const mf = new Miniflare({ ...options, resourcePersistencePath: path });
		try {
			const bound = await mf.getBindings("local-caller");
			for (const { role, name } of verifierProfiles) {
				const service = bound[role];
				await denyHttp(await mf.getWorker(name));
				await denyHttp(service);
				for (const method of ["arm", "sign", "start", "stop", "alert"])
					await expect(async () => service[method]()).rejects.toThrow(
						/does not implement/,
					);
				const result = (status) => ({
					role,
					status,
					authorization: "NOT_AUTHORIZED",
				});
				for (const [other, text] of samples) {
					const status = other === role ? "CONSISTENT" : "BLOCKED";
					expect(await service.inspect(encoder.encode(text))).toEqual(
						result(status),
					);
				}
				const text = samples.get(role);
				for (const invalid of [
					encoder.encode(text.replace("{", `{"role":"${role}",`)),
					encoder.encode(
						text.replace('"run":', '"extra":"private-detail","run":'),
					),
					encoder.encode(`\ufeff${text}`),
					new Uint8Array(65537),
					new Uint8Array([0xff]),
				])
					expect(await service.inspect(invalid)).toEqual(result("BLOCKED"));
			}
			expect(outbound).toBe(0);
		} finally {
			await mf.dispose();
		}
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}, 60000);
