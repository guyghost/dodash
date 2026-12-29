// Fixed local integration fixture. A preset terminal qualification in a fresh
// object is a test input, not a way to qualify a pair or restore a journal.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { earlyDispatch } from "./early-dispatch.mjs";
import { advance, clockStorage, now } from "./early-pair-clock-fixture.mjs";
import { defaultPilotPorts } from "./early-pilot.mjs";
import { ports } from "./early-workerd-fixture.mjs";

function pilotPorts(ctx, env, guard) {
	return {
		...defaultPilotPorts(ctx, env, guard),
		...ports(ctx, env, guard),
		storage: clockStorage(ctx.storage),
		async waitUntil(at, signal) {
			signal.throwIfAborted();
			advance(at);
		},
	};
}
const { AutonomousOwner: Base, EarlyService } = earlyDispatch(
	DurableObject,
	WorkerEntrypoint,
	now,
	{ qualificationPorts: ports, pilotPorts },
);

export { EarlyService };
export class AutonomousOwner extends Base {
	// Miniflare's first host Worker RPC is synchronous. Enter via an async
	// test DO so Node can service the container stop during the real RPC.
	async requestStop() {
		return await this.env.WATCH.supervisorStop();
	}
	async seedClosed({ opening, pulse, closing }, controller) {
		const { PROBE_AT: probe, VERSION, IMAGE } = this.env;
		this.ctx.storage.sql.exec(
			"INSERT INTO early_owner VALUES(1,?,?,?,?,?,'STOPPED',0,?,288,?,?,?,?)",
			VERSION.id,
			IMAGE,
			probe,
			probe,
			probe + 1000,
			pulse,
			probe + 2000,
			opening,
			controller,
			closing,
		);
		await this.ctx.storage.sync();
	}
	async tick(at, fire) {
		advance(at);
		const storage = clockStorage(this.ctx.storage);
		if (fire) {
			await storage.deleteAlarm();
			await this.alarm();
		}
		return {
			at: now(),
			due: await storage.getAlarm(),
			phase:
				storage.sql.exec("SELECT phase FROM early_pilot").toArray()[0]?.phase ??
				null,
		};
	}
}
export default { fetch: () => new Response(null, { status: 403 }) };
