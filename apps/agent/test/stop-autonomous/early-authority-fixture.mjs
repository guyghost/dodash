// Local synthetic issuers only. Never import in a Worker or persist signers.

import { hex, roles, sha } from "./early-admission-codec.mjs";
import {
	canonicalEarly,
	earlyDossier,
	generateEarlySigner,
	remote,
} from "./early-admission-fixture.mjs";

const utf8 = new TextEncoder();
const encode = (value) => utf8.encode(canonicalEarly(value));
const hash = (value) => sha(canonicalEarly(value));
const defaultImage =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
export async function earlyAuthoritySigners() {
	const owner = "early-pilot-owner";
	const pairs = {},
		keys = {};
	for (const role of [...roles, "AUDITOR", "OBSERVER"]) {
		const pair = await generateEarlySigner(role);
		pairs[role] = pair;
		keys[role] = pair.entry;
	}
	const pins = structuredClone({ owner, keys });
	async function sign(role, body, domain = "P2.1z10a-v1") {
		const issuer = keys[role].issuer;
		const signature = hex(
			await crypto.subtle.sign(
				"Ed25519",
				pairs[role].privateKey,
				encode([domain, role, issuer, body]),
			),
		);
		return { issuer, body, signature };
	}
	async function fixture({
		workerVersion = "75d62468-5485-4db8-8ed6-7f57d854c120",
		controlVersion = "aae8b1aa-8755-4df7-8cf5-532d57124d58",
		image = defaultImage,
		qualifiedAt = Date.UTC(2026, 11, 28, 22, 15),
		codeHash,
		configHash,
		at,
		changeAudit,
		domain,
	} = {}) {
		const trustHash = await hash({ owner, keys });
		codeHash ??= await hash(["offline-code", trustHash]);
		configHash ??= await hash(["offline-config", trustHash, image]);
		const target = {
			workerVersion,
			controlVersion,
			image,
			owner,
			trustHash,
			codeHash,
			configHash,
			size: "standard-4",
		};
		const pair = async (name) => {
			const digest = await hash([name, target]);
			return [
				{ digest, at: qualifiedAt - 2000 },
				{ digest, at: qualifiedAt - 1000 },
			];
		};
		const audit = {
			target,
			stagedAt: qualifiedAt - 902000,
			deployedAt: qualifiedAt - 901000,
			startedAt: qualifiedAt - 900000,
			finishedAt: qualifiedAt - 3000,
			qualifiedAt,
			testsHash: await hash("offline-tests"),
			rollbackHash: await hash("offline-rollback"),
			ownerExports: await pair("owner"),
			controlExports: await pair("control"),
			closed: true,
			alarmsCleared: true,
			instanceStopped: true,
			triggerRemoved: true,
			parity: true,
			nativeX64: true,
			independent: true,
			exclusive: true,
			isolated: true,
			remote: structuredClone(remote),
			reservations: [],
		};
		await changeAudit?.(audit);
		const envelope = await sign("AUDITOR", audit, domain);
		const qualification = encode(envelope),
			qualificationHash = await hash(envelope);
		const d = await earlyDossier(qualifiedAt, {
			owner,
			pairs,
			image,
			workerVersion,
			codeHash,
			configHash,
			qualificationHash,
			at,
		});
		at = d.at;
		async function response(
			challenge,
			{ changeObservation, changePacket, domain } = {},
		) {
			const { observed, proofHashes } = d.pins;
			const report = structuredClone({
				target,
				qualificationHash,
				challenge,
				observedAt: at,
				available: true,
				exclusive: true,
				unchanged: true,
				privateChannel: true,
				embargo: true,
				reservations: [],
				observed,
				proofHashes,
			});
			await changeObservation?.(report);
			const commandPacket = JSON.parse(
				new TextDecoder().decode(await d.packet(challenge, changePacket)),
			);
			return encode({
				commandPacket,
				observation: await sign("OBSERVER", report, domain),
			});
		}
		return {
			pins,
			workerVersion,
			controlVersion,
			image,
			codeHash,
			configHash,
			owner,
			qualifiedAt,
			qualificationHash,
			qualification,
			at,
			plan: d.plan,
			manifest: d.manifest,
			response,
		};
	}
	return { pins, fixture };
}
export async function earlyAuthorityFixture(overrides) {
	return (await earlyAuthoritySigners()).fixture(overrides);
}
