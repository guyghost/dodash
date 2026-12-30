import { execFileSync } from "node:child_process";
import { hash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { createServer, request } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { createLinkCredentials, listenLink, postLink } from "./link-tls.mjs";

const host = "127.0.0.1",
	body = Buffer.from("{}"),
	max = 352 * 1024;
let root, server, client, peerHash, foreign;
beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "link-tls-"));
	({ server, client, peerHash } = JSON.parse(
		JSON.stringify(await createLinkCredentials(root)),
	));
	foreign = await createLinkCredentials(await mkdtemp(join(root, "other-")));
});
afterAll(async () => {
	if (root) await rm(root, { recursive: true, force: true });
});
async function open(handle, options = server) {
	const link = await listenLink(options, handle);
	onTestFinished(link.close);
	return link.port;
}
const tls = ({ ca, cert, key }) => ({
	ca: readFileSync(ca),
	cert: readFileSync(cert),
	key: readFileSync(key),
	rejectUnauthorized: true,
});
// Bypass postLink for malformed requests, without disabling TLS verification.
function raw(port, options = {}, chunks = [body]) {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				...tls(client),
				agent: false,
				servername: "collector.link.test",
				host,
				port,
				path: "/v1/link",
				method: "POST",
				headers: { "content-type": "application/json" },
				signal: AbortSignal.timeout(2000),
				...options,
			},
			async (res) => {
				try {
					let text = "";
					for await (const chunk of res) text += chunk;
					resolve([res.statusCode, text]);
				} catch (e) {
					reject(e);
				}
			},
		);
		req.once("error", reject);
		if (options.headers?.["content-length"])
			req.once("finish", () => req.socket.end());
		for (const chunk of chunks) req.write(chunk);
		req.end();
	});
}

it("V2: ephemeral paths, certificate pair and loopback-only mTLS at both inclusive byte limits", async () => {
	expect(peerHash).toBe(hash("sha256", client.pin + server.pin, "hex"));
	expect(peerHash).not.toBe(foreign.peerHash);
	for (const id of [server, client]) {
		expect(Object.keys(id).sort()).toEqual(["ca", "cert", "key", "pin"]);
		for (const path of [id.ca, id.cert, id.key])
			expect((await stat(path)).mode & 0o777).toBe(0o600);
	}
	expect(await readdir(root)).not.toContain("ca.key");
	await expect(createLinkCredentials(root)).rejects.toThrow("INVALID_CONFIG");
	const command = Buffer.alloc(8192, 0x33),
		reply = Buffer.alloc(max, 0x41);
	const port = await open(async (bytes) =>
		bytes.equals(command) ? reply : null,
	);
	const result = await postLink(
		{ ...client, host: "unused.invalid", path: "/other" },
		port,
		command,
	);
	expect(result.equals(reply)).toBe(true);
	await expect(postLink(client, port, Buffer.alloc(8193))).rejects.toThrow(
		"INVALID_SOURCE",
	);
	await expect(postLink(client, "443", body)).rejects.toThrow("INVALID_SOURCE");
});

it("V2: missing or foreign certificates and either substituted peer pin stop before the handler", async () => {
	const handler = vi.fn(async () => body);
	const port = await open(handler);
	await expect(
		raw(port, { key: undefined, cert: undefined }),
	).rejects.toThrow();
	await expect(
		raw(port, { ...tls(foreign.client), ca: readFileSync(client.ca) }),
	).rejects.toThrow();
	await expect(
		postLink({ ...client, ca: foreign.client.ca }, port, body),
	).rejects.toThrow();
	await expect(
		postLink({ ...client, pin: foreign.client.pin }, port, body),
	).rejects.toThrow("INVALID_SOURCE");
	const other = await open(handler, { ...server, pin: foreign.server.pin });
	await expect(postLink(client, other, body)).rejects.toThrow("INVALID_SOURCE");
	expect(handler).not.toHaveBeenCalled();
});

it("V2: the right fingerprint and chain do not replace the required server name", async () => {
	const cert = join(root, "other.crt");
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-config",
			"/dev/null",
			"-key",
			server.key,
			"-subj",
			"/CN=other.link.test",
			"-addext",
			"subjectAltName=DNS:other.link.test",
			"-days",
			"1",
			"-out",
			cert,
		],
		{ stdio: "ignore", timeout: 5000 },
	);
	const ca = readFileSync(cert);
	const pin = hash("sha256", new X509Certificate(ca).raw, "hex");
	const handler = vi.fn(async () => body);
	const port = await open(handler, { ...server, cert });
	expect(await raw(port, { ca, servername: "other.link.test" })).toEqual([
		200,
		"{}",
	]);
	await expect(
		postLink(
			{ ...client, ca: cert, pin, servername: "other.link.test" },
			port,
			body,
		),
	).rejects.toThrow("INVALID_SOURCE");
	expect(handler).toHaveBeenCalledTimes(1);
});

it("V2: only POST /v1/link, no compression, and actual chunked request bytes count", async () => {
	const handler = vi.fn(async () => body);
	const port = await open(handler);
	for (const options of [
		{ method: "PUT" },
		{ path: "/v1/link?test" },
		{
			headers: {
				"content-type": "application/json",
				"content-encoding": "gzip",
			},
		},
	])
		expect(await raw(port, options)).toEqual([400, ""]);
	expect(await raw(port, {}, [Buffer.alloc(8192), body])).toEqual([400, ""]);
	const partial = await raw(port, {
		headers: { "content-type": "application/json", "content-length": "10" },
	}).catch(() => null);
	expect(partial?.[0]).not.toBe(200);
	await expect(
		postLink(client, port, body, AbortSignal.abort()),
	).rejects.toThrow("UNCERTAIN");
	expect(handler).not.toHaveBeenCalled();
});

it("V2: the client refuses chunked overflow, compression, redirects and truncated responses", async () => {
	const headers = { "content-type": "application/json", connection: "close" };
	const listener = createServer(
		{ ...tls(server), requestCert: true },
		(req, res) => {
			req.resume();
			switch (count++) {
				case 0:
					res.writeHead(200, headers);
					res.write(Buffer.alloc(max));
					res.end(body);
					break;
				case 1:
					res
						.writeHead(200, { ...headers, "content-encoding": "gzip" })
						.end(body);
					break;
				case 2:
					res.writeHead(307, { ...headers, location: "/v1/link" }).end();
					break;
				default:
					res.writeHead(200, { ...headers, "content-length": 100 }).end(body);
			}
		},
	);
	let count = 0;
	listener.listen(0, host);
	await once(listener, "listening");
	try {
		for (const error of [
			"INVALID_SOURCE",
			"INVALID_SOURCE",
			"INVALID_SOURCE",
			"UNCERTAIN",
		])
			await expect(
				postLink(client, listener.address().port, body),
			).rejects.toThrow(error);
		expect(count).toBe(4);
	} finally {
		listener.closeAllConnections();
		await new Promise((resolve) => listener.close(resolve));
	}
});

it("V2: generic handler errors, lost replies and cancellation never cause retries", async () => {
	const pending = Promise.withResolvers();
	const entered = Promise.withResolvers();
	const handler = vi
		.fn()
		.mockRejectedValueOnce(Error("private"))
		.mockResolvedValueOnce(Buffer.alloc(max + 1))
		.mockResolvedValueOnce(null)
		.mockImplementationOnce(() => {
			entered.resolve();
			return pending.promise;
		});
	const port = await open(handler);
	expect(await raw(port)).toEqual([400, ""]);
	await expect(postLink(client, port, body)).rejects.toThrow("INVALID_SOURCE");
	await expect(postLink(client, port, body)).rejects.toThrow("UNCERTAIN");
	const controller = new AbortController();
	const result = postLink(client, port, body, controller.signal);
	await entered.promise;
	controller.abort();
	await expect(result).rejects.toThrow("UNCERTAIN");
	pending.resolve(body);
	expect(handler).toHaveBeenCalledTimes(4);
});

it("V2: shutdown also closes a socket stuck before its TLS handshake", async () => {
	const handler = vi.fn(async () => body);
	const link = await listenLink(server, handler);
	const socket = connect(link.port, host);
	try {
		await once(socket, "connect");
		// Destroying a pre-handshake socket can send FIN or RST. events.once
		// rejects on error before close, so wait for the actual close in both cases.
		const closed = new Promise((resolve, reject) => {
			socket.once("close", resolve);
			socket.once("error", (error) => {
				if (error.code !== "ECONNRESET") reject(error);
			});
		});
		await Promise.all([closed, link.close()]);
		expect(socket.destroyed).toBe(true);
		await expect(postLink(client, link.port, body)).rejects.toThrow(
			"UNCERTAIN",
		);
		expect(handler).not.toHaveBeenCalled();
	} finally {
		socket.destroy();
		await link.close();
	}
});
