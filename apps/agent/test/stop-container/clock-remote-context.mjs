import {
	constants,
	copyFile,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	checkpointClockFiles,
	createClockCloudImage,
} from "./clock-cloud-context.mjs";

// Keep the P2.1x image unchanged. GNU timeout (Debian coreutils) is PID 1
// here: SIGTERM at 775 s, then SIGKILL even if the Node loop is blocked.
const pinned =
	"node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9";
const local = 'ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]';
const remote =
	'ENTRYPOINT ["/usr/bin/timeout", "--signal=TERM", "--kill-after=2s", "775s", "node", "--no-experimental-fetch", "server.mjs"]';
export async function createClockRemoteImage(destination) {
	if (!destination) throw Error("NEW_DIRECTORY_REQUIRED");
	const root = await mkdtemp(join(tmpdir(), "clock-remote-")),
		stage = join(root, "image");
	try {
		await createClockCloudImage(stage);
		const files = (await readdir(stage))
			.filter((name) => name !== "Dockerfile")
			.sort();
		const recipe = await readFile(join(stage, "Dockerfile"), "utf8");
		const expected = `FROM ${pinned}\nWORKDIR /app\nCOPY --chmod=0444 ${files.join(" ")} ./\nUSER node\nEXPOSE 8080\n${local}\n`;
		if (
			recipe !== expected ||
			!files.includes("server.mjs") ||
			files.some((name) => !/^[-\w]+\.mjs$/.test(name))
		)
			throw Error("INVALID_IMAGE");
		// The destination is never a buildable P2.1x context, even on partial writes.
		await mkdir(destination, { mode: 0o700 });
		for (const name of files)
			await copyFile(
				join(stage, name),
				join(destination, name),
				constants.COPYFILE_EXCL,
			);
		await writeFile(
			join(destination, "Dockerfile"),
			recipe.replace(local, remote),
			{ flag: "wx", mode: 0o644 },
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}
export async function createClockRemoteCheckpointImage(destination) {
	if (!destination) throw Error("NEW_DIRECTORY_REQUIRED");
	const files = await checkpointClockFiles();
	const names = files.map(([name]) => name).sort();
	if (
		!names.includes("server.mjs") ||
		!names.includes("paper-stop-market-clock-checkpoint-child.mjs") ||
		names.some((name) => !/^[-\w]+\.mjs$/.test(name))
	)
		throw Error("INVALID_IMAGE");
	const recipe = `FROM ${pinned}\nWORKDIR /app\nCOPY --chmod=0444 ${names.join(" ")} ./\nUSER node\nEXPOSE 8080\n${remote}\n`;
	await mkdir(destination, { mode: 0o700 });
	for (const [name, bytes] of [...files, ["Dockerfile", recipe]])
		await writeFile(join(destination, name), bytes, {
			flag: "wx",
			mode: 0o644,
		});
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const [option, directory] = process.argv.slice(2);
	if (process.argv.length === 4 && option === "--checkpoint")
		await createClockRemoteCheckpointImage(directory);
	else if (process.argv.length === 3 && option && !option.startsWith("--"))
		await createClockRemoteImage(option);
	else throw Error("NEW_DIRECTORY_REQUIRED");
}
