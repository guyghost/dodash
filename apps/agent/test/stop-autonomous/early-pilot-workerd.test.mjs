import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { earlyAuthorityFixture } from "./early-authority-fixture.mjs";

const tool = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = tool("miniflare");
// Synthetic ports only in this test. Move workerd's actual durable alarms well
// into the future and deliver the selected ordinal using a virtual UTC clock.
const entry = `
import {DurableObject} from 'cloudflare:workers';
import {earlyPilotOwner,defaultPilotPorts} from './early-pilot.mjs';
class Delegate { constructor(ctx,env){this.ctx=ctx;this.env=env;} }
export class Bench extends DurableObject {
 constructor(ctx,env){
 super(ctx,env);this.time=env.SETUP.at;
 const offset=1000000000000;
 const db=ctx.storage;
 this.storage={sql:db.sql,sync:()=>db.sync(),transactionSync:fn=>db.transactionSync(fn),
 setAlarm:at=>db.setAlarm(at+offset),deleteAlarm:()=>db.deleteAlarm(),async getAlarm(){const a=await db.getAlarm();return a===null?null:a-offset;}};
 this.container={running:false,images:{base:env.IMAGE},start(opts){if(this.running||opts.enableInternet||opts.instance!=='standard-4')throw Error('INVALID');this.running=true;},async destroy(){this.running=false;},async setInactivityTimeout(){},getTcpPort(){return {fetch:async()=>new Response(null,{status:403})};}};
 this.make();
 }
 make(){const env=this.env;
 const Pilot=earlyPilotOwner(Delegate,{pins:env.SETUP.pins,now:()=>this.time,ports:(ctx,env,guard)=>({...defaultPilotPorts(ctx,env,guard),alert:async({pulse,id,status})=>{if(!["HEALTHY","WAITING"].includes(status))throw Error("INVALID");return {pulse,id,receipt:crypto.randomUUID()};},waitUntil:async at=>{this.time=at;}})});
 this.pilot=new Pilot({storage:this.storage,id:this.ctx.id,container:this.container},env);
 }
 observe(){if(this.ctx.id.toString()!==this.env.OWNER.idFromName('P2.1z10-v1-qualification').toString())throw Error('INVALID');return {status:'STOPPED',confirmed:true};}
 challenge(bytes){return this.pilot.challenge(bytes,this.env.SETUP.controlVersion);}
 alarm(){return this.pilot.alarm();}
 async drive(bytes){
 const control=this.env.SETUP.controlVersion;
 const armed=await this.pilot.arm(bytes,control);
 if(armed.status!=='RUNNING')return armed;
 for(let i=0;i<10;i++){
 const at=await this.storage.getAlarm();if(at===null)break;
 while(this.time+20000<at){this.time+=20000;const pulse=crypto.randomUUID();const ack=await this.pilot.pulse({pulse},control);if(ack.pulse!==pulse)return {status:'NO_ACK'};
 const row=this.storage.sql.exec('SELECT at,id,receipt FROM early_pulse WHERE pulse=?',pulse).one();
 if(row.at!==this.time||row.id!==ack.id||row.receipt!==ack.receipt||new Set([ack.pulse,ack.id,ack.receipt]).size!==3||Object.keys(ack).length!==3)return {status:'MISMATCH'};}
 this.time=at;
 if(i===1)this.make();
 await this.storage.deleteAlarm();await this.pilot.alarm();
 }
 const {code}=this.storage.sql.exec('SELECT code FROM release_veto').one();
 return {code,status:(await this.pilot.observe(control)).status,alarm:await this.storage.getAlarm(),active:this.container.running};
 }
}
export default {fetch:()=>new Response(null,{status:403})};`;
it("V5/V6: workerd consumes the signed challenge, transfers on a delivered wake and closes after an intercepted 429", async () => {
	const { outputFiles } = await tool("esbuild").build({
		stdin: { contents: entry, resolveDir: import.meta.dirname },
		conditions: ["early"],
		format: "esm",
		target: "es2022",
		write: false,
		bundle: true,
		external: ["node:*", "cloudflare:workers"],
	});
	const {
		pins,
		workerVersion,
		controlVersion,
		image,
		at,
		qualification,
		response,
	} = await earlyAuthorityFixture();
	const path = await mkdtemp(join(tmpdir(), "pilot-workerd-"));
	let intercepted = 0;
	const options = convertV4MiniflareOptions({
		workers: [
			{
				name: "pilot",
				script: outputFiles[0].text,
				modules: true,
				compatibilityDate: "2026-12-22",
				compatibilityFlags: ["nodejs_compat"],
				bindings: {
					VERSION: { id: workerVersion },
					IMAGE: image,
					SETUP: { pins, controlVersion, at },
				},
				durableObjects: { OWNER: { className: "Bench", useSQLite: true } },
				outboundService: () => {
					intercepted++;
					return new Response(null, { status: 429 });
				},
			},
		],
		durableObjectsPersist: path,
	});
	const mf = new Miniflare({ ...options, resourcePersistencePath: path });
	try {
		const ns = await mf.getDurableObjectNamespace("OWNER");
		const obj = ns.get(ns.idFromName("P2.1z10-v1-pilot"));
		const grant = await obj.challenge(qualification);
		expect(grant.status).toBe("CHALLENGED");
		expect(intercepted).toBe(0);
		const outcome = await obj.drive(await response(grant.challenge));
		expect({
			status: outcome.status,
			code: outcome.code,
			alarm: outcome.alarm,
			active: outcome.active,
		}).toEqual({
			status: "STOPPED",
			code: "RATE_LIMIT",
			alarm: null,
			active: false,
		});
		expect(intercepted).toBeGreaterThan(0);
		expect(intercepted).toBeLessThanOrEqual(4);
	} finally {
		await mf.dispose();
		await rm(path, { recursive: true, force: true });
	}
}, 30000);
