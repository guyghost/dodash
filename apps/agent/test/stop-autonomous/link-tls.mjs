import { execFile } from "node:child_process";
import { hash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { createServer, request } from "node:https";
import { resolve } from "node:path";
import { checkServerIdentity } from "node:tls";
import { promisify } from "node:util";

const host = "127.0.0.1",
	path = "/v1/link",
	serverName = "collector.link.test",
	clientName = "owner.link.test";
const commandLimit = 8192,
	replyLimit = 352 * 1024,
	deadline = 5000;
const digest = (bytes) => hash("sha256", bytes, "hex");
const check = (ok) => {
	if (!ok) throw Error("INVALID_SOURCE");
};

// OpenSSL 3+: generate keys directly into a private, caller-owned directory.
// Only paths and certificate fingerprints cross the process boundary.
export async function createLinkCredentials(dir) {
	const cwd = resolve(dir);
	const file = (name) => resolve(cwd, name);
	async function issue(id, name, usage) {
		const extensions = usage
			? [
					"basicConstraints=critical,CA:FALSE",
					"keyUsage=critical,digitalSignature",
					`extendedKeyUsage=${usage}`,
					`subjectAltName=DNS:${name}`,
				]
			: [
					"basicConstraints=critical,CA:TRUE,pathlen:0",
					"keyUsage=critical,keyCertSign",
				];
		await promisify(execFile)(
			"openssl",
			[
				..."req -x509 -batch -config /dev/null -days 1 -sha256".split(" "),
				..."-newkey EC -pkeyopt ec_paramgen_curve:prime256v1 -noenc".split(" "),
				"-subj",
				`/CN=${name}`,
				"-keyout",
				`${id}.key`,
				"-out",
				`${id}.crt`,
				...(usage ? ["-CA", "ca.crt", "-CAkey", "ca.key"] : []),
				...extensions.flatMap((value) => ["-addext", value]),
			],
			{ cwd, timeout: deadline },
		);
		const key = file(`${id}.key`),
			cert = file(`${id}.crt`);
		await chmod(key, 0o600);
		await chmod(cert, 0o600);
		return { ca: file("ca.crt"), cert, key };
	}
	try {
		const stat = await lstat(cwd);
		check(
			stat.isDirectory() &&
				stat.uid === process.getuid() &&
				!(stat.mode & 0o077) &&
				!(await readdir(cwd)).length,
		);
		try {
			await issue("ca", "link.test");
			const server = await issue("server", serverName, "serverAuth");
			const client = await issue("client", clientName, "clientAuth");
			const fingerprint = (identity) =>
				digest(new X509Certificate(readFileSync(identity.cert)).raw);
			server.pin = fingerprint(client);
			client.pin = fingerprint(server);
			return { server, client, peerHash: digest(client.pin + server.pin) };
		} finally {
			await rm(file("ca.key"), { force: true });
		}
	} catch {
		throw Error("INVALID_CONFIG");
	}
}

function credentials({ ca, cert, key }) {
	return {
		ca: readFileSync(ca),
		cert: readFileSync(cert),
		key: readFileSync(key),
		rejectUnauthorized: true,
		minVersion: "TLSv1.3",
	};
}
function identity(name, peer, pin) {
	return (
		!!peer?.raw && !checkServerIdentity(name, peer) && digest(peer.raw) === pin
	);
}
function bounded(bytes, max) {
	check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= max);
	return Buffer.copyBytesFrom(bytes);
}
async function read(message, max) {
	const h = message.headersDistinct;
	check(
		h["content-type"]?.length === 1 &&
			h["content-type"][0] === "application/json" &&
			!h["content-encoding"] &&
			!h.trailer &&
			(!h["transfer-encoding"] ||
				message.headers["transfer-encoding"] === "chunked") &&
			Number(message.headers["content-length"] ?? 0) <= max,
	);
	const parts = [];
	let size = 0;
	for await (const chunk of message.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		check(size <= max);
		parts.push(chunk);
	}
	check(message.complete && !message.rawTrailers.length && size > 0);
	return Buffer.concat(parts, size);
}

export async function listenLink(server, handle) {
	try {
		const { pin } = server;
		const listener = createServer(
			{
				...credentials(server),
				requestCert: true,
				handshakeTimeout: 2000,
				maxHeaderSize: 4096,
			},
			async (req, res) => {
				try {
					check(
						req.socket.authorized &&
							identity(clientName, req.socket.getPeerCertificate(), pin),
					);
					check(
						req.method === "POST" && req.url === path && !req.headers.expect,
					);
					const bytes = await read(req, commandLimit);
					const reply = await handle(bytes);
					if (reply === null) return res.destroy();
					const payload = bounded(reply, replyLimit);
					res
						.writeHead(200, {
							"content-type": "application/json",
							connection: "close",
						})
						.end(payload);
				} catch {
					if (!res.destroyed) res.writeHead(400, { connection: "close" }).end();
				}
			},
		);
		// One socket per command, six active exchanges plus a separate STOP.
		listener.maxRequestsPerSocket = 1;
		listener.maxConnections = 7;
		const sockets = new Set();
		listener.on("connection", (socket) => {
			sockets.add(socket);
			const timer = setTimeout(() => socket.destroy(), deadline);
			socket.once("close", () => {
				clearTimeout(timer);
				sockets.delete(socket);
			});
		});
		listener.listen(0, host);
		await once(listener, "listening");
		return {
			port: listener.address().port,
			close: async () => {
				const done = new Promise((resolve) => listener.close(resolve));
				for (const socket of sockets) socket.destroy();
				await done;
			},
		};
	} catch {
		throw Error("INVALID_CONFIG");
	}
}

export async function postLink(client, port, bytes, signal) {
	check(Number.isInteger(port) && port > 0 && port <= 65535);
	const command = bounded(bytes, commandLimit);
	if (signal?.aborted) throw Error("UNCERTAIN");
	let req;
	try {
		const { pin } = client;
		const timeout = AbortSignal.timeout(deadline);
		const options = {
			...credentials(client),
			host,
			port,
			path,
			agent: false,
			method: "POST",
			maxHeaderSize: 4096,
			headers: { "content-type": "application/json", connection: "close" },
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			servername: serverName,
			checkServerIdentity: (_, peer) =>
				identity(serverName, peer, pin) ? undefined : Error("INVALID_SOURCE"),
		};
		const response = await new Promise((resolve, reject) => {
			req = request(options, resolve);
			req.once("error", reject);
			req.once("close", () => reject(Error("UNCERTAIN")));
			req.end(command);
		});
		check(response.statusCode === 200);
		return await read(response, replyLimit);
	} catch (error) {
		throw Error(
			error.message === "INVALID_SOURCE" ? "INVALID_SOURCE" : "UNCERTAIN",
		);
	} finally {
		req?.destroy();
	}
}
