import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { earlyDossier } from "./early-admission-fixture.mjs";

const tool = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = tool("miniflare");
const { build } = tool("esbuild");
// Only the host fixture can sign. No admission packet can supply worker pins.
const entry = `
import {DurableObject} from 'cloudflare:workers';
import {createEarlyAdmission,isEarlyBinding,consumeEarlyGenesis} from './early-admission.mjs';
export class Bench extends DurableObject {
 open(){const {pins,owner,at}=this.env.SETUP;return createEarlyAdmission({storage:this.ctx.storage,now:()=>at,pins,owner});}
 async challenge(){return this.open().challenge();}
 async admit(bytes){const b=await this.open().admit(bytes); return isEarlyBinding(b,this.ctx.storage) && consumeEarlyGenesis(b,this.ctx.storage);}
 async restored(){const b=await this.open().restore(); return isEarlyBinding(b,this.ctx.storage) && !consumeEarlyGenesis(b,this.ctx.storage);}
}
export default {fetch:()=>new Response(null,{status:403})};`;

it("V2: workerd without Node compatibility verifies host bytes once across restarts; no HTTP or outbound path", async () => {
	const { outputFiles } = await build({
		stdin: { contents: entry, resolveDir: import.meta.dirname },
		format: "esm",
		target: "es2022",
		bundle: true,
		external: ["cloudflare:workers"],
		write: false,
	});
	const script = outputFiles[0].text;
	expect(script).not.toMatch(
		/node:crypto|subtle\.sign\(|subtle\.generateKey\(|early-admission-fixture/,
	);
	const { pins, at, owner, packet } = await earlyDossier();
	const path = await mkdtemp(join(tmpdir(), "early-admission-"));
	let calls = 0;
	async function using(time, work) {
		const options = convertV4MiniflareOptions({
			workers: [
				{
					name: "early-admission",
					modules: true,
					script,
					compatibilityDate: "2026-12-22",
					bindings: { SETUP: { pins, owner, at: time } },
					durableObjects: { OWNER: { className: "Bench", useSQLite: true } },
					outboundService: () => {
						calls++;
						throw Error("UNSAFE");
					},
				},
			],
			durableObjectsPersist: path,
		});
		const mf = new Miniflare({ ...options, resourcePersistencePath: path });
		try {
			expect(
				(await mf.dispatchFetch("http://local/admit", { method: "POST" }))
					.status,
			).toBe(403);
			const ns = await mf.getDurableObjectNamespace("OWNER");
			return await work(ns.get(ns.idFromName(owner)));
		} finally {
			await mf.dispose();
		}
	}
	try {
		const challenge = await using(at, (o) => o.challenge());
		expect(challenge).toMatch(/^[a-f0-9]{64}$/);
		const bytes = await packet(challenge);
		await using(at, async (o) => {
			expect(await o.challenge()).toBe(challenge);
			expect(
				await o.admit(await packet(challenge, undefined, "P2.1z-v1")),
			).toBe(false);
			expect(await o.admit(bytes)).toBe(true);
		});
		await using(at + 600000, async (o) => {
			expect(await o.restored()).toBe(true);
			expect(await o.admit(bytes)).toBe(false);
			expect(await o.challenge()).toBeNull();
		});
		expect(calls).toBe(0);
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}, 30000);
