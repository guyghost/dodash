// Local-only entry. Real DO input/output gates, SQLite, alarms and RPC. The
// only substituted effects are the clock offset and the container binding.
import { DurableObject } from "cloudflare:workers";
import { autonomousQualificationOwner as owner } from "@dodash/models";
import { qualificationWorker } from "./qualification-worker.mjs";
import { check, endpoint } from "./wire.mjs";

const at = Date.UTC(2026, 11, 29, 1, 7);
class Local extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		const storage = ctx.storage,
			offset = Date.now() - at;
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
				check(ms === 90000);
			},
			async destroy() {
				check(this.running);
				this.running = false;
			},
			getTcpPort(port) {
				check(port === 8080 && this.running);
				return {
					fetch(url, init) {
						check(url === endpoint);
						return env.COMPUTE.fetch(url, init);
					},
				};
			},
		};
		const shifted = {
			sql: storage.sql,
			transactionSync: (fn) => storage.transactionSync(fn),
			sync: () => storage.sync(),
			setAlarm: (t) => storage.setAlarm(t + offset),
			deleteAlarm: () => storage.deleteAlarm(),
			async getAlarm() {
				const t = await storage.getAlarm();
				return t === null ? null : t - offset;
			},
		};
		Object.defineProperty(this, "ctx", {
			value: { id: ctx.id, container, storage: shifted },
		});
	}
}
const { AutonomousOwner, worker } = qualificationWorker(Local, {
	now: () => at + 53833,
});

export { AutonomousOwner };
export default {
	async fetch(_request, env) {
		let calls = 0;
		const tick = () =>
			worker.scheduled(
				{
					scheduledTime: at + 53000,
					cron: "7 1 29 12 *",
					noRetry() {
						calls++;
					},
				},
				env,
			);
		const result = await tick(),
			duplicate = await tick();
		const { state } = await env.OWNER.get(
			env.OWNER.idFromName(owner),
		).projection();
		return Response.json({
			result,
			duplicate,
			calls,
			phase: state.phase,
			code: state.code,
			seq: state.seq,
			sales: state.sales,
			generation: state.generation,
		});
	},
};
