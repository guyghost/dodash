import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { earlyDossier } from "./early-admission-fixture.mjs";
import { earlySyntheticServices } from "./early-egress-fixture.mjs";

const tool = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = tool("miniflare");
// No key material or fake reader in this local Worker. Intercept the actual
// global fetch via workerd's outboundService; no direct network fallback.
const entry = `
import {DurableObject} from 'cloudflare:workers';
import {resolvePaperStopAutonomous} from '@dodash/models';
import {createAutonomousMarket} from '../../scripts/paper-stop-autonomous-market.mjs';
import {createEarlyAdmission} from './early-admission.mjs';
import {earlyEgress} from './early-egress.mjs';
import {createEarlyJournal} from './early-journal.mjs';
export class Bench extends DurableObject {
 open(){const {pins,owner,at}=this.env.SETUP;return createEarlyAdmission({storage:this.ctx.storage,now:()=>at,pins,owner});}
 challenge(){return this.open().challenge();}
 async test(bytes){
  const binding=await this.open().admit(bytes);
  if(!binding)return 'BLOCKED';
  const {owner,at}=this.env.SETUP,storage=this.ctx.storage;
  let t=at;
  const now=()=>t;
  const journal=createEarlyJournal(storage,{binding,owner,now});
  const request=earlyEgress({binding,storage,now,projection:journal.projection,guard:()=>{journal.guard();}});
  const head=await journal.arm();
  t+=180000;await journal.renew(head,t+300000);
  t=binding.plan.firstDueAt;
  const event={type:'RESERVE',owner,revision:1,now:t};
  const group=resolvePaperStopAutonomous(journal.guard().state,event).inFlight;
  const market=createAutonomousMarket({startAt:binding.plan.startAt,now,request,reserve:g=>journal.reserveGroup([event],g),check:()=>true});
  try {await Promise.all(market.dispatch(group));return 'OK';}
  catch(e){return e.message==='RATE_LIMIT'?'RATE_LIMIT':'FAILED';}
  finally{market.close();await journal.veto({type:'STOP',now:t});}
 }
}
export default {fetch:()=>new Response(null,{status:403})};`;
it.each([false, true])(
	"V5: workerd intercepts only a confirmed anonymous reservation; no retry on consumed challenge or 429 (%s)",
	async (rateLimit) => {
		const { outputFiles } = await tool("esbuild").build({
			stdin: { contents: entry, resolveDir: import.meta.dirname },
			conditions: ["early"],
			format: "esm",
			target: "es2022",
			write: false,
			bundle: true,
			external: ["node:*", "cloudflare:workers"],
		});
		const { pins, owner, at, packet, plan } = await earlyDossier();
		const box = earlySyntheticServices({ startAt: plan.startAt, rateLimit });
		const path = await mkdtemp(join(tmpdir(), "early-egress-"));
		const options = convertV4MiniflareOptions({
			workers: [
				{
					name: "egress",
					script: outputFiles[0].text,
					modules: true,
					compatibilityDate: "2026-12-22",
					compatibilityFlags: ["nodejs_compat"],
					bindings: { SETUP: { pins, owner, at } },
					durableObjects: { OWNER: { className: "Bench", useSQLite: true } },
					outboundService: box.market,
				},
			],
			durableObjectsPersist: path,
		});
		const mf = new Miniflare({ ...options, resourcePersistencePath: path });
		try {
			const ns = await mf.getDurableObjectNamespace("OWNER");
			const stub = ns.get(ns.idFromName(owner));
			const bytes = await packet(await stub.challenge());
			expect(await stub.test(new Uint8Array())).toBe("BLOCKED");
			expect(box.summary().marketCalls).toBe(0);
			await box.service(new Request("http://local/start", { method: "POST" }));
			expect(await stub.test(bytes)).toBe(rateLimit ? "RATE_LIMIT" : "OK");
			const { marketCalls } = box.summary();
			expect(marketCalls).toBeGreaterThan(0);
			expect(marketCalls).toBeLessThanOrEqual(4);
			if (!rateLimit) expect(marketCalls).toBe(4);
			expect(await stub.test(bytes)).toBe("BLOCKED");
			expect(box.summary().marketCalls).toBe(marketCalls);
		} finally {
			await mf.dispose();
			await box.close();
			await rm(path, { recursive: true, force: true });
		}
	},
	30000,
);
