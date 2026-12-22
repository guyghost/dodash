import { expect, it, vi } from "vitest";
import { createContinuityFeed } from "./paper-stop-continuity.mjs";

const productId = "SOL-USD",
	closeAt = Date.UTC(2027, 1, 2, 10);
const start = {
	type: "PUBLISH",
	productId,
	revision: 12,
	closeAt,
	publishedAt: closeAt + 90000,
	position: { side: "LONG", quantity: 1, stop: 99, enteredAt: closeAt },
};
const update = {
	...start,
	revision: 13,
	closeAt: closeAt + 300000,
	publishedAt: closeAt + 390000,
	position: { ...start.position, stop: 100 },
};
function quote(slotAt, bid = "99.5") {
	return {
		sentAt: slotAt + 1,
		receivedAt: slotAt + 100,
		raw: {
			coin: "SOL",
			time: slotAt + 10,
			levels: [[{ px: bid, sz: "3", n: 1 }], [{ px: "101", sz: "3", n: 1 }]],
		},
	};
}
it("V2: a single read at common slots, old protection until +90 s, new threshold immediately afterwards", async () => {
	const f = createContinuityFeed(productId);
	const read = vi.fn(({ slotAt }) => quote(slotAt));
	try {
		expect(await f.sample(closeAt, read)).toBe("SKIPPED");
		f.publish(start);
		for (let i = 0; i < 60; i++) {
			expect(f.next()).toBe(start.publishedAt + i * 5000);
			await f.sample(f.next(), read);
		}
		expect(f.state().fast).toMatchObject({
			samples: 60,
			misses: 0,
			contact: null,
		});
		expect(f.state().slow.samples).toBe(20);
		f.publish(update);
		await f.sample(update.publishedAt, read);
		expect(read).toHaveBeenCalledTimes(61);
		expect(f.next()).toBeNull();
		for (const k of ["fast", "slow"])
			expect(f.state()[k].contact).toMatchObject({
				revision: 13,
				stop: 100,
				requestAt: update.publishedAt,
			});
	} finally {
		f.stop();
	}
});
it("V2: late quote never enters a new revision and a duplicate does not cancel the original read", async () => {
	const f = createContinuityFeed(productId);
	const p = Promise.withResolvers();
	const read = vi.fn(() => p.promise);
	try {
		f.publish({ ...start, publishedAt: closeAt + 295000 });
		const slot = f.next();
		const sample = f.sample(slot, read);
		f.publish({ ...start, publishedAt: slot });
		expect(read.mock.calls[0][0].signal.aborted).toBe(false);
		expect(await f.sample(slot, read)).toBe("SKIPPED");
		f.publish(update);
		expect(await sample).toBe("DISCARDED");
		expect(read.mock.calls[0][0].signal.aborted).toBe(true);
		p.resolve(quote(slot, "98"));
		await Promise.resolve();
		expect(f.state().fast.contact).toBeNull();
		expect(f.next()).toBe(update.publishedAt);
		expect(f.state().fast.misses).toBe(19);
	} finally {
		f.stop();
	}
});
it("V2: an in-flight slot exactly at publication is missed once, never read twice", async () => {
	const f = createContinuityFeed(productId);
	const read = vi.fn(() => new Promise(() => {}));
	try {
		f.publish({ ...start, publishedAt: closeAt + 299999 });
		const slot = f.next();
		expect(slot).toBe(closeAt + 300000);
		const sample = f.sample(slot, read);
		f.publish({ ...update, publishedAt: slot });
		expect(await sample).toBe("DISCARDED");
		expect(await f.sample(slot, read)).toBe("SKIPPED");
		expect(read).toHaveBeenCalledTimes(1);
		expect(f.next()).toBe(slot + 5000);
		expect(f.state().fast.misses).toBe(1);
		expect(f.state().slow.misses).toBe(1);
	} finally {
		f.stop();
	}
});
it("V2: revocation or HALT releases a non-cooperative reader and blocks subsequent reads", async () => {
	for (const revoke of [true, false]) {
		const f = createContinuityFeed(productId);
		f.publish(start);
		const read = vi.fn(() => new Promise(() => {}));
		const pending = f.sample(f.next(), read);
		if (revoke) f.publish({ ...update, position: null });
		else f.stop();
		expect(await pending).toBe("DISCARDED");
		expect(await f.sample(update.publishedAt, read)).toBe("SKIPPED");
		expect(read).toHaveBeenCalledTimes(1);
		if (revoke) f.stop();
	}
});
it("V2: stop at the deadline after 120 useful slots, including a failed read", async () => {
	const f = createContinuityFeed(productId);
	try {
		f.publish({ ...start, publishedAt: closeAt });
		for (let i = 0; i < 120; i++)
			await f.sample(closeAt + i * 5000, ({ slotAt }) => {
				if (slotAt === closeAt) throw Error();
				return quote(slotAt);
			});
		expect(f.next()).toBeNull();
		expect(f.state().missingPublication).toBe(true);
		expect(f.state().fast.samples).toBe(119);
		expect(f.state().slow.samples).toBe(39);
	} finally {
		f.stop();
	}
});
