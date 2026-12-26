import { describe, expect, it } from "vitest";
import { arm, first } from "./paper-stop-market-clock.fixture.js";
import {
	frame,
	prefix,
	ready,
	reserve,
	run,
	seal,
	stopped,
	sync,
} from "./paper-stop-market-clock-cloud.fixture.js";
import {
	initialStopMarketClockCloud as init,
	resolveStopMarketClockCloud as step,
} from "./paper-stop-market-clock-cloud.js";
import { hash } from "./paper-stop-market-window.fixture.js";

const trial = run(),
	reserved = step(init(), reserve),
	running = step(reserved, ready),
	pending = step(running, frame(prefix)),
	started = step(pending, sync(prefix)),
	complete = trial.journal.reduce(step, init()),
	sealed = step(complete, trial.seal);
describe("P2.1x ordered durable relay", () => {
	it("isolates injected sessions from the pinned Linux runtime", () => {
		expect(running.status).toBe("running");
		const session = "P2.1x-v1";
		expect(step(init(), { ...reserve, session }).code).toBe("INVALID_FRAME");
		const wall = step(init(), { ...reserve, mode: "WALL", session });
		expect(step(wall, ready).code).toBe("INVALID_FRAME");
		const linux = { ...ready, node: "22.23.3", platform: "linux", arch: "x64" };
		expect(step(wall, linux).status).toBe("running");
		for (const patch of [
			{ node: "22.23.4" },
			{ arch: "arm64" },
			{ protocol: reserve.session },
			{ bootId: "bad" },
		])
			expect(step(wall, { ...linux, ...patch }).code).toBe("INVALID_FRAME");
	});
	it("refuses duplicate admission without replacing the owner and forbids a second boot", () => {
		expect(step(init(), ready).code).toBe("INVALID_SEQUENCE");
		expect(step(reserved, reserve)).toBe(reserved);
		expect(step(running, reserve)).toBe(running);
		expect(step(running, ready).code).toBe("INVALID_SEQUENCE");
	});
	it("checks the complete frame envelope, claimed digest and payload verification", () => {
		for (const patch of [
			{ session: "other" },
			{ bootId: "wrong" },
			{ seq: 2 },
			{ previous: hash },
			{ digest: prefix.previous },
			{ extra: 1 },
		])
			expect(step(running, frame({ ...prefix, ...patch })).code).toBe(
				"INVALID_FRAME",
			);
		for (const patch of [{ digest: hash }, { verified: false }])
			expect(step(running, { ...frame(prefix), ...patch }).code).toBe(
				"INVALID_FRAME",
			);
	});
	it("never exposes an ACK before exact readback, or accepts the next frame before sync", () => {
		expect(pending).toMatchObject({ status: "pending", seq: 1, ack: null });
		expect(step(pending, frame(trial.frames[1]!)).code).toBe(
			"INVALID_SEQUENCE",
		);
		expect(step(running, sync(prefix)).code).toBe("INVALID_SEQUENCE");
		for (const patch of [
			{ seq: 2 },
			{ digest: hash },
			{ bootId: "bad" },
			{ session: "other" },
		])
			expect(step(pending, { ...sync(prefix), ...patch }).code).toBe(
				"INVALID_JOURNAL",
			);
		expect(started.ack?.digest).toBe(prefix.digest);
		expect(step(started, sync(prefix)).code).toBe("INVALID_SEQUENCE");
	});
	it("binds the full first step and mode to the prefix before serving reservations", () => {
		const start = trial.frames[1]!;
		if (start.kind !== "RELAY") throw Error();
		for (const patch of [
			{ sessionId: "clock-WALL" },
			{ hash: prefix.digest },
			{ step: { ...arm.event.step, operations: [{}] } },
		])
			expect(
				step(
					started,
					frame({
						...start,
						data: { event: { ...arm.event, ...patch }, payload: null },
					}),
				).code,
			).toBe("INVALID_FRAME");
		expect(step(started, frame(start)).prefix).toBeNull();
	});
	it("rejects a stale reservation and halts on a missing response", () => {
		const reading = trial.journal.slice(0, 8).reduce(step, init()),
			reply = trial.frames[3]!;
		if (reply.kind !== "RELAY" || reply.data.event.type !== "BOOK")
			throw Error();
		const event = reply.data.event;
		expect(
			step(
				reading,
				frame({
					...reply,
					data: { event: { ...event, generation: 2 }, payload: null },
				}),
			).code,
		).toBe("INVALID_FRAME");
		expect(
			step(
				reading,
				frame({
					...reply,
					data: { event: { ...event, type: "MISS" }, payload: null },
				}),
			),
		).toMatchObject({ status: "halted", code: "INCOMPLETE", ack: null });
	});
	it("retains the single pending sale on uncertain recovery without issuing its ACK", () => {
		expect(complete.saleSeq).not.toBeNull();
		const sale = trial.journal
			.slice(0, 2 * complete.saleSeq! + 1)
			.reduce(step, init());
		expect(sale.status).toBe("pending");
		const lost = step(sale, { type: "RECOVER" });
		expect(lost).toMatchObject({
			status: "halted",
			code: "UNCERTAIN",
			saleSeq: sale.seq,
			ack: null,
		});
		expect(lost.relay.fill).toBe(sale.relay.fill);
		expect(step(lost, sync(trial.frames[sale.seq - 1]!))).toBe(lost);
	});
	it("requires all 249 acknowledgments and the expanded trace, not just MATCH", () => {
		expect(complete.relay.code).toBe("MATCH");
		for (const state of [
			started,
			trial.journal.slice(0, -1).reduce(step, init()),
		])
			expect(step(state, trial.seal).code).toBe("INVALID_SEQUENCE");
		expect(step(complete, seal(trial.events.slice(0, -1))).code).toBe(
			"MISMATCH",
		);
		expect(
			step(complete, { ...trial.seal, events: trial.events.slice(1) }).code,
		).toBe("INVALID_JOURNAL");
		expect(step(complete, { ...trial.seal, verified: false }).code).toBe(
			"INVALID_FRAME",
		);
	});
	it("accounts for transport duration inside each confirmation but not the pre-origin prefix", () => {
		const acks = Array(249).fill(0);
		acks[0] = 10000;
		acks[1] = 3;
		expect(step(complete, seal(trial.events, acks)).status).toBe("sealed");
		acks[1] = 4;
		expect(step(complete, seal(trial.events, acks)).code).toBe("INVALID_TIME");
		expect(step(complete, seal(trial.events, acks.slice(1))).code).toBe(
			"INVALID_TIME",
		);
	});
	it("replays the clock to reject a late 501ms wake or civil suspension even with matching balances", () => {
		const shifted = trial.events.map((e) =>
			e.type === "WAKE" && e.now === first
				? { ...e, now: first + 501, civil: first + 501 }
				: e,
		);
		expect(step(complete, seal(shifted)).code).toBe("INCOMPLETE");
		expect(
			step(
				complete,
				seal([{ ...arm, civil: arm.now + 1001 }, ...trial.events.slice(1)]),
			).code,
		).toBe("INVALID_TIME");
	});
	it("only confirms MATCH after destruction and a durable reread", () => {
		expect(sealed).toMatchObject({ status: "sealed", seq: 250, ack: null });
		expect(step(complete, stopped).code).toBe("INVALID_SEQUENCE");
		expect(step(sealed, { ...stopped, destroyed: false }).code).toBe(
			"SHUTDOWN_FAILED",
		);
		expect(step(sealed, { ...stopped, verified: false }).code).toBe(
			"INVALID_JOURNAL",
		);
		expect(step(sealed, stopped).status).toBe("ended");
	});
	it("isolates late effects after shutdown, expiry, stop, loss or incomplete coverage", () => {
		for (const t of [
			step(sealed, stopped),
			step(running, { type: "FAIL", code: "EXPIRED" }),
			step(started, { type: "STOP" }),
			step(reserved, { type: "RECOVER" }),
			step(sealed, { type: "RECOVER" }),
			step(pending, { type: "HALT" }),
		]) {
			expect(t.ack).toBeNull();
			expect(step(t, stopped)).toBe(t);
			expect(step(t, { type: "RESET" })).toBe(t);
			expect(step(t, reserve)).toBe(t);
		}
	});
});
