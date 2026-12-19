import { DurableObject } from "cloudflare:workers";
import {
	type PaperHoldoutStudy,
	resolveCloudHoldoutTick,
} from "@dodash/models";
import { createHoldoutWake } from "./wake.js";

interface CollectEnv {
	ARCHIVE: R2Bucket;
	CONTROL: DurableObjectNamespace<HoldoutControlRoom>;
}
export class HoldoutControlRoom extends DurableObject<CollectEnv> {
	private readonly wake = createHoldoutWake(this.ctx.storage, this.env.ARCHIVE);
	async tick(study: PaperHoldoutStudy, scheduledTime: number) {
		if (
			!this.ctx.id.equals(this.env.CONTROL.idFromName(study)) ||
			resolveCloudHoldoutTick(scheduledTime, Date.now()) !== study
		)
			throw Error("INVALID");
		return this.wake(study);
	}
}
export default {
	async scheduled(event: ScheduledController, env: CollectEnv) {
		const scheduled = event.scheduledTime;
		const study = resolveCloudHoldoutTick(scheduled, Date.now());
		if (study === "SKIP") return;
		if (study === "INVALID") throw Error("INVALID");
		const result = await env.CONTROL.getByName(study).tick(study, scheduled);
		console.log(
			JSON.stringify({
				study,
				at: Date.now(),
				code: result.code,
				sha256: result.sha256,
			}),
		);
		if (result.code === "FAILED" || result.code === "EXPIRED")
			throw Error(result.code);
	},
};
