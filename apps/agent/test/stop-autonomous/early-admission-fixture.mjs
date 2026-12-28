// Offline test harness ONLY. No test key or signer is imported by a Worker.
import {
	autonomousGates,
	autonomousPolicy,
	autonomousReleaseRemoteHash,
	autonomousSharedProfile,
	planAutonomousEarly,
} from "@dodash/models";
import summary from "../../../../docs/operations/evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json" with {
	type: "json",
};

const roles = ["COMMAND", "REMOTE", "CALENDAR", "PILOT", ...autonomousGates];
const utf8 = new TextEncoder();
const hex = (bytes) =>
	Array.from(new Uint8Array(bytes), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
export const canonicalEarly = (value) =>
	JSON.stringify(value, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.keys(v)
						.sort()
						.map((k) => [k, v[k]]),
				)
			: v,
	);
const digest = async (value) =>
	hex(
		await crypto.subtle.digest("SHA-256", utf8.encode(canonicalEarly(value))),
	);
export const remote = {
	verdict: summary.verdict,
	profile: summary.profile,
	origin: "PRIVATE_REPLAY",
	cronAt: summary.cronAt,
	remoteHash: autonomousReleaseRemoteHash,
	exportHash: summary.exportHash,
	sqliteSha256: summary.sqliteSha256,
	root: summary.storage.root,
	sealHash: summary.sealHash,
	finalBookHash: summary.finalBookHash,
	firstReadAt: summary.monitor.firstReadAt,
	secondReadAt: summary.monitor.secondReadAt,
};

export async function earlyDossier(
	qualifiedAt = Date.UTC(2026, 11, 28, 22),
	setup = {},
) {
	const plan = planAutonomousEarly(qualifiedAt, []);
	if (plan === "BLOCKED") throw Error("INVALID_TIME");
	const { run, startAt, leaseUntil } = plan;
	const at = setup.at ?? startAt - 60000,
		owner = setup.owner ?? "early-test-owner",
		workerVersion =
			setup.workerVersion ?? "75d62468-5485-4db8-8ed6-7f57d854c120",
		costLimit = 12;
	const image = setup.image ?? `sha256:${await digest("local-image")}`,
		codeHash = setup.codeHash ?? (await digest("local-code")),
		configHash = setup.configHash ?? (await digest("local-config"));
	const qualificationHash =
		setup.qualificationHash ??
		(await digest({
			workerVersion,
			image,
			codeHash,
			configHash,
			qualifiedAt,
		}));
	const candidate = {
		enabled: true,
		run,
		owner,
		mode: "EARLY",
		qualifiedAt,
		workerVersion,
		image,
		codeHash,
		policy: autonomousPolicy,
		startAt,
		watchUntil: at + 300000,
		leaseUntil,
		costLimit,
	};
	const hash = await digest(candidate),
		manifest = { ...candidate, hash };
	const observed = {
		...autonomousSharedProfile,
		run,
		workerVersion,
		configHash,
		hash,
		qualifiedAt,
		leaseUntil,
		costLimit,
		validFrom: at,
		validUntil: leaseUntil,
		totalCost: 10,
		transportHash: await digest("local-transport"),
	};
	const claims = {
		ARTIFACT: {
			workerVersion,
			image,
			codeHash,
			schema: autonomousPolicy.schema,
		},
		NUMERIC_PARITY: {
			target: true,
			exact: true,
			oracleSha256: autonomousPolicy.oracleSha256,
		},
		WATCH: { independent: true, alertTested: true },
		STOP: { independent: true, durable: true },
		BUDGET: { weighted: true, shared: true, costLimit, parallel: true },
		APPROVAL: { human: true, mode: "EARLY", exclusive: true },
	};
	const keys = {},
		signers = {},
		proofHashes = {},
		reports = {};
	for (const role of roles) {
		const pair = setup.pairs?.[role] ?? (await generateEarlySigner(role));
		keys[role] = pair.entry;
		signers[role] = pair.privateKey;
	}
	for (const gate of autonomousGates) {
		const report =
			gate === "BUDGET"
				? observed
				: {
						gate,
						run,
						hash,
						configHash,
						qualificationHash,
						claims: claims[gate],
						attestationHash: await digest(["test-only", gate]),
						...(gate === "APPROVAL"
							? {
									embargo: true,
									exception: "P1.1b",
									reservations: [],
									operational: true,
								}
							: {}),
					};
		reports[gate] = report;
		proofHashes[gate] = await digest(report);
	}
	const pins = {
		keys,
		workerVersion,
		image,
		codeHash,
		configHash,
		qualifiedAt,
		qualificationHash,
		remote,
		reservations: [],
		observed,
		proofHashes,
	};
	async function packet(challenge, change = () => {}, domain = "P2.1z10-v1") {
		const proofs = {},
			receipts = [];
		for (const gate of autonomousGates) {
			const issuer = keys[gate].issuer;
			const envelope = {
				challenge,
				gate,
				issuer,
				run,
				hash,
				configHash,
				qualificationHash,
				evidence: reports[gate],
			};
			proofs[gate] = canonicalEarly(envelope);
			receipts.push({
				gate,
				issuer,
				run,
				hash,
				verifiedAt: at,
				expiresAt: leaseUntil,
				digest: await digest(envelope),
				claims: claims[gate],
			});
		}
		const dossier = structuredClone({
			challenge,
			manifest,
			remote: "MATCH",
			remoteHash: autonomousReleaseRemoteHash,
			stopDay: "RESERVED",
			pilot: "UNVERIFIED",
			reservations: [],
			qualificationHash,
			configHash,
			receipts,
		});
		await change(dossier, proofs);
		const command = canonicalEarly(dossier),
			signatures = {};
		for (const role of roles) {
			const data = utf8.encode(
				JSON.stringify([domain, role, keys[role].issuer, command]),
			);
			signatures[role] = hex(
				await crypto.subtle.sign("Ed25519", signers[role], data),
			);
		}
		return utf8.encode(canonicalEarly({ command, proofs, signatures }));
	}
	return { owner, pins, at, plan, manifest, packet };
}

export async function generateEarlySigner(role) {
	const pair = await crypto.subtle.generateKey("Ed25519", true, [
		"sign",
		"verify",
	]);
	const entry = {
		issuer: `test-${role}`,
		key: hex(await crypto.subtle.exportKey("raw", pair.publicKey)),
	};
	return { entry, privateKey: pair.privateKey };
}
