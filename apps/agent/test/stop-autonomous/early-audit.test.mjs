import { ABC_PROTOCOL } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { createEarlyEngines } from "./early-engine.mjs";
import { earlySimulation } from "./early-journal.mjs";
import { createEarlySession } from "./early-session.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { reply } from "./wire.mjs";

// Contract-only calculator for exercising the complete two-pass SQLite scan.
// Each lane receives its own raw inputs through the real wire protocol. No
// strategy/settlement claim: native C is exercised separately by qualification.
function step({ revision, data: { close } }) {
	const { products, initialUsdPerProduct: cash } = ABC_PROTOCOL;
	const map = (fn) => Object.fromEntries(products.map((id) => [id, fn()]));
	return {
		book: {
			arm: "C",
			closeAt: close,
			revision,
			configHash: ABC_PROTOCOL.arms.C.configHash,
			pockets: map(() => ({
				portfolio: { cash, positionQuantity: 0 },
				protection: null,
				enteredAt: null,
				fees: 0,
				pending: null,
			})),
			equity: map(() => cash),
		},
		decisions: products.map((productId) => ({
			productId,
			closeAt: close,
			dueAt: null,
			settlements: [],
		})),
		operations: [],
		omissions: [],
	};
}
function contract(diverge) {
	const binding = earlySimulation();
	const storage = createJournalStorage();
	onTestFinished(storage.close);
	let at = binding.event.now,
		closed = false;
	const now = () => at;
	const calls = { producer: 0, first: 0, second: 0 };
	const session = createEarlySession({
		storage,
		binding,
		now,
		request: autonomousRequest(binding.plan.startAt, now),
		waitUntil: async (target) => {
			at = target;
		},
		alert: async ({ id }) => ({ id, ackAt: at }),
		stopped: () => closed,
		openEngines(options) {
			const pending = new Map();
			return createEarlyEngines({
				...options,
				destroy: async () => {
					closed = true;
				},
				async request(_, init) {
					const frame = JSON.parse(init.body);
					const { lane, kind } = frame;
					calls[lane]++;
					if (kind === "CANDIDATE") pending.set(lane, step(frame));
					const result =
						kind === "CANDIDATE" ? pending.get(lane) : pending.get(lane).book;
					if (diverge && lane === "second" && kind === "CANDIDATE")
						result.omissions.push({ invalid: true });
					return new Response(JSON.stringify(reply(frame, result)), {
						headers: { "content-type": "application/json" },
					});
				},
			});
		},
	});
	onTestFinished(async () => {
		if (!closed) await session.stop();
	});
	async function drive() {
		let status = await session.start();
		for (let i = 0; i < 2000 && status === "SCHEDULED"; i++) {
			const target = await storage.getAlarm();
			if (session.projection().head.state.watchUntil - target <= 120000) {
				at = target - 3000;
				await session.pulse();
			}
			at = target;
			status = await session.alarm();
			if (status === "SCHEDULED") await session.flush();
		}
		return status;
	}
	return { storage, session, drive, calls, stopped: () => closed };
}
it("V3: two independently sequenced readers reach the same acknowledged FINISH and close after 288 publications", async () => {
	const f = contract(false);
	expect(await f.drive()).toBe("COMPLETE");
	expect(f.calls).toEqual({ producer: 576, first: 576, second: 576 });
	expect(f.session.projection()).toMatchObject({
		confirmed: true,
		head: {
			owner: "",
			state: { code: "COMPLETE", revision: 288, simulated: true },
		},
	});
	expect(f.stopped()).toBe(true);
	expect(await f.storage.getAlarm()).toBeNull();
}, 120000);
it("V3: a divergent lagging native reply is a veto, never an attestation", async () => {
	const f = contract(true);
	await expect(f.drive()).rejects.toThrow();
	await f.session.stop();
	expect(f.stopped()).toBe(true);
	expect(f.session.projection().head.state.code).not.toBe("COMPLETE");
	expect(f.calls.second).toBe(1);
}, 15000);
