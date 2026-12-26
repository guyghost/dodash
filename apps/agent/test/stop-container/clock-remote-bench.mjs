// Offline only. A successful reconstruction is NOT an independent audit verdict.
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { replayClockRemote } from "./clock-remote-audit.mjs";
import { readClockRemoteSnapshot } from "./clock-remote-export.mjs";

// Expected identity comes from the control plane, not from either journal.
export async function reconstructClockRemote(
	targetPath,
	firstPath,
	secondPath,
	directory,
) {
	if (
		![targetPath, firstPath, secondPath, directory].every(
			(p) => typeof p === "string" && p.length > 0 && !p.startsWith("-"),
		) ||
		process.versions.node.split(".")[0] !== "22"
	)
		throw Error("REFUSED");
	const info = lstatSync(targetPath);
	if (!info.isFile() || info.size > 1024 || (info.mode & 0o777) !== 0o600)
		throw Error("REFUSED");
	const target = JSON.parse(readFileSync(targetPath, "utf8"));
	const [a, b] = [firstPath, secondPath].map((p) =>
		lstatSync(p, { bigint: true }),
	);
	if (a.dev === b.dev && a.ino === b.ino) throw Error("UNVERIFIED");
	const first = await readClockRemoteSnapshot(firstPath);
	const second = await readClockRemoteSnapshot(secondPath);
	for (const read of [first, second]) {
		const { at, version, image } = read.state;
		if (!same(target, { at, version, image })) throw Error("MISMATCH");
	}
	const root = resolve(directory);
	mkdirSync(root, { mode: 0o700 });
	const {
		proof,
		clock,
		first: left,
		second: right,
	} = await replayClockRemote(first, second, join(root, "reconstructed"));
	for (const [name, value] of [
		["proof", proof],
		["reads", { first: left, second: right }],
		["clock", clock],
	]) {
		writeFileSync(join(root, `${name}.json`), JSON.stringify(value), {
			flag: "wx",
			mode: 0o600,
			flush: true,
		});
	}
	return {
		protocol: "P2.1y",
		replay: clock.code,
		observations: clock.observations,
		pages: first.pages,
		bytes: first.bytes,
		largestPage: Math.max(
			...first.data.map((row) => row.bytes),
			...second.data.map((row) => row.bytes),
		),
		verdict: "UNVERIFIED",
	};
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	try {
		if (process.argv.length !== 6) throw Error("REFUSED");
		console.log(
			JSON.stringify(await reconstructClockRemote(...process.argv.slice(2))),
		);
	} catch (error) {
		const code = error.code ?? error.message;
		console.error(
			[
				"EEXIST",
				"REFUSED",
				"INVALID_JOURNAL",
				"INVALID_PROOF",
				"MISMATCH",
				"UNVERIFIED",
			].includes(code)
				? code
				: "UNVERIFIED",
		);
		process.exitCode = 1;
	}
}
