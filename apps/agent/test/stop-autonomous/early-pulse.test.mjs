import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { createQualificationControl } from "./early-control-worker.mjs";
import { pulseFrame } from "./early-pulse.mjs";
import { createQualificationOwner } from "./early-worker.mjs";
import { createJournalStorage } from "./journal-node.mjs";

// Reproduce the fifth exchange with both real adapters, independent clocks and
// no simulated network latency. Suspend only the first engine start.
const slot = Date.UTC(2026, 11, 29, 9, 32);
class Base {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
function pair(offset, lose = false) {
	const ns = { idFromName: (name) => name };
	const context = (id) => {
		const storage = createJournalStorage();
		onTestFinished(storage.close);
		storage.sql.databaseSize = 4096;
		return { id, storage, blockConcurrencyWhile: (fn) => fn() };
	};
	const a = context("P2.1z10d-x64-qualification"),
		b = context("P2.1z10d-x64-control");
	let sender = slot + 13000,
		receiver = sender + offset;
	const opened = Promise.withResolvers(),
		codes = [],
		calls = [];
	const { AutonomousOwner } = createQualificationOwner(
		a.id,
		Base,
		Base,
		() => receiver,
		(_, _env, guard) => ({
			storage: a.storage,
			box: {
				destroy: async () => {},
				stopped: () => true,
				openEngines(_id, signal) {
					guard();
					opened.resolve();
					return new Promise((_, reject) =>
						signal.addEventListener("abort", () => reject(Error("STOP")), {
							once: true,
						}),
					);
				},
			},
		}),
	);
	const owner = new AutonomousOwner(a, {
		OWNER: ns,
		PROBE_AT: slot,
		VERSION: { id: randomUUID() },
		IMAGE:
			"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f",
	});
	const { EarlyControl } = createQualificationControl(
		b.id,
		Base,
		Base,
		() => sender,
		undefined,
		() => (code) => codes.push(code),
	);
	const control = new EarlyControl(b, {
		CONTROL: ns,
		PROBE_AT: slot,
		VERSION: { id: randomUUID() },
		OWNER: {
			qualify: (ticket) => owner.qualify(ticket),
			observe: () => owner.observe(),
			stop: () => owner.stop(),
			async pulse(request) {
				const response = await owner.pulse(request);
				calls.push(response.type);
				if (lose && calls.length === 10) sender += 2000;
				return response;
			},
		},
	});
	const row = () =>
		a.storage.sql
			.exec("SELECT phase,steps,stamp FROM early_owner")
			.toArray()[0];
	return {
		async exercise(fifth) {
			expect((await control.start()).status).toBe("RUNNING");
			receiver++;
			const work = owner.alarm();
			try {
				await opened.promise;
				for (let i = 2; i <= 5; i++) {
					sender = await b.storage.getAlarm();
					receiver = sender + (i === 5 ? fifth : offset);
					await control.alarm();
					if (i < 5) expect((await control.inspect()).status).toBe("RUNNING");
				}
				expect(calls).toEqual(Array(5).fill(["CHALLENGE", "ACK"]).flat());
				expect(row()).toEqual({
					phase: lose ? "FAILED" : "BUSY",
					steps: 0,
					stamp: receiver,
				});
				expect((await control.inspect()).status).toBe(
					lose ? "FAILED" : "RUNNING",
				);
				expect(codes).toEqual(lose ? ["PULSE_EXPIRED"] : []);
			} finally {
				await control.stop();
				await work;
			}
			await control.alarm();
			expect(calls).toHaveLength(10);
			expect(row().phase).toBe("FAILED");
			expect(await a.storage.getAlarm()).toBeNull();
			expect(await b.storage.getAlarm()).toBeNull();
		},
	};
}

it.each([
	[0, 0],
	[0, -1],
	[0, 1],
	[-10000, -10000],
	[10000, 10000],
	[-10, 25],
	[10, -25],
])(
	"V6-E1: owner offset %i ms then %i ms on the fifth BUSY exchange",
	async (initial, fifth) => pair(initial).exercise(fifth),
);
it("V6-E1: local timeout after the fifth owner write vetoes both objects without retry", async () =>
	pair(-1, true).exercise(1));

it("V6-E1: only RPC replies allow a non-enumerable workerd disposer, never an extra payload field", () => {
	for (const type of ["PREPARE", "CHALLENGE", "CONFIRM", "ACK"]) {
		const frame = {
			type,
			id: randomUUID(),
			...(type === "PREPARE" ? {} : { nonce: randomUUID() }),
		};
		expect(pulseFrame(frame, type)).toBe(true);
		expect(pulseFrame({ ...frame, [Symbol.dispose]: () => {} }, type)).toBe(
			false,
		);
		Object.defineProperty(frame, Symbol.dispose, { value: () => {} });
		expect(pulseFrame(frame, type)).toBe(
			type === "CHALLENGE" || type === "ACK",
		);
		Object.defineProperty(frame, "at", { value: slot });
		expect(pulseFrame(frame, type)).toBe(false);
	}
});
