import { DurableObject } from "cloudflare:workers";
import type { PaperStopCloudEvent } from "@dodash/models";
import { StopCloudJournal } from "./storage.js";

interface Env {
	STOP_CLOUD: DurableObjectNamespace<StopCloud>;
}
const deny = () => new Response(null, { status: 403 });

// Only the isolated namespace can call the RPCs. HTTP never opens a journal.
export class StopCloud extends DurableObject<Env> {
	#journal?: StopCloudJournal;
	#open() {
		if (!this.#journal) {
			const productId = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"].find(
				(id) => this.ctx.id.equals(this.env.STOP_CLOUD.idFromName(id)),
			);
			if (!productId) throw Error("INVALID_PRODUCT");
			this.#journal = new StopCloudJournal(this.ctx.storage, productId);
		}
		return this.#journal;
	}
	append(seq: number, event: PaperStopCloudEvent) {
		return this.#open().append(seq, event);
	}
	snapshot() {
		return this.#open().snapshot();
	}
	recover(now: number) {
		return this.#open().recover(now);
	}
	override fetch() {
		return deny();
	}
}
export default { fetch: deny };
