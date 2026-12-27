import {
	continuousBatch,
	resolvePaperStopMarket,
	STOP_DAY,
	validateMarketGrid,
} from "@dodash/models";

const { products, intervalMs, warmup } = STOP_DAY;
const day = 86400000;
const validStart = (startAt) =>
	Number.isSafeInteger(startAt) &&
	startAt >= warmup * intervalMs &&
	startAt % day === 0;
function requireThat(ok, code = "INVALID_SOURCE") {
	if (!ok) throw Error(code);
}
function windowAt(startAt, revision) {
	const close = startAt + revision * intervalMs;
	requireThat(
		validStart(startAt) &&
			Number.isSafeInteger(revision) &&
			revision >= 1 &&
			Number.isSafeInteger(close) &&
			close <= 8640000000000000,
	);
	const count = revision === 1 ? warmup + 1 : 2;
	return { close, count, startTime: close - count * intervalMs };
}
const fields = ["o", "h", "l", "c", "v"];
function validateRaw(rows, coin, window) {
	requireThat(Array.isArray(rows) && rows.length === window.count);
	for (const [index, row] of rows.entries()) {
		const start = window.startTime + index * intervalMs;
		requireThat(
			row &&
				Object.keys(row).length === 10 &&
				row.t === start &&
				row.T === start + intervalMs - 1 &&
				row.s === coin &&
				row.i === "5m" &&
				Number.isSafeInteger(row.n) &&
				row.n >= 0 &&
				fields.every(
					(k) => typeof row[k] === "string" && /^\d+(?:\.\d+)?$/.test(row[k]),
				),
		);
	}
}
function decode(rows, coin, window) {
	validateRaw(rows, coin, window);
	return rows.map((row) => {
		const [open, high, low, close, volume] = fields.map((k) => Number(row[k]));
		return { start: row.t, open, high, low, close, volume };
	});
}
export function autonomousBatch(startAt, revision, raw, previous = null) {
	const window = windowAt(startAt, revision);
	requireThat(
		Array.isArray(raw) &&
			raw.length === 4 &&
			(revision === 1
				? previous === null
				: Array.isArray(previous) && previous.length === 4),
	);
	// The identical raw connector (including trade count and decimal spelling)
	// must be checked before either side is coerced to numeric OHLCV.
	if (previous)
		for (const i of products.keys())
			requireThat(
				Array.isArray(previous[i]) &&
					previous[i].length === (revision === 2 ? warmup + 1 : 2) &&
					Array.isArray(raw[i]) &&
					JSON.stringify(raw[i][0]) === JSON.stringify(previous[i].at(-1)),
			);
	const batch = continuousBatch(
		products.map((productId, i) => ({
			productId,
			candles: decode(raw[i], productId.slice(0, -4), window),
		})),
	);
	requireThat(
		validateMarketGrid(
			{ products, firstClose: startAt + intervalMs, endAt: window.close },
			batch,
			window.close,
		) === "BATCH_READY",
	);
	return batch;
}

function body(startAt, { family, productId, revision, slotAt }) {
	const coin = productId.slice(0, -4);
	if (family === "L2") return { type: "l2Book", coin };
	const { close, startTime } = windowAt(startAt, revision);
	requireThat(slotAt === close + 60000, "INVALID_TIME");
	return {
		type: "candleSnapshot",
		req: { coin, interval: "5m", startTime, endTime: close - 1 },
	};
}

// The journal owns the global veto and the weighted/IP budget. Rebuild the
// local ceilings from all durable attempts on recovery; never refund a miss.
function limits(startAt, history) {
	const budget = {
		recent: { L2: [], CANDLE: [] },
		last: new Map(),
		totals: new Map(),
	};
	function debit(
		{ recent, last, totals },
		{ family, productId, slotAt, revision, reservedAt, sentAt = reservedAt },
	) {
		requireThat(
			products.includes(productId) && (family === "L2" || family === "CANDLE"),
			"INVALID_JOURNAL",
		);
		const candle = family === "CANDLE";
		requireThat(
			Number.isSafeInteger(slotAt) &&
				slotAt % 5000 === 0 &&
				slotAt >= startAt + intervalMs + 60000 &&
				Number.isSafeInteger(reservedAt) &&
				reservedAt >= slotAt &&
				Number.isSafeInteger(sentAt) &&
				sentAt >= reservedAt &&
				sentAt <= slotAt + 500,
			"INVALID_TIME",
		);
		const key = `${family}:${productId}`;
		requireThat((last.get(key) ?? 0) < slotAt, "BUDGET");
		last.set(key, slotAt);
		const rolling = recent[family].filter((t) => t > sentAt - 60000);
		requireThat(
			rolling.length < (candle ? products.length : STOP_DAY.maxL2PerMinute),
			"BUDGET",
		);
		rolling.push(sentAt);
		recent[family] = rolling;
		// A candle belongs to its decision day, including the final midnight close.
		const index = Math.floor((slotAt - startAt - (candle ? 60001 : 0)) / day);
		const total = totals.get(index) ?? { candles: 0, rows: 0, books: 0 };
		if (candle) {
			total.candles++;
			total.rows += revision === 1 ? warmup + 1 : 2;
		} else total.books++;
		requireThat(
			total.candles <= STOP_DAY.maxCandlePosts &&
				total.rows <= STOP_DAY.maxCandleRows &&
				total.books <= STOP_DAY.maxL2Reads,
			"BUDGET",
		);
		totals.set(index, total);
	}
	for (const a of history) debit(budget, a);
	return {
		preflight(group, now) {
			// Prevent partial dispatch when the final member exceeds a shared limit.
			const copy = structuredClone(budget);
			for (const a of group) debit(copy, { ...a, sentAt: now });
		},
		debit(a, sentAt) {
			debit(budget, { ...a, sentAt });
		},
	};
}

// Six requests may be waiting for response headers, not eight. A connection
// only changes hands after headers; never record a departure while queued.
function connections(limit) {
	let active = 0;
	const waiting = [];
	return {
		async acquire() {
			if (active < limit) active++;
			else await new Promise((resolve) => waiting.push(resolve));
		},
		release() {
			if (waiting.length) waiting.shift()();
			else active--;
		},
	};
}
async function read(response, signal) {
	if (response.status !== 200 || response.redirected || !response.body) {
		void response.body?.cancel().catch(() => {});
		throw Error("INCOMPLETE");
	}
	const reader = response.body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	const bytes = new Uint8Array(256 * 1024);
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			requireThat(
				value instanceof Uint8Array && size + value.length <= bytes.length,
			);
			bytes.set(value, size);
			size += value.length;
		}
		return JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
		);
	} catch {
		cancel();
		throw Error("INVALID_SOURCE");
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

const codes = new Set([
	"STOP",
	"RATE_LIMIT",
	"INVALID_JOURNAL",
	"BUDGET",
	"INCOMPLETE",
	"INVALID_SOURCE",
	"INVALID_TIME",
	"WATCH_LOST",
	"EXPIRED",
]);
// No ambient fetch: the only local capability is the injected request. The
// owner reserves the complete vector in one durable transaction, synchronizes
// and rereads it, then supplies a synchronous veto check before each effect.
export function createAutonomousMarket({
	startAt,
	request,
	now,
	reserve,
	check,
	history = [],
	otherConnections = 0,
	prioritizeBooks = false,
}) {
	requireThat(
		validStart(startAt) &&
			Number.isSafeInteger(otherConnections) &&
			otherConnections >= 0 &&
			otherConnections < 6 &&
			[request, now, reserve, check].every((fn) => typeof fn === "function"),
		"INVALID_CONFIG",
	);
	const controller = new AbortController(),
		{ signal } = controller;
	const budget = limits(startAt, history),
		pool = connections(6 - otherConnections),
		busy = new Set(),
		books = new Map();
	let reason = null;
	function close(code = "STOP") {
		reason ??= codes.has(code) ? code : "STOP";
		controller.abort();
	}
	function guard() {
		if (reason) throw Error(reason);
	}
	async function perform(attempt, ready, options) {
		const { slotAt, productId, family } = attempt;
		const candle = family === "CANDLE";
		let timer;
		const stopped = Promise.withResolvers();
		const stop = () => stopped.reject(Error(reason));
		signal.addEventListener("abort", stop, { once: true });
		const deadline = (ms) => {
			clearTimeout(timer);
			timer = setTimeout(() => close("INCOMPLETE"), Math.max(1, ms + 1));
		};
		try {
			guard();
			deadline(slotAt + 500 - now());
			await Promise.race([ready, stopped.promise]);
			guard();
			await Promise.race([pool.acquire(), stopped.promise]);
			guard();
			let response, sentAt;
			try {
				requireThat(check(attempt) === true, "STOP");
				guard();
				sentAt = now();
				requireThat(
					Number.isSafeInteger(sentAt) &&
						sentAt >= attempt.reservedAt &&
						sentAt <= slotAt + 500,
					"INVALID_TIME",
				);
				budget.debit(attempt, sentAt);
				deadline(candle ? 30000 : slotAt + 2000 - sentAt);
				const pending = request("https://api.hyperliquid.xyz/info", options);
				response = await Promise.race([pending, stopped.promise]);
				if (response.status === 429) {
					close("RATE_LIMIT");
					void response.body?.cancel().catch(() => {});
				}
				guard();
			} finally {
				pool.release();
			}
			const raw = await Promise.race([read(response, signal), stopped.promise]);
			guard();
			const receivedAt = now();
			requireThat(
				Number.isSafeInteger(receivedAt) && receivedAt >= sentAt,
				"INVALID_TIME",
			);
			requireThat(
				receivedAt <= (candle ? sentAt + 30000 : slotAt + 2000),
				"INCOMPLETE",
			);
			const result = { productId, receivedAt, raw, sentAt, slotAt };
			if (candle) {
				// Do not decode a connector until autonomousBatch has compared the
				// previous raw row. An incomplete result can never enter the engine.
				validateRaw(
					raw,
					productId.slice(0, -4),
					windowAt(startAt, attempt.revision),
				);
			} else {
				const quote = resolvePaperStopMarket({
					...result,
					coin: productId.slice(0, -4),
					quantity: null,
					previousBookAt: books.get(productId) ?? null,
				});
				requireThat(quote.ok);
				books.set(productId, quote.bookAt);
			}
			return result;
		} catch (error) {
			close(codes.has(error?.message) ? error.message : "INCOMPLETE");
			throw Error(reason);
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
			busy.delete(`${family}:${productId}`);
		}
	}
	function dispatch(entries) {
		guard();
		requireThat(
			Array.isArray(entries) && entries.length >= 1 && entries.length <= 8,
			"INVALID_JOURNAL",
		);
		const group = entries.map((a) => Object.freeze({ ...a }));
		const candles = group.filter((a) => a.family === "CANDLE");
		requireThat(
			!candles.length ||
				(candles.length === 4 &&
					candles.every((a, i) => a.productId === products[i])),
			"INVALID_JOURNAL",
		);
		const keys = new Set();
		const options = group.map((a) => {
			const key = `${a.family}:${a.productId}`;
			requireThat(!keys.has(key) && !busy.has(key), "BUDGET");
			keys.add(key);
			requireThat(
				a.slotAt === group[0].slotAt &&
					a.reservedAt === group[0].reservedAt &&
					Number.isSafeInteger(a.generation) &&
					a.generation > 0 &&
					a.generation === group[0].generation &&
					typeof a.parentHash === "string" &&
					/^[a-f0-9]{64}$/.test(a.parentHash) &&
					a.parentHash === group[0].parentHash &&
					Number.isSafeInteger(a.revision) &&
					a.revision >= 1 &&
					products.includes(a.productId) &&
					["L2", "CANDLE"].includes(a.family),
				"INVALID_JOURNAL",
			);
			return {
				method: "POST",
				headers: { "content-type": "application/json" },
				redirect: "error",
				credentials: "omit",
				signal,
				body: JSON.stringify(body(startAt, a)),
			};
		});
		for (const key of keys) busy.add(key);
		const ready = (async () => {
			let rows;
			try {
				rows = await reserve(Object.freeze(group));
			} catch (e) {
				throw Error(codes.has(e?.message) ? e.message : "INVALID_JOURNAL");
			}
			requireThat(
				JSON.stringify(rows) === JSON.stringify(group),
				"INVALID_JOURNAL",
			);
			budget.preflight(group, now());
		})();
		// Keep the journal and returned promises in the owner's canonical order.
		const order = [...group.keys()];
		if (prioritizeBooks)
			order.sort(
				(i, j) =>
					Number(group[i].family === "CANDLE") -
					Number(group[j].family === "CANDLE"),
			);
		const results = [];
		for (const i of order) results[i] = perform(group[i], ready, options[i]);
		return results;
	}
	return { dispatch, close };
}
