import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { advance, clockStorage, now } from "./early-pair-clock-fixture.mjs";
import { earlySupervisor } from "./early-supervisor.mjs";

const {
	EarlyControl: Control,
	EarlySupervisor: Supervisor,
	ControlService,
} = earlySupervisor(DurableObject, WorkerEntrypoint, now, clockStorage);

export { ControlService, ControlService as default };
export class EarlyControl extends Control {
	async seedClosed({ opening, pulse, closing }, owner) {
		const { PROBE_AT: probe, VERSION } = this.env;
		this.ctx.storage.sql.exec(
			"INSERT INTO early_control VALUES(1,'STOPPED',?,?,0,?,?,?,?,?,?,?)",
			probe,
			probe + 1000,
			VERSION.id,
			probe,
			opening,
			owner,
			pulse,
			closing,
			probe + 3000,
		);
		await this.ctx.storage.sync();
	}
}
export class EarlySupervisor extends Supervisor {
	async tick(at) {
		advance(at);
		const storage = clockStorage(this.ctx.storage);
		await storage.deleteAlarm();
		await this.alarm();
		return this.inspect();
	}
	async confirmations() {
		return this.ctx.storage.sql
			.exec("SELECT count(*) AS n FROM early_alert WHERE confirmed IS NOT NULL")
			.one().n;
	}
}
