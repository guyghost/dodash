import { DurableObject } from "cloudflare:workers";
import { authorized } from "./access.js";
import { verifyEconomic } from "./economic.js";
import { verifyR2 } from "./holdout-probe.js";
import { calendars, verifySqlite } from "./probes.js";

interface LabEnv {
	ARCHIVE: R2Bucket;
	LAB: DurableObjectNamespace<PaperLab>;
	VERSION: { id: string };
	LAB_ACCESS?: string;
}
export class PaperLab extends DurableObject<LabEnv> {
	async verify() {
		const version = this.env.VERSION.id;
		if (!this.ctx.id.equals(this.env.LAB.idFromName(version)))
			throw Error("VERSION");
		const r2 = await verifyR2(this.env.ARCHIVE, version);
		return { r2, sqlite: verifySqlite(this.ctx.storage) };
	}
}
export default {
	async fetch(request: Request, env: LabEnv) {
		if (!(await authorized(request, env.LAB_ACCESS, Date.now())))
			return new Response(null, { status: 403 });
		try {
			const version = env.VERSION.id;
			const studies = await calendars();
			const economic = verifyEconomic();
			const { r2, sqlite } = await env.LAB.getByName(version).verify();
			return Response.json(
				{ status: "SIMULATION_ONLY", version, studies, sqlite, economic, r2 },
				{ headers: { "cache-control": "no-store" } },
			);
		} catch {
			return Response.json({ status: "VERIFICATION_FAILED" }, { status: 500 });
		}
	},
};
