// Private owner only. No signing, default keys, simulation switch or network.
import {
	autonomousGates,
	autonomousReleaseRemoteHash,
	inspectAutonomousSharedNetwork,
	planAutonomousEarly,
	preparePaperStopAutonomous,
} from "@dodash/models";

const domain = "P2.1z10-v1";
const roles = ["COMMAND", "REMOTE", "CALENDAR", "PILOT", ...autonomousGates];
const bindings = new WeakMap();
const fresh = new WeakMap();
const encoder = new TextEncoder();
const limit = 256 * 1024;
const check = (ok) => {
	if (!ok) throw Error("BLOCKED");
};
const validHash = (v) =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v) && v !== "0".repeat(64);
const id = (v) =>
	typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
function exact(value, keys) {
	check(
		value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.keys(value).length === keys.length &&
			keys.every((k) => Object.hasOwn(value, k)),
	);
}
function canonical(value) {
	return JSON.stringify(value, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.keys(v)
						.sort()
						.map((k) => [k, v[k]]),
				)
			: v,
	);
}
function parse(text, max = limit) {
	check(
		typeof text === "string" &&
			text.length <= max &&
			encoder.encode(text).length <= max,
	);
	const value = JSON.parse(text);
	check(canonical(value) === text);
	return value;
}
function freeze(value) {
	if (value && typeof value === "object") {
		for (const field of Object.values(value)) freeze(field);
		Object.freeze(value);
	}
	return value;
}
function hex(buffer) {
	return Array.from(new Uint8Array(buffer), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}
function raw(value, size) {
	check(
		typeof value === "string" &&
			value.length === size * 2 &&
			/^[a-f0-9]+$/.test(value),
	);
	return Uint8Array.from(value.match(/../g), (s) => Number.parseInt(s, 16));
}
async function sha(text) {
	return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

// The full private P2.1y2 replay projection pinned by the release reducer,
// not just the public summary hash or a remote verdict supplied in a command.
const replayHash =
	"7a7d15a78611eb77277a5bd909a259a8f5b69f4c3111305105b0212ef0bbf50e";
async function pin(owner, pins) {
	check(id(owner) && pins);
	const p = freeze(parse(canonical(structuredClone(pins))));
	exact(p, [
		"keys",
		"configHash",
		"codeHash",
		"image",
		"workerVersion",
		"qualifiedAt",
		"qualificationHash",
		"remote",
		"reservations",
		"observed",
		"proofHashes",
	]);
	check(
		validHash(p.configHash) &&
			validHash(p.codeHash) &&
			validHash(p.qualificationHash) &&
			typeof p.image === "string" &&
			p.image.startsWith("sha256:") &&
			validHash(p.image.slice(7)),
	);
	check(
		typeof p.workerVersion === "string" &&
			/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
				p.workerVersion,
			),
	);
	check((await sha(canonical(p.remote))) === replayHash);
	check(Array.isArray(p.reservations) && p.reservations.length <= 128);
	for (const item of p.reservations) exact(item, ["archiveStart", "lastDueAt"]);
	const plan = planAutonomousEarly(p.qualifiedAt, p.reservations);
	check(plan !== "BLOCKED");
	exact(p.keys, roles);
	exact(p.proofHashes, autonomousGates);
	const keys = new Set(),
		issuers = new Set();
	const trust = [];
	for (const role of roles) {
		const entry = p.keys[role];
		exact(entry, ["key", "issuer"]);
		const { key, issuer } = entry;
		check(
			id(issuer) && validHash(key) && !keys.has(key) && !issuers.has(issuer),
		);
		keys.add(key);
		issuers.add(issuer);
		trust.push({
			role,
			issuer,
			key: await crypto.subtle.importKey(
				"raw",
				raw(key, 32),
				{ name: "Ed25519" },
				false,
				["verify"],
			),
		});
	}
	const hashes = Object.values(p.proofHashes);
	check(hashes.every(validHash) && new Set(hashes).size === hashes.length);
	const seal = await sha(canonical([domain, owner, p]));
	return { p, plan, seal, trust, owner };
}

async function verify(packet, challenge, { p, plan, trust, owner }, at) {
	exact(packet, ["command", "proofs", "signatures"]);
	const { command, proofs, signatures } = packet;
	exact(signatures, roles);
	exact(proofs, autonomousGates);
	const d = parse(command, 65536);
	exact(d, [
		"manifest",
		"challenge",
		"remote",
		"remoteHash",
		"stopDay",
		"pilot",
		"reservations",
		"receipts",
		"qualificationHash",
		"configHash",
	]);
	check(
		d.challenge === challenge &&
			d.remote === "MATCH" &&
			d.remoteHash === autonomousReleaseRemoteHash &&
			d.stopDay === "RESERVED" &&
			d.pilot === "UNVERIFIED" &&
			d.qualificationHash === p.qualificationHash &&
			d.configHash === p.configHash &&
			canonical(d.reservations) === canonical(p.reservations),
	);
	const m = d.manifest;
	exact(
		m,
		"enabled run owner mode hash workerVersion image codeHash policy startAt watchUntil leaseUntil costLimit qualifiedAt".split(
			" ",
		),
	);
	const { hash, ...candidate } = m;
	check(
		m.mode === "EARLY" &&
			m.owner === owner &&
			m.run === plan.run &&
			m.startAt === plan.startAt &&
			m.qualifiedAt === p.qualifiedAt &&
			m.codeHash === p.codeHash &&
			m.workerVersion === p.workerVersion &&
			m.image === p.image &&
			hash === (await sha(canonical(candidate))),
	);
	for (const { role, key, issuer } of trust) {
		const bytes = encoder.encode(
			JSON.stringify([domain, role, issuer, command]),
		);
		check(
			await crypto.subtle.verify(
				"Ed25519",
				key,
				raw(signatures[role], 64),
				bytes,
			),
		);
	}
	const receipts = [];
	let allocation;
	check(
		Array.isArray(d.receipts) && d.receipts.length === autonomousGates.length,
	);
	for (const r of d.receipts) {
		exact(
			r,
			"gate run hash issuer digest verifiedAt expiresAt claims".split(" "),
		);
		const { gate, issuer } = r;
		check(
			autonomousGates.includes(gate) &&
				issuer === p.keys[gate].issuer &&
				!receipts.some((v) => v.gate === gate),
		);
		const text = proofs[gate],
			report = parse(text, 16384);
		// The issuer's receipt binds the entire proof envelope. The evidence itself
		// must also equal the independently verified digest for this exact target.
		exact(report, [
			"challenge",
			"gate",
			"issuer",
			"run",
			"hash",
			"configHash",
			"qualificationHash",
			"evidence",
		]);
		check(
			report.challenge === challenge &&
				report.gate === gate &&
				report.issuer === issuer &&
				report.run === m.run &&
				report.hash === hash &&
				report.configHash === p.configHash &&
				report.qualificationHash === p.qualificationHash &&
				(await sha(text)) === r.digest,
		);
		const evidence = report.evidence;
		check(
			evidence &&
				typeof evidence === "object" &&
				!Array.isArray(evidence) &&
				Object.keys(evidence).length &&
				(await sha(canonical(evidence))) === p.proofHashes[gate],
		);
		if (gate === "BUDGET") {
			const { run, workerVersion, leaseUntil, costLimit, qualifiedAt } = m;
			const target = {
				run,
				hash,
				workerVersion,
				configHash: p.configHash,
				leaseUntil,
				costLimit,
				qualifiedAt,
			};
			const checked = inspectAutonomousSharedNetwork(
				evidence,
				target,
				p.observed,
				at,
			);
			check(checked.code === "VERIFIED");
			allocation = checked.allocation;
		} else {
			// A pinned report is not interchangeable between gates, manifests or
			// versions. The pure model also checks the exact required claims.
			const approval =
				gate === "APPROVAL"
					? {
							embargo: true,
							exception: "P1.1b",
							reservations: p.reservations,
							operational: true,
						}
					: {};
			check(
				validHash(evidence.attestationHash) &&
					canonical(evidence) ===
						canonical({
							gate,
							run: m.run,
							hash,
							qualificationHash: p.qualificationHash,
							configHash: p.configHash,
							claims: r.claims,
							attestationHash: evidence.attestationHash,
							...approval,
						}),
			);
		}
		receipts.push({ ...r, origin: "PRIVATE_VERIFIED" });
	}
	const {
		remote,
		remoteHash,
		pilot,
		stopDay,
		reservations,
		configHash,
		qualificationHash,
	} = d;
	const evidence = {
		candidate: JSON.stringify(m),
		remote,
		remoteHash,
		pilot,
		stopDay,
		reservations,
		receipts,
	};
	check(allocation && preparePaperStopAutonomous(m, evidence, at) === "READY");
	return {
		event: { type: "ARM", manifest: m, evidence, authenticated: true, now: at },
		payload: { challenge, configHash, qualificationHash, allocation },
		plan,
	};
}

// The SQL singleton is never reset, even after an uncertain post-commit sync.
// A different owner, trust source, qualified version or plan cannot take it over.
export function createEarlyAdmission({ storage, owner, pins, now } = {}) {
	const trusted = pin(owner, pins).catch(() => null);
	const sql = (q, ...args) => storage.sql.exec(q, ...args);
	const read = () => {
		const rows = sql(
			"SELECT id,seal,challenge,issued,spent,consumed,packet,instr(packet,char(0)) OR instr(challenge,char(0)) OR instr(seal,char(0)) OR instr(spent,char(0)) AS nul FROM early_admission LIMIT 2",
		).toArray();
		check(rows.length <= 1);
		return rows[0];
	};
	function current(t, at) {
		check(
			Number.isSafeInteger(at) &&
				at >= t.plan.qualifiedAt &&
				at < t.plan.startAt,
		);
		const r = read();
		check(
			r?.id === 1 &&
				r.nul === null &&
				r.seal === t.seal &&
				validHash(r.challenge) &&
				r.spent === null &&
				r.consumed === null &&
				r.packet === null &&
				Number.isSafeInteger(r.issued) &&
				r.issued >= t.plan.qualifiedAt &&
				r.issued <= at,
		);
		return r;
	}
	async function challenge() {
		try {
			const t = await trusted;
			check(t);
			const at = now();
			const row = storage.transactionSync(() => {
				const tables = sql(
					"SELECT name FROM sqlite_master WHERE name IN ('early_admission','aj_head')",
				).toArray();
				// Never reseed a missing singleton, or promote a simulation database.
				if (!tables.length) {
					sql(
						"CREATE TABLE early_admission(id INTEGER PRIMARY KEY CHECK(id=1),seal TEXT NOT NULL,challenge TEXT NOT NULL,issued INTEGER NOT NULL,spent TEXT,consumed INTEGER,packet TEXT) STRICT",
					);
					sql(
						"INSERT INTO early_admission VALUES(1,?,?,?,NULL,NULL,NULL)",
						t.seal,
						hex(crypto.getRandomValues(new Uint8Array(32))),
						at,
					);
				} else
					check(tables.length === 1 && tables[0].name === "early_admission");
				return current(t, at);
			});
			await storage.sync();
			const end = now();
			check(end >= at && canonical(row) === canonical(current(t, end)));
			return row.challenge;
		} catch {
			return null;
		}
	}
	async function admit(bytes) {
		try {
			// Snapshot the bounded bytes before the first await. Reject malformed UTF-8,
			// BOMs, duplicate keys, alternate serialization or extra command fields.
			check(
				bytes instanceof Uint8Array &&
					bytes.byteLength > 0 &&
					bytes.byteLength <= limit,
			);
			const text = new TextDecoder("utf-8", {
				fatal: true,
				ignoreBOM: true,
			}).decode(new Uint8Array(bytes));
			const packet = parse(text);
			const t = await trusted;
			check(t);
			const at = now();
			const row = current(t, at);
			const result = await verify(packet, row.challenge, t, at);

			const { manifest, evidence } = result.event;
			const time = () => {
				const stamp = now();
				check(
					stamp >= at &&
						preparePaperStopAutonomous(manifest, evidence, stamp) === "READY",
				);
				return stamp;
			};
			const consumed = time();
			const spent = await sha(
				canonical([domain, row.seal, row.issued, consumed, text]),
			);
			const commit = storage.transactionSync(() => {
				const stamp = time();
				check(
					stamp >= consumed && canonical(row) === canonical(current(t, stamp)),
				);
				check(
					sql(
						"UPDATE early_admission SET spent=?,consumed=?,packet=? WHERE id=1 AND seal=? AND challenge=? AND spent IS NULL",
						spent,
						consumed,
						text,
						t.seal,
						row.challenge,
					).rowsWritten === 1,
				);
				return stamp;
			});
			await storage.sync();
			const end = time();
			check(
				end >= commit &&
					canonical(read()) ===
						canonical({ ...row, spent, consumed, packet: text, nul: 0 }),
			);
			result.event.now = consumed;
			bindings.set(freeze(result), storage);
			const expected = canonical({
				...row,
				spent,
				consumed,
				packet: text,
				nul: 0,
			});
			fresh.set(result, () => canonical(read()) === expected);
			return result;
		} catch {
			return null;
		}
	}
	async function restore() {
		try {
			const t = await trusted;
			check(t);
			const row = read();
			const { id, seal, challenge, issued, spent, consumed, packet, nul } = row;
			const at = now();
			check(
				id === 1 &&
					seal === t.seal &&
					validHash(challenge) &&
					validHash(spent) &&
					nul === 0 &&
					typeof packet === "string" &&
					packet.length <= limit &&
					Number.isSafeInteger(issued) &&
					issued >= t.plan.qualifiedAt &&
					Number.isSafeInteger(consumed) &&
					consumed >= issued &&
					Number.isSafeInteger(at) &&
					at >= consumed &&
					at < t.plan.leaseUntil,
			);
			check(
				spent ===
					(await sha(canonical([domain, seal, issued, consumed, packet]))),
			);
			const result = await verify(parse(packet), challenge, t, consumed);
			const end = now();
			check(
				Number.isSafeInteger(end) &&
					end >= at &&
					end < t.plan.leaseUntil &&
					canonical(read()) === canonical(row),
			);
			bindings.set(freeze(result), storage);
			return result;
		} catch {
			return null;
		}
	}
	return Object.freeze({ challenge, admit, restore });
}
export function isEarlyBinding(binding, storage) {
	return !!storage && bindings.get(binding) === storage;
}
export function consumeEarlyGenesis(binding, storage) {
	if (!isEarlyBinding(binding, storage)) return false;
	const unchanged = fresh.get(binding);
	if (!fresh.delete(binding)) return false;
	try {
		return unchanged();
	} catch {
		return false;
	}
}
