// Local only. Both workers get the same wall origin in PROBE_AT. Translate
// absolute timestamps, never the duration, real alarm delivery or SQLite sync.
import { DurableObject, env, WorkerEntrypoint } from "cloudflare:workers";
import { earlySupervisor } from "./early-supervisor.mjs";
import { earlyOwner } from "./early-worker.mjs";
import { ports } from "./early-workerd-fixture.mjs";
import { x64Refusal } from "./x64-witness.mjs";

const probe = Date.UTC(2026, 11, 29, 1, 2);
const shift = () => env.PROBE_AT - probe;
const now = () => Date.now() - shift();
function clockStorage(storage) {
	return {
		sql: storage.sql,
		transactionSync: (fn) => storage.transactionSync(fn),
		sync: () => storage.sync(),
		deleteAlarm: () => storage.deleteAlarm(),
		setAlarm: (at) => storage.setAlarm(at + shift()),
		async getAlarm() {
			const at = await storage.getAlarm();
			return at === null ? null : at - shift();
		},
	};
}
class LocalObject extends DurableObject {
	constructor(ctx, bindings) {
		super(ctx, { ...bindings, PROBE_AT: probe });
	}
	async installed() {
		return this.ctx.storage.getAlarm();
	}
}
const { EarlyControl, EarlySupervisor, ControlService } = earlySupervisor(
	LocalObject,
	WorkerEntrypoint,
	now,
	clockStorage,
);
const reasons = new WeakMap();
const { AutonomousOwner: Base, EarlyService } = earlyOwner(
	LocalObject,
	WorkerEntrypoint,
	now,
	(ctx, bindings, beforeCall) => {
		const report = x64Refusal();
		return {
			...ports(ctx, bindings, beforeCall),
			storage: clockStorage(ctx.storage),
			refuse(code) {
				if (!reasons.has(ctx)) reasons.set(ctx, code);
				report(code);
			},
		};
	},
);
export class AutonomousOwner extends Base {
	async stats() {
		const { phase, steps } = this.ctx.storage.sql
			.exec("SELECT phase,steps FROM early_owner WHERE id=1")
			.one();
		return {
			phase,
			steps,
			alarm: await this.installed(),
			reason: reasons.get(this.ctx) ?? null,
		};
	}
}
export {
	ControlService,
	ControlService as default,
	EarlyControl,
	EarlyService,
	EarlySupervisor,
};
