import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyControl } from "./early-control-worker.mjs";

// Translate the fixed accelerated calendar to a future alarm, even when
// regression tests run years later. All reads/writes still use real SQLite.
const start = Date.UTC(2026, 11, 29, 1, 2);
let at = start;
const shift = Date.UTC(2080, 0, 1) - start;
function clockStorage(storage) {
	return {
		sql: storage.sql,
		sync: () => storage.sync(),
		deleteAlarm: () => storage.deleteAlarm(),
		setAlarm: (due) => storage.setAlarm(due + shift),
		async getAlarm() {
			const due = await storage.getAlarm();
			return due === null ? null : due - shift;
		},
	};
}
const { EarlyControl: Control, ControlService } = earlyControl(
	DurableObject,
	WorkerEntrypoint,
	() => at,
	clockStorage,
);
export class EarlyControl extends Control {
	async wake(offset) {
		at = start + offset;
		await this.alarm();
		return this.inspect();
	}
	async realAlarm(substituteVersion) {
		if (substituteVersion)
			this.ctx.storage.sql.exec(
				"UPDATE early_control SET version=? WHERE id=1",
				crypto.randomUUID(),
			);
		at = start + 1000;
		await this.ctx.storage.setAlarm(Date.now() + 20);
	}
	async stats() {
		return {
			...(await this.env.OWNER.stats()),
			alarm: await clockStorage(this.ctx.storage).getAlarm(),
		};
	}
}
export default ControlService;
