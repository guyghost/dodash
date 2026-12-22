import { describe, expect, it } from "vitest";
import {
	initialPaperStopDelivery,
	type PaperStopDeliveryEvent,
	resolvePaperStopDelivery,
	STOP_DELIVERY,
} from "./paper-stop-delivery.js";
import { createPaperStopDelivery } from "./paper-stop-delivery.machine.js";

const { firstClose, intervalMs, products } = STOP_DELIVERY;
function parity() {
	const actor = createPaperStopDelivery();
	actor.start();
	let state = initialPaperStopDelivery();
	const send = (event: PaperStopDeliveryEvent) => {
		state = resolvePaperStopDelivery(state, event);
		actor.send(event);
		const snapshot = actor.getSnapshot();
		expect(snapshot.context.delivery).toEqual(state);
		expect(snapshot.value).toBe(state.status);
		return state;
	};
	return { send, actor };
}
describe("P2.1b V1 — parité acteur et cœur", () => {
	it("enchaîne treize pas et seize livraisons sans avancer sur un doublon", () => {
		const { actor, send } = parity();
		let state = send({ type: "START", firstClose });
		for (let revision = 1; revision <= 13; revision++) {
			const projections =
				revision < 10
					? []
					: products.map((productId, i) => ({
							productId,
							seq: revision - 9,
							digest: (revision * 4 + i).toString(16).repeat(32),
						}));
			state = send({
				type: "COMMIT",
				revision,
				previous: state.head,
				head: revision.toString(16).repeat(64),
				closeAt: firstClose + (revision - 1) * intervalMs,
				projections,
			});
			expect(state.status).toBe(revision < 10 ? "ready" : "pending");
			for (const p of projections) {
				const ack = { type: "ACK" as const, revision, ...p };
				state = send(ack);
				expect(send(ack)).toBe(state);
			}
		}
		expect(state.status).toBe("ended");
		actor.stop();
	});
	it("reflète le STOP, le refus après RESET et la stabilité de l’échec", () => {
		const { actor, send } = parity();
		send({ type: "START", firstClose });
		send({ type: "STOP" });
		send({ type: "FAIL" });
		send({ type: "RESET" });
		expect(send({ type: "START", firstClose }).status).toBe("failed");
		send({ type: "STOP" });
		actor.stop();
	});
});
