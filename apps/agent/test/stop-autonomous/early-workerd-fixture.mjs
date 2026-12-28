// Local binding only. The real scheduler, SQL gates, alarm and native clients
// run in workerd. Only container orchestration is bridged to a host service.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyContainer } from "./early-container.mjs";
import { earlyEndpoint } from "./early-engine-wire.mjs";
import { earlyOwner } from "./early-worker.mjs";
import { check } from "./wire.mjs";

function ports(ctx, env, beforeCall) {
	const action = async (path) => {
		const res = await env.COMPUTE.fetch(`http://local/${path}`, {
			method: "POST",
		});
		check(res.status === 204);
	};
	const container = {
		running: false,
		images: { base: env.IMAGE },
		start(options) {
			check(
				!this.running &&
					options.image === env.IMAGE &&
					options.enableInternet === false &&
					options.instance === "standard-2",
			);
			this.running = true;
		},
		async setInactivityTimeout(ms) {
			check(ms === 660000);
			await action("start");
		},
		async destroy() {
			check(this.running);
			await action("stop");
			this.running = false;
		},
		getTcpPort(port) {
			check(port === 8080 && this.running);
			return {
				fetch(url, init) {
					check(url === earlyEndpoint);
					return env.COMPUTE.fetch(url, init);
				},
			};
		},
	};
	return { storage: ctx.storage, box: earlyContainer(container, beforeCall) };
}
const { AutonomousOwner: Base, EarlyService } = earlyOwner(
	DurableObject,
	WorkerEntrypoint,
	Date.now,
	ports,
);

export { EarlyService };
export class AutonomousOwner extends Base {
	async stats() {
		const { phase, steps } = this.ctx.storage.sql
			.exec("SELECT phase,steps FROM early_owner WHERE id=1")
			.one();
		return { phase, steps, alarm: await this.ctx.storage.getAlarm() };
	}
}
export default { fetch: () => new Response(null, { status: 403 }) };
