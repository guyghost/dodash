// Paid marginal USD per million units, except storage (USD/GB-month) and logs (USD/GB).
// Source and scope: paper-abc-endurance.review.md. Rates are not account evidence.
export const ABC_ENDURANCE_PAID_RATES = Object.freeze({
	workerRequests: 0.3,
	workerCpuMs: 0.02,
	// https://developers.cloudflare.com/observability/pricing/ — assume one full month
	// of logs; apply only headroom common to both ingestion and retention (bytes).
	logBytes: 0.25 + 0.1,
	doRequests: 0.15,
	doGbSeconds: 12.5,
	rowsRead: 0.001,
	rowsWritten: 1,
	storageGbMonths: 0.2,
});
type Unit = keyof typeof ABC_ENDURANCE_PAID_RATES;
export type EnduranceUsage = Record<Unit, number>;
const units = Object.keys(ABC_ENDURANCE_PAID_RATES) as Unit[];
export const ABC_ENDURANCE_NO_ALLOWANCES: Readonly<EnduranceUsage> =
	Object.freeze({
		workerRequests: 0,
		workerCpuMs: 0,
		logBytes: 0,
		doRequests: 0,
		doGbSeconds: 0,
		rowsRead: 0,
		rowsWritten: 0,
		storageGbMonths: 0,
	});

const maxAttempts = 152;
const maxBytes = 16 * 1024 * 1024;
const maxWrites = 25_000;
const maxCpuMs = 20_000;
const doGB = 0.128;
const gb = 1_000_000_000;
const campaign = 8064;
const nonnegative = (x: unknown): x is number =>
	typeof x === "number" && Number.isFinite(x) && x >= 0;
const count = (x: unknown): x is number =>
	nonnegative(x) && Number.isSafeInteger(x);

type Pricing = {
	rates?: Partial<EnduranceUsage>;
	/** Verified remaining units AFTER concurrent consumption. Do not reuse a monthly
	 * allowance across months unless all those months have verified headroom. */
	allowances?: Partial<EnduranceUsage>;
};
type MeasuredUsage = Record<Unit, number | null>;
function price(usage: MeasuredUsage, { rates, allowances }: Pricing) {
	let grossUsd = 0;
	let usd = 0;
	const byUnit = { ...ABC_ENDURANCE_NO_ALLOWANCES };
	for (const unit of units) {
		const amount = usage[unit],
			rate = rates?.[unit],
			available = allowances?.[unit];
		if (
			!nonnegative(rate) ||
			rate === 0 ||
			!nonnegative(available) ||
			!nonnegative(amount)
		)
			return null;
		const perUnit =
			rate /
			(unit === "storageGbMonths" ? 1 : unit === "logBytes" ? gb : 1_000_000);
		grossUsd += amount * perUnit;
		byUnit[unit] = Math.max(0, amount - available) * perUnit;
		usd += byUnit[unit];
	}
	return { usd, grossUsd, byUnit };
}
function missingPricing({ rates, allowances }: Pricing) {
	const missing: string[] = [];
	for (const unit of units) {
		if (!nonnegative(rates?.[unit]) || rates[unit] === 0)
			missing.push(`rates.${unit}`);
		if (!nonnegative(allowances?.[unit])) missing.push(`allowances.${unit}`);
	}
	return missing;
}

/** Stress F2 at the suspension thresholds, with a non-hibernating DO for the
 * full token lifetime and the entire final DB retained. Not a provider cap. */
export function estimatePaperAbcEndurance(
	input: Pricing & {
		workerRequests: number;
		logBytes: number;
		rowsRead: number;
		retentionMonths: number;
	},
) {
	const { workerRequests, logBytes, rowsRead, retentionMonths } = input;
	const missing = missingPricing(input);
	const valid =
		count(workerRequests) &&
		workerRequests >= maxAttempts + 2 &&
		count(logBytes) &&
		logBytes > 0 &&
		count(rowsRead) &&
		rowsRead > 0 &&
		count(retentionMonths) &&
		retentionMonths > 0;
	if (!valid) missing.push("limits");
	const usage = valid
		? {
				workerRequests,
				workerCpuMs: workerRequests * maxCpuMs,
				logBytes,
				doRequests: maxAttempts,
				doGbSeconds: 3600 * doGB,
				rowsRead,
				rowsWritten: maxWrites,
				storageGbMonths: (maxBytes / gb) * retentionMonths,
			}
		: null;
	const cost = usage && price(usage, input);
	const verdict = !cost ? "INCOMPLETE" : cost.usd > 1 ? "FAIL" : "PASS";
	return { verdict, usage, cost, missing } as const;
}

const fields = [
	"workerCpuMs",
	"doCpuMs",
	"doDurationMs",
	"clientMs",
	"rowsRead",
	"rowsWritten",
	"dbBytes",
	"rowBytes",
	"stateBytes",
	"logBytes",
] as const;
type Field = (typeof fields)[number];
export type EnduranceSample = {
	version: string;
	invocation: string;
	revision: number;
	kind: "INITIAL" | "NOMINAL" | "INCIDENT" | "CONTROL";
} & Partial<Record<Field, number | null>>;
export type EnduranceCoverage = {
	version: string;
	commits: number;
	decisions: number;
	snapshots: number;
	parity: boolean;
	recovery: boolean;
	pause: boolean;
	stop: boolean;
	cleanup: boolean;
	unexpectedErrors: number;
	indexesIncluded: boolean;
	remotePeakBytes: number | null;
	retentionMonths: number;
	elapsedMs: number;
};

function distribution(values: number[]) {
	values.sort((a, b) => a - b);
	const rank = (p: number) => values[Math.ceil(values.length * p) - 1] ?? null;
	return {
		count: values.length,
		median: rank(0.5),
		p95: rank(0.95),
		p99: rank(0.99),
		max: rank(1),
	};
}
function describe(samples: readonly EnduranceSample[]) {
	const stats = {} as Record<Field, ReturnType<typeof distribution>>;
	for (const field of fields)
		stats[field] = distribution(samples.map((s) => s[field]).filter(count));
	return { count: samples.length, ...stats };
}

// Missing inputs propagate per dimension. SQL rows are invocation deltas
// including index maintenance, not statement counts. DO CPU is not Worker CPU.
function scenario(
	total: (field: Field) => number | null,
	requests: number,
	dbBytes: number,
	months: number,
	wallMs: number,
	pricing: Pricing,
) {
	const durationMs = total("doDurationMs");
	const rowsRead = total("rowsRead"),
		rowsWritten = total("rowsWritten");
	const usage = {
		workerRequests: requests,
		workerCpuMs: total("workerCpuMs"),
		logBytes: total("logBytes"),
		doRequests: requests,
		doGbSeconds: durationMs === null ? null : (durationMs / 1000) * doGB,
		rowsRead: rowsRead === null ? null : Math.ceil(rowsRead),
		rowsWritten: rowsWritten === null ? null : Math.ceil(rowsWritten),
		storageGbMonths: (dbBytes / gb) * months,
	};
	const awake = {
		...usage,
		doGbSeconds: (Math.max(wallMs, durationMs ?? wallMs) / 1000) * doGB,
	};
	return {
		dbBytes,
		durationMs,
		doCpuMs: total("doCpuMs"),
		hibernating: { usage, cost: price(usage, pricing) },
		alwaysAwake: { usage: awake, cost: price(awake, pricing) },
	};
}

function sum(samples: readonly EnduranceSample[], field: Field) {
	let total = 0;
	for (const sample of samples) {
		const value = sample[field];
		if (!count(value)) return null;
		total += value;
	}
	return total;
}

function project(
	samples: readonly EnduranceSample[],
	nominal: readonly EnduranceSample[],
	months: number,
	elapsedMs: number,
	pricing: Pricing,
) {
	const first = samples[0]!;
	const latest = nominal.at(-1)!;
	function extrapolate(
		block: readonly EnduranceSample[],
		anchor: EnduranceSample,
	) {
		const increment =
			Math.max(0, latest.dbBytes! - anchor.dbBytes!) /
			(latest.revision - anchor.revision);
		const dbBytes = Math.ceil(first.dbBytes! + (campaign - 1) * increment);
		const total = (field: Field) => {
			const initial = first[field],
				recurring = sum(block, field);
			return count(initial) && recurring !== null
				? initial + ((campaign - 1) * recurring) / block.length
				: null;
		};
		return {
			bytesPerBatch: increment,
			...scenario(
				total,
				campaign,
				dbBytes,
				months,
				campaign * 300_000,
				pricing,
			),
		};
	}
	return {
		f2: scenario(
			(field) => sum(samples, field),
			samples.length,
			Math.max(...samples.map((s) => s.dbBytes!)),
			months,
			elapsedMs,
			pricing,
		),
		observed: extrapolate(nominal, first),
		last32: extrapolate(nominal.slice(-32), nominal.at(-33)!),
	};
}

/** Invocation order is significant: the interrupted attempt at 48 does not
 * consume that revision. The internal acknowledgement at 96 is reconciled in place. */
function completeSeries(samples: readonly EnduranceSample[]) {
	let i = 0;
	const consume = (revision: number, kind: EnduranceSample["kind"]) => {
		const sample = samples[i++];
		return sample?.revision === revision && sample.kind === kind;
	};
	for (let revision = 1; revision <= 144; revision++) {
		if (revision === 48 && !consume(48, "INCIDENT")) return false;
		if (
			!consume(
				revision,
				revision === 1 ? "INITIAL" : revision === 96 ? "INCIDENT" : "NOMINAL",
			)
		)
			return false;
	}
	return (
		consume(144, "CONTROL") && consume(144, "CONTROL") && samples.length === i
	);
}

export function summarizePaperAbcEndurance(
	input: Pricing & {
		samples: readonly EnduranceSample[];
		coverage: Partial<EnduranceCoverage>;
	},
) {
	const { samples, coverage: c } = input;
	const missing = missingPricing(input);
	const failures: string[] = [];
	const nominal = samples.filter((s) => s.kind === "NOMINAL");
	const metrics = {
		parity: c.parity ?? null,
		remotePeakBytes:
			count(c.remotePeakBytes) && c.remotePeakBytes > 0
				? c.remotePeakBytes
				: null,
		unexpectedErrors: c.unexpectedErrors ?? null,
		repetitions:
			samples.filter((s) => s.kind !== "CONTROL").length -
			new Set(
				samples.filter((s) => s.kind !== "CONTROL").map((s) => s.revision),
			).size,
		all: describe(samples),
		initial: describe(samples.filter((s) => s.kind === "INITIAL")),
		incidents: describe(samples.filter((s) => s.kind === "INCIDENT")),
		controls: describe(samples.filter((s) => s.kind === "CONTROL")),
		nominal: describe(nominal),
		first32: describe(nominal.slice(0, 32)),
		last32: describe(nominal.slice(-32)),
	};
	const aligned =
		!!c.version?.trim() &&
		samples.every((s) => s.version === c.version && !!s.invocation?.trim()) &&
		new Set(samples.map((s) => s.invocation)).size === samples.length;
	if (!aligned) missing.push("identity");
	const complete = completeSeries(samples);
	if (!complete) missing.push("series");
	for (const [field, limit] of [
		["commits", 144],
		["decisions", 1728],
		["snapshots", 580],
	] as const) {
		if ((c[field] ?? 0) > limit) failures.push(field);
		else if (c[field] !== limit) missing.push(field);
	}
	if (c.parity === false) failures.push("parity");
	else if (c.parity !== true) missing.push("parity");
	if (c.cleanup !== true) failures.push("cleanup");
	if (!count(c.unexpectedErrors)) missing.push("unexpectedErrors");
	else if (c.unexpectedErrors > 0) failures.push("unexpectedErrors");
	for (const key of ["recovery", "pause", "stop", "indexesIncluded"] as const)
		if (c[key] !== true) missing.push(key);
	if (metrics.remotePeakBytes === null) missing.push("remotePeakBytes");
	if (samples.length > maxAttempts) failures.push("attempts");
	const { elapsedMs, retentionMonths } = c;
	if (!count(elapsedMs) || elapsedMs === 0) missing.push("elapsedMs");
	else if (elapsedMs > 45 * 60_000) failures.push("elapsedMs");
	if (!count(retentionMonths) || retentionMonths === 0)
		missing.push("retentionMonths");
	const absent = fields.filter(
		(field) => metrics.all[field].count !== samples.length || !samples.length,
	);
	missing.push(...absent);
	const limits = {
		workerCpuMs: maxCpuMs,
		doCpuMs: maxCpuMs,
		clientMs: 30_000,
		dbBytes: maxBytes,
		rowBytes: 1_950_000,
	};
	for (const field of Object.keys(limits) as (keyof typeof limits)[]) {
		if ((metrics.all[field].max ?? -1) >= limits[field]) failures.push(field);
	}
	if (
		samples.reduce(
			(n, s) => (count(s.rowsWritten) ? n + s.rowsWritten : n),
			0,
		) >= maxWrites
	)
		failures.push("rowsWritten");
	if ((metrics.nominal.doDurationMs.p95 ?? -1) >= 15_000)
		failures.push("doDurationP95");
	if ((metrics.nominal.doCpuMs.p95 ?? -1) >= 10_000) failures.push("doCpuP95");
	const projection =
		complete &&
		aligned &&
		c.indexesIncluded === true &&
		!absent.includes("dbBytes") &&
		count(elapsedMs) &&
		elapsedMs > 0 &&
		count(retentionMonths) &&
		retentionMonths > 0
			? project(samples, nominal, retentionMonths, elapsedMs, input)
			: null;
	const cost = projection?.f2.alwaysAwake.cost;
	// Missing non-billable telemetry cannot erase a measured overrun.
	if (cost && cost.usd > 1) failures.push("budget");
	const verdict = failures.length
		? "FAIL"
		: missing.length
			? "INCOMPLETE"
			: "PASS";
	return { verdict, metrics, projection, missing, failures } as const;
}
