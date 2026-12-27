import { ABC_PROTOCOL, STOP_DAY } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import { rehearsal } from "./fixture.mjs";
import { createJournalStorage } from "./journal-node.mjs";

// Contract test only: no strategy result is inferred from this flat calculator.
// Real native replay is exercised separately against the C13 concurrent sale.
function flatEngine() {
	let prior = null;
	const ids = STOP_DAY.products;
	const map = (fn) => Object.fromEntries(ids.map((id) => [id, fn()]));
	const cash = ABC_PROTOCOL.initialUsdPerProduct;
	return {
		parent: () => prior,
		async candidate({ close }) {
			const book = {
				arm: "C",
				closeAt: close,
				configHash: ABC_PROTOCOL.arms.C.configHash,
				pockets: map(() => ({
					portfolio: { cash, positionQuantity: 0 },
					protection: null,
					enteredAt: null,
					fees: 0,
					pending: null,
				})),
				equity: map(() => cash),
			};
			return {
				book,
				decisions: ids.map((productId) => ({
					productId,
					dueAt: null,
					settlements: [],
				})),
			};
		},
		async publish({ book }) {
			prior = book;
			return book;
		},
		async close() {},
	};
}
const market = (now) => autonomousRequest(STOP_DAY.startAt, now);
function store() {
	const storage = createJournalStorage();
	onTestFinished(storage.close);
	return storage;
}

it("V3: a flat 288-cycle contract requires a second stable SQL scan and the exact FINISH receipt before closure", async () => {
	const storage = store();
	let checked = 0,
		frozen;
	const { journal, runtime, advance } = await rehearsal(
		storage,
		flatEngine(),
		market,
		undefined,
		(j) => ({
			async checkpoint(head) {
				checked++;
				const { ack } = j.confirmedRow(head.seq);
				frozen = {
					seq: head.seq,
					head: head.root,
					bookHash: head.state.bookHash,
					ackAt: ack.time,
				};
				return frozen;
			},
			async close() {},
			async cold() {
				const copy = j.snapshot();
				const { state } = copy.head;
				expect(state.status).toBe("verifying");
				const event = {
					type: "RECONCILED",
					owner: state.owner,
					verified: true,
					hash: state.bookHash,
					now: state.lastAt,
				};
				const payload = {
					early: frozen,
					cold: frozen,
					ackRoot: copy.ackRoot,
					closed: true,
				};
				await expect(j.append(event, payload)).rejects.toThrow("UNCERTAIN");
				const scan = () =>
					j.verifyReplay(async (proof) => ({
						...frozen,
						ackRoot: proof.ackRoot,
					}));
				await scan();
				await expect(
					j.append(event, {
						...payload,
						cold: { ...frozen, seq: frozen.seq - 1 },
					}),
				).rejects.toThrow();
				return scan();
			},
		}),
	);
	for (let n = 1; n <= STOP_DAY.count; n++) {
		await advance(STOP_DAY.firstDueAt + (n - 1) * STOP_DAY.intervalMs);
		if (n === STOP_DAY.count)
			expect(await runtime.firstSlice()).toBe("COMPLETE");
		else {
			await runtime.tick();
			await runtime.drain();
		}
	}
	expect(checked).toBe(289);
	const copy = journal.snapshot();
	expect(copy.head.state).toMatchObject({
		code: "COMPLETE",
		revision: 288,
		summary: { decisions: 1152, sales: 0 },
	});
	expect(copy.acks).toHaveLength(copy.head.seq - 1);
	expect(await storage.getAlarm()).toBeNull();
	expect(await runtime.alarm()).toBe("DUPLICATE");
}, 120000);

it.each([1, 2])(
	"V3: no usable publication at the exact deadline during sync %i",
	async (barrier) => {
		const storage = store();
		const { journal, advance, runtime } = await rehearsal(
			storage,
			flatEngine(),
			market,
		);
		await advance(STOP_DAY.firstDueAt);
		let hits = 0;
		storage.sync = async () => {
			// Exclude the separate sync of the durable veto during teardown.
			if (storage.db.prepare("SELECT code FROM release_veto").get()) return;
			if (journal.head().state.code === "PUBLISHED" && ++hits === barrier)
				await advance(STOP_DAY.firstDueAt + 50000);
		};
		await runtime.tick();
		await runtime.drain();
		expect(hits).toBe(barrier);
		expect(journal.head().state).toMatchObject({
			code: "UNCERTAIN",
			owner: null,
		});
		expect(() => journal.guard()).toThrow();
	},
);
