import { fork } from "node:child_process";
import { isDeepStrictEqual as same } from "node:util";
import { ABC_PROTOCOL } from "@dodash/models";
import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

const worker = new URL(
	"./paper-stop-autonomous-engine-worker.mjs",
	import.meta.url,
);
const codes = new Set([
	"INVALID_STEP",
	"INVALID_SOURCE",
	"INVALID_SETTLEMENT",
	"INVALID_JOURNAL",
	"INVALID_TIME",
	"UNSUPPORTED_BOOK",
	"INSUFFICIENT_DEPTH",
	"CONFLICT",
	"MISMATCH",
	"EXPIRED",
	"STOP",
]);
const failure = (code) => Error(codes.has(code) ? code : "INVALID_STEP");
function check(ok, code = "INVALID_STEP") {
	if (!ok) throw failure(code);
}
let loading;
function economy() {
	loading ??= loadShadowEngine().then(
		() => import("../../../packages/backtest/src/autonomous-economy.ts"),
	);
	return loading;
}
function channel() {
	const child = fork(worker, [], {
		execArgv: ["--no-experimental-fetch"],
		env: {},
		stdio: ["ignore", "ignore", "ignore", "ipc"],
		serialization: "advanced",
	});
	const closed = Promise.withResolvers();
	let stopped = false,
		request = null,
		seq = 0;
	function stop(code) {
		if (stopped) return;
		stopped = true;
		if (request) {
			clearTimeout(request.timer);
			request.reject(failure(code));
			request = null;
		}
		if (child.exitCode === null && child.signalCode === null)
			child.kill("SIGKILL");
	}
	child.on("error", () => stop());
	child.once("disconnect", () => stop());
	child.once("close", () => {
		stop();
		closed.resolve();
	});
	child.on("message", (message) => {
		if (!request || message?.id !== request.id || !message.result) {
			stop(message?.code);
			return;
		}
		clearTimeout(request.timer);
		request.resolve(message.result);
		request = null;
	});
	function send(payload) {
		check(!stopped && !request);
		const p = Promise.withResolvers(),
			id = ++seq;
		request = { ...p, id, timer: setTimeout(() => stop("EXPIRED"), 50000) };
		try {
			child.send({ ...payload, id }, (error) => {
				if (error) stop();
			});
		} catch {
			stop();
		}
		return p.promise;
	}
	return {
		send,
		alive: () => !stopped,
		close() {
			stop("STOP");
			return closed.promise;
		},
	};
}

// BOOK is deliberately local: a slow native candidate must not delay a stop.
// The offline child re-prices proven contacts in reception order before its
// next effect. It never trusts a corrected pocket supplied over IPC.
export function createAutonomousEngine() {
	const ipc = channel();
	let prior = null,
		current = null,
		step = null,
		busy = false,
		writing = false,
		observing = false;
	const before = [],
		late = [],
		lastBook = new Map();
	async function candidate(batch) {
		check(ipc.alive() && !busy && !writing && !step && !observing);
		busy = true;
		try {
			const copy = structuredClone(batch);
			const result = await ipc.send({
				kind: "CANDIDATE",
				quotes: before.splice(0),
				batch: copy,
			});
			check(
				ipc.alive() &&
					result.book?.closeAt === copy.close &&
					result.book.revision === (prior?.revision ?? 0) + 1,
			);
			step = result;
			return structuredClone(result);
		} catch (error) {
			await ipc.close();
			throw failure(error?.message);
		} finally {
			busy = false;
		}
	}
	async function book(input) {
		check(ipc.alive() && current && !observing && !writing, "UNSUPPORTED_BOOK");
		observing = true;
		try {
			const quote = structuredClone(input),
				{ productId, receivedAt, raw } = quote;
			const { autonomousSale } = await economy();
			check(ipc.alive(), "STOP");
			const after = receivedAt >= current.closeAt + ABC_PROTOCOL.intervalMs;
			check(after || (!busy && !step && !late.length), "INVALID_TIME");
			check(raw?.time > (lastBook.get(productId) ?? -1), "INVALID_SOURCE");
			const result = autonomousSale(current, quote);
			lastBook.set(productId, raw.time);
			if (result.fill) {
				current = result.book;
				if (after) late.push(quote);
				else {
					prior = current;
					before.push(quote);
				}
			}
			return structuredClone(result);
		} catch (error) {
			await ipc.close();
			throw failure(error?.message);
		} finally {
			observing = false;
		}
	}
	async function publish(result) {
		check(ipc.alive() && step && !writing && !busy && !observing);
		writing = true;
		try {
			check(same(step, result), "MISMATCH");
			const { autonomousPublication } = await economy();
			check(ipc.alive(), "STOP");
			const next = autonomousPublication(prior, current, step);
			const verified = await ipc.send({
				kind: "PUBLISH",
				quotes: late.splice(0),
			});
			check(ipc.alive() && same(next, verified), "MISMATCH");
			prior = current = next;
			step = null;
			return structuredClone(current);
		} catch (error) {
			await ipc.close();
			throw failure(error?.message);
		} finally {
			writing = false;
		}
	}
	return {
		candidate,
		book,
		publish,
		parent: () => structuredClone(prior),
		close: ipc.close,
	};
}
