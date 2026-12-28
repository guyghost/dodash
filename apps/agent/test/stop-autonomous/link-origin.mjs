import {
	closeSync,
	fsyncSync,
	lstatSync,
	openSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import {
	autonomousPolicy,
	inspectAutonomousNetwork,
	STOP_DAY,
	verifyAutonomousNetworkDeparture,
} from "@dodash/models";
import { autonomousRequest } from "../../scripts/paper-stop-autonomous-fixture.mjs";
import {
	autonomousMarketBody,
	autonomousMarketUrl,
	readAutonomousMarketBytes,
} from "../../scripts/paper-stop-autonomous-market.mjs";
import {
	decodeCommand,
	encodeCommand,
	linkGroupHash,
	linkKeyHash,
	normalizeLinkCode,
} from "./link-wire.mjs";
import { syntheticNetwork } from "./network-fixture.mjs";
import { createNetworkStore } from "./network-store.mjs";

const check = (ok, code = "MISMATCH") => {
	if (!ok) throw Error(code);
};
const time = (t) => Number.isSafeInteger(t) && t >= 0 && t <= 8640000000000000;

// network-store owns a closed SQLite schema. Bind the adjacent, exclusive
// marker to this file before creating that schema. Even a crash in between
// consumes the session. Reopening the ledger is for inspection only.
function pinSession(db, identity) {
	try {
		const path = db.location();
		check(path && !db.isTransaction);
		const dir = lstatSync(dirname(path)),
			file = lstatSync(path);
		check(
			dir.isDirectory() &&
				(dir.mode & 0o077) === 0 &&
				file.isFile() &&
				file.nlink === 1,
		);
		check(
			!db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() &&
				db.prepare("PRAGMA application_id").get().application_id === 0 &&
				db.prepare("PRAGMA user_version").get().user_version === 0,
		);
		const marker = `${path}.link`;
		const body = JSON.stringify({
			profile: "LINK_LOCAL_V1",
			...identity,
			dev: file.dev,
			ino: file.ino,
		});
		const fd = openSync(marker, "wx", 0o600);
		try {
			writeFileSync(fd, body);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		function verify() {
			try {
				const active = lstatSync(path),
					pin = lstatSync(marker);
				check(
					active.dev === file.dev &&
						active.ino === file.ino &&
						active.nlink === 1 &&
						pin.isFile() &&
						pin.nlink === 1 &&
						(pin.mode & 0o777) === 0o600 &&
						pin.size === Buffer.byteLength(body) &&
						readFileSync(marker, "utf8") === body,
				);
			} catch {
				throw Error("INVALID_JOURNAL");
			}
		}
		verify();
		return verify;
	} catch {
		throw Error("INVALID_JOURNAL");
	}
}

// A delay hook can simulate a cut after dispatch, including one that never
// resolves. The origin veto must still settle the pending read immediately.
async function delayed(afterSend, attempt, signal) {
	signal.throwIfAborted();
	const cancelled = Promise.withResolvers();
	const abort = () => cancelled.reject(Error("STOP"));
	signal.addEventListener("abort", abort, { once: true });
	try {
		await Promise.race([
			cancelled.promise,
			Promise.resolve().then(() => {
				signal.throwIfAborted();
				return afterSend(attempt, signal);
			}),
		]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

export function createLinkOrigin({
	db,
	identity,
	now,
	skewMs,
	watchUntil,
	onSend,
	afterSend,
}) {
	check(
		typeof now === "function" &&
			time(skewMs) &&
			skewMs <= autonomousPolicy.sendMs &&
			time(watchUntil) &&
			[onSend, afterSend].every(
				(f) => f === undefined || typeof f === "function",
			),
		"INVALID_CONFIG",
	);
	encodeCommand(identity, { type: "STOP", code: "STOP" });
	const id = Object.freeze({ ...identity });
	const { proof, target, observe } = syntheticNetwork(skewMs);
	check(id.routeHash === proof.routeHash);
	let last = 0;
	function clock() {
		const at = now();
		check(
			time(at) && at >= last && time(at - skewMs) && time(at + skewMs),
			"INVALID_TIME",
		);
		last = at;
		return at;
	}
	const opened = clock();
	check(
		opened + skewMs < watchUntil &&
			watchUntil <= opened + autonomousPolicy.watchMs,
		"WATCH_LOST",
	);
	const { allocation } = inspectAutonomousNetwork(
		proof,
		target,
		observe(),
		opened - skewMs,
	);
	check(allocation && opened + skewMs < allocation.leaseUntil, "BUDGET");
	const verifyPin = pinSession(db, id);
	const store = createNetworkStore(db, {
		run: target.run,
		routeHash: id.routeHash,
		allocation,
	});
	const controller = new AbortController(),
		{ signal } = controller;
	let veto,
		confirmed = false,
		current;
	function stop(input = "STOP") {
		if (veto) {
			check(confirmed, "UNCERTAIN");
			return veto;
		}
		veto = normalizeLinkCode(input);
		let at;
		try {
			at = clock() - skewMs;
		} catch {
			veto = "INVALID_TIME";
		}
		try {
			veto = store.stop(veto, at);
			confirmed = true;
			return veto;
		} catch {
			throw Error("UNCERTAIN");
		} finally {
			controller.abort();
		}
	}
	function guard() {
		if (veto) throw Error(veto);
		verifyPin();
		const status = store.inspect();
		check(!status.stopped, status.code);
		const at = clock();
		check(at + skewMs < watchUntil, "WATCH_LOST");
		check(at + skewMs < allocation.leaseUntil, "EXPIRED");
		return at;
	}
	function reserve(group) {
		const at = guard(),
			groupHash = linkGroupHash(group);
		const entries = store.reserve(group, at - skewMs);
		check(linkGroupHash(entries) === groupHash);
		const confirmedAt = guard();
		check(
			confirmedAt + skewMs <= entries[0].slotAt + autonomousPolicy.sendMs,
			"EXPIRED",
		);
		current = { groupHash, entries, earliest: confirmedAt - skewMs };
		return { type: "RESERVED", groupHash };
	}
	async function read({ groupHash, attempt: input, dispatchedAt }) {
		check(current?.groupHash === groupHash);
		const attempt = current.entries.find((a) => same(a, input));
		check(attempt);
		check(dispatchedAt >= current.earliest, "INVALID_TIME");
		const keyHash = linkKeyHash(attempt);
		const options = {
			method: "POST",
			redirect: "error",
			credentials: "omit",
			signal,
			body: JSON.stringify(autonomousMarketBody(STOP_DAY.startAt, attempt)),
		};
		const claimedAt = guard();
		check(claimedAt - skewMs >= dispatchedAt, "INVALID_TIME");
		check(store.claim(attempt, claimedAt - skewMs) === true, "UNCERTAIN");
		// The UTC samples are local. Only their lower bounds enter the owner's
		// journal. The complete interval must fit between handoff and +500 ms.
		const sentAt = guard();
		const timing = verifyAutonomousNetworkDeparture(
			attempt,
			dispatchedAt,
			sentAt,
			skewMs,
		);
		check(timing === "VALID", timing);
		const request = autonomousRequest(
			STOP_DAY.startAt,
			() => sentAt,
			() => ({ quantity: 2, stop: 120 }),
		);
		onSend?.(attempt);
		signal.throwIfAborted();
		const response = await request(autonomousMarketUrl, options);
		const bytes = Buffer.from(
			await readAutonomousMarketBytes(response, signal),
		);
		if (afterSend) await delayed(afterSend, attempt, signal);
		guard();
		// No store.confirm: client receipt time is unknowable here. A later
		// reservation may have completed while these bytes were in flight.
		return { type: "RECEIVED", keyHash, sentAt, bytes };
	}
	async function handle(input) {
		try {
			const body = decodeCommand(id, encodeCommand(id, input));
			if (body.type === "STOP")
				return { type: "STOPPED", code: stop(body.code) };
			if (veto) throw Error(veto);
			return body.type === "RESERVE" ? reserve(body.group) : await read(body);
		} catch (error) {
			throw Error(stop(error?.message));
		}
	}
	return Object.freeze({ handle, stop, inspect: store.inspect });
}
