import { resolvePaperStopAutonomous, STOP_DAY } from "@dodash/models";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
	autonomousBatch,
	autonomousMarketBody,
	createAutonomousMarket,
	autonomousMarketUrl as url,
} from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	digest,
	projectPositions,
} from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createEarlyAdmission } from "./early-admission.mjs";
import { earlyDossier } from "./early-admission-fixture.mjs";
import { earlyEgress } from "./early-egress.mjs";
import { earlySyntheticServices } from "./early-egress-fixture.mjs";
import { createEarlyEngines } from "./early-engine.mjs";
import { earlyEndpoint, earlyLanes } from "./early-engine-wire.mjs";
import { createEarlyJournal, earlySimulation } from "./early-journal.mjs";
import { createJournalStorage } from "./journal-node.mjs";

afterEach(() => vi.unstubAllGlobals());
const action = (box, name) =>
	box.service(new Request(`http://local/${name}`, { method: "POST" }));
function options(startAt, attempt) {
	return {
		method: "POST",
		headers: { "content-type": "application/json" },
		redirect: "error",
		credentials: "omit",
		signal: new AbortController().signal,
		body: JSON.stringify(autonomousMarketBody(startAt, attempt)),
	};
}
async function setup(rateLimit = false) {
	const { owner, at, pins, packet, plan } = await earlyDossier();
	const { startAt, firstDueAt } = plan;
	const box = earlySyntheticServices({ startAt, rateLimit });
	const storage = createJournalStorage();
	onTestFinished(async () => {
		await box.close();
		storage.close();
	});
	const intercept = vi.fn((target, init) =>
		box.market(new Request(target, init)),
	);
	vi.stubGlobal("fetch", intercept);
	let t = at;
	const now = () => t;
	const admission = createEarlyAdmission({ storage, owner, pins, now });
	const binding = await admission.admit(
		await packet(await admission.challenge()),
	);
	const journal = createEarlyJournal(storage, { binding, owner, now });
	const config = {
		storage,
		binding,
		now,
		projection: journal.projection,
		guard: () => true,
	};
	const request = earlyEgress(config);
	const event = { type: "RESERVE", revision: 1, owner, now: firstDueAt };
	async function wake() {
		const head = await journal.arm();
		expect(head.state.code).toBe("ARMED");
		t += 180000;
		await journal.renew(head, t + 300000);
		t = firstDueAt;
		return resolvePaperStopAutonomous(journal.guard().state, event).inFlight;
	}
	const reserve = (group) => journal.reserveGroup([event], group);
	return {
		box,
		intercept,
		config,
		request,
		journal,
		wake,
		reserve,
		plan,
		set: (value) => {
			t = value;
		},
	};
}
it("V5: no public effect on simulation, copied admission, wrong storage, unconfirmed or absent debit, premature or revoked wake", async () => {
	const { config, intercept, request, wake, reserve, plan, journal, set } =
		await setup();
	for (const patch of [
		{ binding: earlySimulation() },
		{ binding: structuredClone(config.binding) },
		{ storage: {} },
		{ guard: undefined },
	])
		expect(() => earlyEgress({ ...config, ...patch })).toThrow(
			"INVALID_CONFIG",
		);
	const group = await wake(),
		init = options(plan.startAt, group[0]);
	expect(() => request(url, init)).toThrow("INVALID_JOURNAL");
	await reserve(group);
	const { head } = journal.projection();
	for (const projection of [
		{ head, confirmed: false },
		{
			head: { ...head, state: { ...head.state, simulated: true } },
			confirmed: true,
		},
		{
			head: { ...head, state: { ...head.state, hash: "other" } },
			confirmed: true,
		},
	])
		expect(() =>
			earlyEgress({ ...config, projection: () => projection })(url, init),
		).toThrow("INVALID_JOURNAL");
	for (const guard of [() => false, async () => true])
		expect(() => earlyEgress({ ...config, guard })(url, init)).toThrow("STOP");
	for (const t of [plan.firstDueAt - 1, plan.firstDueAt + 501]) {
		set(t);
		expect(() => request(url, init)).toThrow("INVALID_TIME");
	}
	set(plan.firstDueAt);
	await journal.veto({ type: "STOP", now: config.now() });
	expect(() => request(url, init)).toThrow("INVALID_JOURNAL");
	expect(intercept).not.toHaveBeenCalled();
});
it("V5: the only transport reconstructs anonymous canonical POSTs, with no route, cookie, body, slot or cancellation override", async () => {
	const { box, config, intercept, request, wake, reserve, plan } =
		await setup();
	const group = await wake();
	await reserve(group);
	const init = options(plan.startAt, group[0]);
	expect(() => request(`${url}?`, init)).toThrow("INVALID_SOURCE");
	for (const change of [
		{ credentials: "include" },
		{ redirect: "follow" },
		{ method: "GET" },
		{ headers: { ...init.headers, cookie: "x" } },
		{ headers: { authorization: "x" } },
		{ body: "{}" },
		{ body: `${init.body} ` },
		{ body: JSON.stringify({ type: "l2Book", coin: "BTC" }) },
		{ cf: {} },
		{ signal: AbortSignal.abort() },
	])
		expect(() => request(url, { ...init, ...change })).toThrow();
	expect(intercept).not.toHaveBeenCalled();
	await action(box, "start");
	const market = createAutonomousMarket({
		startAt: plan.startAt,
		request,
		now: config.now,
		reserve: (g) => g,
		check: () => true,
	});
	const rows = await Promise.all(market.dispatch(group));
	expect(
		autonomousBatch(
			plan.startAt,
			1,
			rows.map((r) => r.raw),
		).close,
	).toBe(plan.startAt + STOP_DAY.intervalMs);
	expect(intercept).toHaveBeenCalledTimes(4);
	const signal = intercept.mock.calls[0][1].signal;
	expect(intercept.mock.calls[0]).toEqual([url, { ...init, signal }]);
	expect(() => request(url, init)).toThrow("BUDGET");
	market.close();
	expect(signal.aborted).toBe(true);
	expect(intercept).toHaveBeenCalledTimes(4);
});
it("V5: intercepted 429 cancels the group and keeps its debit without starting native work", async () => {
	const { box, config, request, wake, reserve, plan, journal } =
		await setup(true);
	await action(box, "start");
	const group = await wake();
	const market = createAutonomousMarket({
		startAt: plan.startAt,
		request,
		now: config.now,
		reserve,
		check: () => true,
	});
	await expect(Promise.all(market.dispatch(group))).rejects.toThrow(
		"RATE_LIMIT",
	);
	expect(() => market.dispatch(group)).toThrow("RATE_LIMIT");
	expect(journal.history()).toEqual(group);
	await action(box, "stop");
	expect(box.summary()).toMatchObject({
		starts: 1,
		requests: 0,
		stopped: true,
	});
	expect(box.summary().marketCalls).toBeGreaterThan(0);
});
it("V5: lazy engine fixture rejects invalid frames and arbitrary market requests, and supports early destruction", async () => {
	const box = earlySyntheticServices({ startAt: Date.UTC(2026, 11, 30) });
	onTestFinished(() => box.close());
	expect((await action(box, "start")).status).toBe(204);
	expect((await action(box, "start")).status).toBe(409);
	expect((await box.service(new Request(earlyEndpoint))).status).toBe(403);
	await expect(
		box.market(new Request("http://local/start", { method: "POST" })),
	).rejects.toThrow("INVALID_SOURCE");
	expect(
		(
			await box.service(
				new Request(earlyEndpoint, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}",
				}),
			)
		).status,
	).toBe(400);
	await box.close();
	expect((await action(box, "start")).status).toBe(409);
	expect(box.summary().stopped).toBe(true);
});
it("V5: three independent native lanes reprice a first-contact stop on the shifted synthetic tape; teardown also works on a prefix", async () => {
	const { box, plan } = await setup();
	const { startAt } = plan;
	await action(box, "start");
	const group = createEarlyEngines({
		...plan,
		owner: "test-owner",
		generation: 1,
		manifestHash: digest("local"),
		request: (url, init) => box.service(new Request(url, init)),
		destroy: async () => {
			expect((await action(box, "stop")).status).toBe(204);
		},
	});
	onTestFinished(() => group.close());
	const lanes = earlyLanes.map((name) => group[name]);
	const raw = async (attempt) =>
		(await box.market(new Request(url, options(startAt, attempt)))).json();
	let previous = null,
		sales = 0;
	for (let revision = 1; revision <= 16 && !sales; revision++) {
		const slotAt =
			startAt + revision * STOP_DAY.intervalMs + STOP_DAY.wakeDelayMs;
		const replies = await Promise.all(
			STOP_DAY.products.map((productId) =>
				raw({ family: "CANDLE", productId, revision, slotAt }),
			),
		);
		const batch = autonomousBatch(startAt, revision, replies, previous);
		previous = replies;
		const books = await Promise.all(
			lanes.map(async (lane) => lane.publish(await lane.candidate(batch))),
		);
		expect(new Set(books.map(digest)).size).toBe(1);
		for (const [productId, p] of Object.entries(projectPositions(books[0]))) {
			if (!p) continue;
			const time = slotAt + STOP_DAY.observers.FAST_5;
			const book = await raw({ family: "L2", productId });
			expect(book.time).toBe(time);
			const results = await Promise.all(
				lanes.map((lane) =>
					lane.book({
						productId,
						slotAt: time,
						sentAt: time,
						receivedAt: time,
						raw: book,
					}),
				),
			);
			expect(new Set(results.map(digest)).size).toBe(1);
			expect(results[0].fill?.productId).toBe(productId);
			sales++;
		}
	}
	expect(sales).toBeGreaterThan(0);
	await group.close();
	expect(box.summary()).toMatchObject({ starts: 1, stopped: true });
}, 60000);
