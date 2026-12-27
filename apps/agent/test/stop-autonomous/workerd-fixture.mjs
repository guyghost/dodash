// Local workerd only, never a deployment entrypoint. Service bindings are
// injected by the offline runner, with all ambient outbound requests rejected.
import { DurableObject } from "cloudflare:workers";
import { STOP_DAY } from "@dodash/models";
import {
	digest,
	simulationPlan,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createEngineClient } from "./engine.mjs";
import { rehearsal } from "./fixture.mjs";

export class Bench extends DurableObject {
	async alarm() {
		await this.ctx.storage.deleteAlarm();
	}
	async probe() {
		const storage = this.ctx.storage;
		const plan = simulationPlan("DAY");
		let destroys = 0,
			calls = 0;
		const engine = createEngineClient({
			owner: "sim-owner",
			run: plan.run,
			generation: 1,
			manifestHash: digest(plan),
			request: (url, init) => this.env.COMPUTE.fetch(url, init),
			destroy: async () => {
				destroys++;
			},
		});
		const { journal, advance, runtime } = await rehearsal(
			storage,
			engine,
			() => (_url, init) => {
				calls++;
				return this.env.MARKET.fetch("http://fixture/", init);
			},
		);
		const { control } = runtime;
		const at = STOP_DAY.firstDueAt;
		await advance(at - 1000);
		const first = await runtime.firstSlice();
		const duplicate = await runtime.firstSlice();
		const early = await runtime.alarm();
		await advance(at);
		const next = await runtime.alarm();
		const before = journal.snapshot();
		const fragmented = storage.sql
			.exec("SELECT max(parts) AS count FROM aj_log")
			.one().count;
		const alarm = await storage.getAlarm();
		const stop = await control.stop();
		const after = journal.snapshot();
		return JSON.stringify({
			first,
			duplicate,
			early,
			next,
			calls,
			destroys,
			stop,
			fragmented,
			armed: alarm === at + 60000,
			cleared: (await storage.getAlarm()) === null,
			revision: before.head.state.revision,
			confirmed: before.head.seq === before.acks.length,
			unchanged: after.head.state.bookHash === before.head.state.bookHash,
			code: after.head.state.code,
			bookHash: before.head.state.bookHash,
		});
	}
}
export default { fetch: () => new Response(null, { status: 403 }) };
