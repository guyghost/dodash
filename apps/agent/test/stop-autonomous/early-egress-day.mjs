// Standalone Node rehearsal only. No inputs, live authorities or network fallbacks.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

async function run() {
	let box,
		session,
		storage,
		dir,
		phase = "INIT",
		calls = 0,
		alerts = 0,
		alarms = 0,
		revision = 0;
	const started = performance.now();
	const elapsed = () => Math.round((performance.now() - started) / 1000);
	const deadline = AbortSignal.timeout(23 * 60 * 1000);
	const guard = () => deadline.throwIfAborted();
	const intercept = (url, init) => {
		guard();
		calls++;
		return box.market(new Request(url, init));
	};
	Object.defineProperty(globalThis, "fetch", {
		value: intercept,
		writable: false,
		configurable: false,
	});
	assert.equal(globalThis.fetch, intercept);
	const progress = () =>
		console.log(
			JSON.stringify({
				phase,
				revision,
				alarms,
				alerts,
				calls,
				seconds: elapsed(),
			}),
		);
	const warning = setTimeout(progress, 600000);
	try {
		const { earlyAuthorityFixture } = await import(
			"./early-authority-fixture.mjs"
		);
		const { createEarlyAuthority } = await import("./early-authority.mjs");
		const { createJournalStorage } = await import("./journal-node.mjs");
		const { createEarlySession } = await import("./early-session.mjs");
		const { earlySyntheticServices } = await import(
			"./early-egress-fixture.mjs"
		);
		const { earlyEgress } = await import("./early-egress.mjs");
		const { createEarlyEngines } = await import("./early-engine.mjs");
		phase = "ADMISSION";
		dir = await mkdtemp(join(tmpdir(), "early-egress-day-"));
		storage = createJournalStorage(join(dir, "owner.sqlite"));
		const fixture = await earlyAuthorityFixture();
		let clock = fixture.at;
		const now = () => clock;
		const authority = await createEarlyAuthority({ ...fixture, now });
		const q = await authority.qualify(fixture.qualification);
		const admission = authority.admission(storage, q);
		const binding = await admission.admit(
			await fixture.response(await admission.challenge()),
		);
		assert.equal(binding.event.authenticated, true);
		assert.equal(binding.event.type, "ARM");
		box = earlySyntheticServices({ startAt: binding.plan.startAt });
		async function action(name) {
			const res = await box.service(
				new Request(`http://local/${name}`, { method: "POST" }),
			);
			assert.equal(res.status, 204);
		}
		const projection = () => session.projection();
		const state = () => projection().head.state;
		phase = "START";
		session = createEarlySession({
			storage,
			binding,
			records: q.records,
			now,
			request: earlyEgress({ binding, storage, now, projection, guard }),
			async openEngines(identity) {
				await action("start");
				return createEarlyEngines({
					...identity,
					request: (url, init) => box.service(new Request(url, init)),
					destroy: () => action("stop"),
				});
			},
			stopped: () => box.summary().stopped,
			async waitUntil(target, signal) {
				guard();
				signal.throwIfAborted();
				assert(target >= clock);
				clock = target;
			},
			async alert({ id }, signal) {
				guard();
				signal.throwIfAborted();
				alerts++;
				return { id, ackAt: now() };
			},
		});
		assert.equal(await session.start(), "SCHEDULED");
		assert.equal(projection().confirmed, true);
		assert.equal(state().simulated, false);
		while (alarms < 288 * 12) {
			guard();
			phase = "CLOCK";
			const target = await storage.getAlarm();
			assert(target > clock && target <= state().dueAt);
			if (state().watchUntil - target <= 120000) {
				phase = "PULSE";
				clock = Math.max(clock, target - 3000);
				assert(["HEALTHY", "WAITING"].includes(await session.pulse()));
			}
			phase = "ALARM";
			clock = target;
			alarms++;
			const result = await session.alarm();
			if (result === "COMPLETE") break;
			assert.equal(result, "SCHEDULED");
			if (state().revision !== revision) {
				phase = "AUDIT";
				assert.equal(state().revision, revision + 1);
				revision++;
				await session.flush();
				if (revision % 48 === 0) progress();
			}
		}
		phase = "CLOSURE";
		const { head, confirmed } = projection();
		const { publications, decisions, sales } = head.state.summary;
		revision = head.state.revision;
		assert(
			confirmed &&
				head.state.code === "COMPLETE" &&
				head.state.owner === null &&
				head.owner === "",
		);
		assert.equal(head.state.inFlight.length, 0);
		assert.equal(await storage.getAlarm(), null);
		assert.deepEqual(
			[revision, publications, decisions, sales],
			[288, 288, 1152, 6],
		);
		assert.equal(globalThis.fetch, intercept);
		assert.equal(calls, decisions + sales);
		assert(alerts > 0);
		const stats = box.summary();
		assert.deepEqual(stats, {
			starts: 1,
			requests: 3 * (publications * 2 + sales),
			marketCalls: calls,
			stopped: true,
		});
		assert.equal(
			storage.db.prepare("PRAGMA integrity_check").get().integrity_check,
			"ok",
		);
		return {
			result: "LOCAL_COMPLETE",
			revision,
			publications,
			decisions,
			sales,
			alarms,
			alerts,
			intercepted: calls,
			engineCalls: stats.requests,
			stopped: stats.stopped,
			seconds: elapsed(),
		};
	} catch (error) {
		progress();
		const code = session?.projection()?.head?.state?.code;
		const safe = (value) =>
			/^[A-Z_]{1,32}$/.test(value) ? value : "UNAVAILABLE";
		console.log(
			JSON.stringify({ journal: safe(code), diagnostic: safe(error.message) }),
		);
		throw error;
	} finally {
		clearTimeout(warning);
		try {
			await session?.stop();
		} finally {
			try {
				await box?.close();
			} finally {
				storage?.close();
				if (dir) await rm(dir, { recursive: true, force: true });
			}
		}
	}
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		assert.equal(process.argv.length, 2);
		process.umask(0o077);
		console.log(JSON.stringify(await run()));
	} catch {
		console.log(JSON.stringify({ result: "LOCAL_FAILED" }));
		process.exitCode = 1;
	}
}
