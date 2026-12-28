import {
	earlyEndpoint,
	earlyHead,
	earlyIdentity,
	earlyLanes,
} from "./early-engine-wire.mjs";
import { createLaneClient } from "./engine.mjs";
import { check } from "./wire.mjs";

const producers = new WeakSet();
const readers = new WeakMap();
export function isEarlyProducer(producer) {
	return producers.has(producer);
}
export function isEarlyReaders(first, second) {
	return readers.has(first) && readers.get(first) === second;
}

// The owner starts a single pinned, network-less instance after admission.
// This attachment can neither start it nor choose a destination.
export function earlyEnginePort(container) {
	check(container?.running === true, "INVALID_CONFIG");
	const port = container.getTcpPort(8080);
	return {
		request(url, init) {
			check(
				container.running === true &&
					url === earlyEndpoint &&
					init.method === "POST" &&
					init.credentials === "omit" &&
					init.redirect === "error",
			);
			return port.fetch(url, init);
		},
		async destroy() {
			await container.destroy();
			check(container.running === false, "UNCERTAIN");
		},
	};
}

// The producer may retire before the last reader. Failure, unlike retirement,
// fences every lane immediately. The final close witnesses container teardown.
export function createEarlyEngines(options) {
	const binding = earlyIdentity(options);
	const { request, destroy } = options;
	check(
		typeof request === "function" && typeof destroy === "function",
		"INVALID_CONFIG",
	);
	let remaining = earlyLanes.length,
		closing;
	function release(name, signal) {
		if (name === "producer") producers.delete(lanes.producer);
		else readers.delete(lanes.first);
		if (--remaining === 0) return destroy(signal);
	}
	function close() {
		closing ??= Promise.all(earlyLanes.map((name) => lanes[name].close())).then(
			() => {},
		);
		return closing;
	}
	const fail = () => {
		void close().catch(() => {});
	};
	const lanes = Object.fromEntries(
		earlyLanes.map((name) => [
			name,
			Object.freeze(
				createLaneClient(
					{ request, destroy: (signal) => release(name, signal) },
					earlyHead(binding, name),
					earlyEndpoint,
					fail,
				),
			),
		]),
	);
	producers.add(lanes.producer);
	readers.set(lanes.first, lanes.second);
	return Object.freeze({ ...lanes, close });
}
