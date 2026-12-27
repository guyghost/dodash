import { DurableObject } from "cloudflare:workers";

// Only a private binding can inspect dormancy. No session constructor, start,
// alarm, command channel, economic or market dependencies in this build.
export class AutonomousOwner extends DurableObject {
	async inspectDormant() {
		return JSON.stringify({
			version: this.env.VERSION.id,
			image: this.env.IMAGE,
			alarm: await this.ctx.storage.getAlarm(),
			running: this.ctx.container?.running ?? null,
		});
	}
}
export default { fetch: () => new Response(null, { status: 403 }) };
