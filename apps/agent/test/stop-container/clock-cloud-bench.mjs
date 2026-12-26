import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { linuxPort } from "./clock-cloud-linux.mjs";
import { injectedPort } from "./clock-cloud-port.mjs";
import { replayClockCloud } from "./clock-cloud-replay.mjs";
import { runClockCloud } from "./clock-cloud-workerd.mjs";

export async function runClockCloudBench(mode, directory, progress) {
	if (
		!["--injected", "--linux-once"].includes(mode) ||
		!directory ||
		process.versions.node.split(".")[0] !== "22"
	)
		throw Error("REFUSED");
	const root = resolve(directory),
		wall = mode === "--linux-once";
	mkdirSync(root, { mode: 0o700 });
	const deadline = performance.now() + 1200000;
	const backend = wall ? await linuxPort(root) : injectedPort(root);
	const controller = new AbortController();
	const stop = () => {
		controller.abort();
		backend.destroy().then(
			() => process.exit(1),
			() => process.exit(2),
		);
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	const timeout = setTimeout(stop, deadline - performance.now());
	try {
		const { proof, posts, verdict } = await runClockCloud(
			root,
			wall ? "P2.1x-v1" : "P2.1x-injected-v1",
			backend,
			progress,
		);
		writeFileSync(join(root, "proof.json"), JSON.stringify(proof), {
			flag: "wx",
			mode: 0o600,
			flush: true,
		});
		const result = {
			protocol: "P2.1x",
			mode: proof.state.mode,
			code: verdict.code,
			posts,
			confirmed: verdict.seq,
			image: backend.image ?? null,
			stableExports: 2,
		};
		if (verdict.code !== "MATCH") return result;
		if (
			posts !== 250 ||
			verdict.seq !== 249 ||
			proof.state.mode !== (wall ? "WALL" : "INJECTED")
		)
			throw Error("INVALID_JOURNAL");
		const clock = await replayClockCloud(
			proof,
			join(root, "reconstructed"),
			controller.signal,
		);
		if (performance.now() >= deadline) throw Error("EXPIRED");
		return {
			...result,
			clock,
			acks: proof.seal.data.acks,
			sealHash: proof.seal.digest,
		};
	} finally {
		clearTimeout(timeout);
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
	}
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		if (process.argv.length !== 4) throw Error("REFUSED");
		const result = await runClockCloudBench(
			process.argv[2],
			process.argv[3],
			({ path, posts, status }) => {
				if (posts <= 2 || posts % 20 === 0 || posts >= 245 || status !== 200)
					console.error(
						JSON.stringify({ at: Date.now(), path, posts, status }),
					);
			},
		);
		console.log(JSON.stringify(result, null, 2));
		if (result.code !== "MATCH") process.exitCode = 1;
	} catch (error) {
		console.error(
			[
				"REFUSED",
				"INVALID_LINUX",
				"INVALID_JOURNAL",
				"MISMATCH",
				"SHUTDOWN_FAILED",
				"EEXIST",
			].includes(error.code ?? error.message)
				? (error.code ?? error.message)
				: "FAILED",
		);
		process.exitCode = 1;
	}
}
