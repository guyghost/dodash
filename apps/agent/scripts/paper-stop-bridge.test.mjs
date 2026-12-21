import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	createPaperStopBridge,
	ABC_EXPERIMENT as grid,
	initialPaperStopBridge,
	resolvePaperStopBridge,
	ABC_EXPERIMENT_LOCAL_ID as runId,
} from "@dodash/models";
import { expect, it, vi } from "vitest";
import {
	createPaperStopFeed,
	readPaperStopHistory,
} from "./paper-stop-bridge.mjs";

const productId = "SOL-USD",
	first = grid.firstClose;
function publication(revision, stop = 99) {
	const closeAt = first + (revision - 1) * 300000;
	const closing = stop === null;
	const averagePrice = closing ? 0 : 100.01;
	const protection = closing
		? null
		: {
				side: "LONG",
				averagePrice,
				enteredAt: first,
				extremePrice: 101,
				stopLossPrice: stop,
				takeProfitPrice: 103,
			};
	const executedAt = closing ? closeAt + 1 : first;
	const price = closing ? 98 * 0.9998 : 100;
	const settlements =
		closing || revision === 1
			? [
					{
						clientOrderId: closing ? "exit" : "entry",
						outcome: "FILLED",
						quantity: 2,
						price,
						executedAt,
						fee: closing ? 2 * price * 0.0006 : 0.02,
						reason: null,
						protection,
						referencePrice: closing ? 98 : 100,
						parentClose: closing ? closeAt : closeAt - 300000,
					},
				]
			: [];
	const row = {
		productId,
		closeAt,
		settlements,
		positionQuantity: closing ? 0 : 2,
		averagePrice,
		protection,
		lastTradeAt: executedAt,
	};
	return {
		type: "PUBLISH",
		arm: "C",
		runId,
		revision,
		row,
		close: closing ? 98 : 100,
		publishedAt: closeAt + 1000,
	};
}
function book(slotAt, bid = "98.9", size = "3") {
	return {
		sentAt: slotAt + 5,
		receivedAt: slotAt + 75,
		raw: {
			coin: "SOL",
			time: slotAt + 10,
			levels: [[{ px: bid, sz: size, n: 1 }], [{ px: "101.0", sz: "3", n: 1 }]],
		},
	};
}
it("V2: one read per useful slot, preserves first contact and compares once to a later settlement", async () => {
	const feed = createPaperStopFeed(productId);
	const read = vi.fn(({ slotAt }) => book(slotAt));
	try {
		await feed.sample(first, read);
		expect(read).not.toHaveBeenCalled();
		const opening = publication(1);
		feed.publish(opening);
		expect(feed.state()).toEqual(
			resolvePaperStopBridge(initialPaperStopBridge(productId), opening),
		);
		expect(feed.next()).toBe(first + 5000);
		await feed.sample(feed.next(), read);
		expect(feed.next()).toBe(first + 15000);
		await feed.sample(first + 10000, read);
		expect(read).toHaveBeenCalledTimes(1);
		await feed.sample(feed.next(), read);
		expect(feed.next()).toBeNull();
		feed.publish(publication(2, 99.5));
		expect(feed.state().position.stop).toBe(99.5);
		await feed.sample(first + 305000, read);
		expect(read).toHaveBeenCalledTimes(2);
		const exit = publication(3, null);
		const result = feed.publish(exit);
		expect(result.entryPrice).toBe(100);
		expect(result.exitPrice).toBeCloseTo(98 * 0.9998);
		expect(result.paperNet).toBeCloseTo(
			2 * (98 * 0.9998 - 100) - 0.02 - 2 * 98 * 0.9998 * 0.0006,
			9,
		);
		for (const r of [result.fast, result.slow]) {
			expect(r.contact).toMatchObject({ stop: 99, revision: 1, vwap: 98.9 });
			expect(r.netDelta).toBeCloseTo(2 * (98.9 - 98 * 0.9998) * 0.9994, 9);
		}
		expect(feed.publish(exit)).toBeNull();
		expect(feed.state().status).toBe("flat");
		await feed.sample(first + 605000, read);
		expect(read).toHaveBeenCalledTimes(2);
	} finally {
		feed.stop();
	}
});
it("V2: concurrent publication invalidates an outstanding observation and stops duplicate requests", async () => {
	const feed = createPaperStopFeed(productId);
	feed.publish(publication(1));
	const deferred = Promise.withResolvers();
	const read = vi.fn(() => deferred.promise);
	const at = feed.next();
	const pending = feed.sample(at, read);
	expect(await feed.sample(at, read)).toBe("SKIPPED");
	feed.publish(publication(2, 99.5));
	expect(read.mock.calls[0][0].signal.aborted).toBe(true);
	deferred.resolve(book(at));
	expect(await pending).toBe("DISCARDED");
	expect(read).toHaveBeenCalledTimes(1);
	expect(feed.next()).toBe(first + 305000);
	await feed.sample(feed.next(), ({ slotAt }) => book(slotAt, "99.4"));
	const result = feed.publish(publication(3, null));
	expect(result.fast.contact).toMatchObject({ stop: 99.5, revision: 2 });
	expect(result.fast.complete).toBe(false);
	expect(result.slow.netDelta).toBeNull();
	feed.stop();
});
it("V2: counts missing books and never replaces an insufficient first contact", async () => {
	const feed = createPaperStopFeed(productId);
	feed.publish(publication(1));
	await feed.sample(feed.next(), () => {
		throw Error("unavailable");
	});
	await feed.sample(feed.next(), ({ slotAt }) => book(slotAt, "98", "1"));
	await feed.sample(feed.next(), ({ slotAt }) => book(slotAt));
	const result = feed.publish(publication(2, null));
	expect(result.fast).toMatchObject({
		misses: 1,
		complete: false,
		netDelta: null,
		contact: { vwap: null },
	});
	expect(result.slow.contact.vwap).toBe(98.9);
	feed.stop();
});
it("V3: does not create a missing database or initialize foreign SQLite tables", () => {
	const dir = mkdtempSync(join(tmpdir(), "stop-bridge-"));
	const path = join(dir, "empty.sqlite");
	try {
		expect(readPaperStopHistory(path)).toBeNull();
		expect(existsSync(path)).toBe(false);
		const db = new DatabaseSync(path);
		try {
			expect(readPaperStopHistory(path)).toBeNull();
			expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
			db.exec("CREATE TABLE experiment_control(id)");
			expect(readPaperStopHistory(path)).toBeNull();
			expect(db.prepare("SELECT name FROM sqlite_schema").all()).toHaveLength(
				1,
			);
		} finally {
			db.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

it("V2: automatic sampling shares all slots, stops after both contacts, and never reads during settlement", async () => {
	const feed = createPaperStopFeed(productId);
	const read = vi.fn(({ slotAt }) =>
		book(slotAt, slotAt < first + 300000 ? "100" : "99.3"),
	);
	try {
		await feed.observeRevision(publication(1), read);
		expect(read).toHaveBeenCalledTimes(59);
		expect(feed.state().position.fast.samples).toBe(59);
		expect(feed.state().position.slow.samples).toBe(19);
		await feed.observeRevision(publication(2, 99.5), read);
		expect(read).toHaveBeenCalledTimes(61);
		const summary = await feed.observeRevision(publication(3, null), read);
		expect(summary.fast.contact.requestAt).toBe(first + 305000);
		expect(summary.slow.contact.requestAt).toBe(first + 315000);
		expect(summary.fast.complete && summary.slow.complete).toBe(true);
		expect(read).toHaveBeenCalledTimes(61);
	} finally {
		feed.stop();
	}
});
it("V2: actor follows the pure reducer after every event, including HALT, failure and RESET", () => {
	const actor = createPaperStopBridge(productId).start();
	let state = initialPaperStopBridge(productId);
	const slotAt = first + 5000;
	const frame = {
		type: "BOOK",
		runId,
		arm: "C",
		productId,
		revision: 1,
		slotAt,
		...book(slotAt),
	};
	try {
		for (const event of [
			publication(1),
			frame,
			publication(2, null),
			{ type: "HALT" },
			publication(1),
			{ type: "RESET" },
			publication(1),
			{ ...frame, revision: 2 },
			publication(2),
			{ type: "RESET" },
		]) {
			state = resolvePaperStopBridge(state, event);
			actor.send(event);
			expect(actor.getSnapshot().value).toBe(state.status);
			expect(actor.getSnapshot().context.bridge).toEqual(state);
		}
	} finally {
		actor.stop();
	}
});
it("V2: a reader which ignores abort cannot block shutdown or publish later", async () => {
	const feed = createPaperStopFeed(productId);
	feed.publish(publication(1));
	const wait = feed.sample(feed.next(), () => new Promise(() => {}));
	feed.stop();
	expect(await wait).toBe("DISCARDED");
	expect(feed.state().status).toBe("halted");
});
