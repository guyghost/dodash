import { DurableObject } from "cloudflare:workers";
import { authorized } from "./access.js";
import { calendars, verifySqlite } from "./probes.js";

interface LabEnv {
	LAB: DurableObjectNamespace<PaperLab>;
	VERSION: { id: string };
	LAB_ACCESS?: string;
}
export class PaperLab extends DurableObject<LabEnv> {
	verify() {
		return verifySqlite(this.ctx.storage);
	}
}
export default {
	async fetch(request: Request, env: LabEnv) {
		if (!(await authorized(request, env.LAB_ACCESS, Date.now())))
			return new Response(null, { status: 403 });
		try {
			const version = env.VERSION.id;
			const studies = await calendars();
			const sqlite = await env.LAB.getByName(version).verify();
			return Response.json(
				{ status: "SIMULATION_ONLY", version, studies, sqlite },
				{ headers: { "cache-control": "no-store" } },
			);
		} catch {
			return Response.json({ status: "VERIFICATION_FAILED" }, { status: 500 });
		}
	},
};
