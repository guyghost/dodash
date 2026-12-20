import { DurableObject } from "cloudflare:workers";
import { authorized } from "../paper-lab/access.js";
import { manifestFor, runEndurance } from "./run.js";

interface Env {
	VERSION: { id: string };
	LAB: DurableObjectNamespace<AbcEndurance>;
	LAB_ACCESS?: string;
}
export class AbcEndurance extends DurableObject<Env> {
	private busy = false;
	async verify() {
		const version = this.env.VERSION.id;
		if (this.busy || !this.ctx.id.equals(this.env.LAB.idFromName(version)))
			throw Error("BUSY");
		this.busy = true;
		try {
			// Only the preflight driver issues this short-lived credential after all gates pass.
			const expires = Number(this.env.LAB_ACCESS?.split(":")[0]);
			return await runEndurance(
				this.ctx.storage,
				manifestFor(version, expires, !!this.env.LAB_ACCESS),
				Date.now,
			);
		} finally {
			this.busy = false;
		}
	}
}
export default {
	async fetch(request: Request, env: Env) {
		if (!(await authorized(request, env.LAB_ACCESS, Date.now())))
			return new Response(null, { status: 403 });
		try {
			const output = await env.LAB.getByName(env.VERSION.id).verify();
			if (output.version !== env.VERSION.id) throw Error("VERSION");
			return Response.json(
				{ status: "SIMULATION_ONLY", ...output },
				{ headers: { "cache-control": "no-store" } },
			);
		} catch {
			return Response.json({ status: "VERIFICATION_FAILED" }, { status: 500 });
		}
	},
} satisfies ExportedHandler<Env>;
