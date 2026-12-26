import { DurableObject } from "cloudflare:workers";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import { driveClockCloud } from "./clock-cloud-transport.mjs";

// Local workerd only. The private service binding is the test adapter for the
// container lifecycle and its loopback port. There is no public launch route.
const deny = () => new Response(null, { status: 403 });
export default { fetch: deny };
export class ClockCloudProbe extends DurableObject {
	#busy = false;
	fetch() {
		return deny();
	}
	async probe() {
		const session = this.env.SESSION;
		if (!this.ctx.id.equals(this.env.PROBE.idFromName(session)))
			return { code: "REFUSED" };
		if (this.#busy) return { code: "IN_PROGRESS" };
		this.#busy = true;
		try {
			const store = createClockCloudStore(this.ctx.storage);
			const prior = store.read();
			if (prior.status !== "idle") {
				if (!["ended", "failed", "halted"].includes(prior.status))
					await store.recover();
				return { code: "REFUSED" };
			}
			return await driveClockCloud(store, session, this.env.LOCAL);
		} finally {
			this.#busy = false;
		}
	}
	proof() {
		if (this.#busy) throw Error("IN_PROGRESS");
		return JSON.stringify(
			createClockCloudStore(this.ctx.storage).exportProof(),
		);
	}
}
