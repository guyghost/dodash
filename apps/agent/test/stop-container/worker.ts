import { DurableObject } from "cloudflare:workers";
import {
	type ContainerProbeEvent,
	type ContainerProbeState,
	createContainerProbe,
	initialContainerProbe,
	resolveContainerProbe,
	resolveContainerTick,
} from "@dodash/models";

interface Env {
	PROBE: DurableObjectNamespace<ContainerProbe>;
	PROBE_AT?: string;
}
const singleton = "P2.1j-v1";
const deny = () => new Response(null, { status: 403 });
function admitted(env: Env, scheduledTime: number) {
	return (
		resolveContainerTick(env.PROBE_AT, scheduledTime, Date.now()) === "ADMIT"
	);
}
function trace(event: "START_REQUESTED" | "READY") {
	console.log(JSON.stringify({ event, at: Date.now() }));
}
// Cancellation alone is insufficient if a container API ignores the signal.
async function bounded<T>(
	ms: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const promise = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(Error("TIMEOUT"));
		}, ms);
	});
	try {
		return await Promise.race([run(controller.signal), promise]);
	} finally {
		clearTimeout(timer);
	}
}
async function runContainer(container: Container, signal: AbortSignal) {
	if (container.running) throw Error("ALREADY_RUNNING");
	trace("START_REQUESTED");
	container.start({ enableInternet: false });
	await container.setInactivityTimeout(270000);
	const port = container.getTcpPort(8080);
	const options = { signal, redirect: "error" as const };
	// The TCP listener may not exist during startup. Only GET is retryable.
	for (let i = 0; ; i++) {
		signal.throwIfAborted();
		let response: Response;
		try {
			response = await port.fetch("http://localhost:8080/health", {
				...options,
				method: "GET",
			});
		} catch {
			if (signal.aborted || i === 29) throw Error("NOT_READY");
			await new Promise((resolve) => setTimeout(resolve, 1000));
			continue;
		}
		if (response.status !== 200 || (await response.text()) !== "ok")
			throw Error("INVALID_HEALTH");
		trace("READY");
		break;
	}
	signal.throwIfAborted();
	const response = await port.fetch("http://localhost:8080/probe", {
		...options,
		method: "POST",
	});
	if (response.status !== 200) throw Error("INVALID_RESPONSE");
	return response.json<unknown>();
}
const refusal = (code: string) => ({ status: "refused", code, proof: null });
export class ContainerProbe extends DurableObject<Env> {
	#active = false;
	override fetch() {
		return deny();
	}
	async probe(scheduledTime: number) {
		if (
			!admitted(this.env, scheduledTime) ||
			!this.ctx.id.equals(this.env.PROBE.idFromName(singleton))
		)
			return refusal("NOT_AUTHORIZED");
		if (this.#active) return refusal("IN_PROGRESS");
		this.#active = true;
		const actor = createContainerProbe().start();
		const control = () => actor.getSnapshot().context.control;
		const send = (event: ContainerProbeEvent) => {
			actor.send(event);
			if (actor.getSnapshot().status === "error") throw Error("ACTOR_FAILED");
			return control();
		};
		const { storage, container } = this.ctx;
		const { sql } = storage;
		try {
			const mode = storage.transactionSync(() => {
				sql.exec(
					"CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY CHECK(id=1), control TEXT NOT NULL) STRICT",
				);
				const [row] = sql
					.exec<{ control: string }>("SELECT control FROM probe WHERE id=1")
					.toArray();
				if (row) {
					const prior: ContainerProbeState = JSON.parse(row.control);
					if (prior.status !== "running") return "duplicate";
					// A live overlap was excluded above. A persisted running row means
					// the previous incarnation was interrupted, not permission to resend.
					if (prior.startedAt === null) throw Error("INVALID_RESERVATION");
					const event = { type: "PROBE", now: prior.startedAt } as const;
					if (
						JSON.stringify(
							resolveContainerProbe(initialContainerProbe(), event),
						) !== row.control
					)
						throw Error("INVALID_RESERVATION");
					send(event);
					return "recover";
				}
				const next = send({ type: "PROBE", now: Date.now() });
				if (next.status !== "running") throw Error("NOT_RESERVED");
				sql.exec("INSERT INTO probe VALUES(1,?)", JSON.stringify(next));
				return "start";
			});
			if (mode === "duplicate") return refusal("ALREADY_USED");
			const reserved = JSON.stringify(control());
			let outcome: ContainerProbeEvent["type"] =
				mode === "recover" ? "RECOVER" : "FAIL";
			let proof: unknown;
			let stopped = false;
			try {
				if (mode === "start" && container) {
					proof = await bounded(270000, async (signal) => {
						await storage.sync();
						signal.throwIfAborted();
						if (!admitted(this.env, scheduledTime))
							throw Error("OUTSIDE_WINDOW");
						return runContainer(container, signal);
					});
					outcome = "RESULT";
				}
			} catch {
				outcome = "FAIL";
			} finally {
				if (container) {
					try {
						await bounded(10000, () => container.destroy());
						stopped = true;
					} catch {
						if (mode === "start") outcome = "FAIL";
					}
				}
			}
			const state = storage.transactionSync(() => {
				const result = send({ type: outcome, now: Date.now(), proof });
				const update = sql.exec(
					"UPDATE probe SET control=? WHERE id=1 AND control=?",
					JSON.stringify(result),
					reserved,
				);
				if (update.rowsWritten !== 1) throw Error("CONFLICT");
				return result;
			});
			await bounded(10000, () => storage.sync());
			return { ...state, stopped };
		} finally {
			actor.stop();
			this.#active = false;
		}
	}
}
export default {
	fetch: deny,
	async scheduled(controller: ScheduledController, env: Env) {
		controller.noRetry();
		const { scheduledTime } = controller;
		const now = Date.now();
		const code = resolveContainerTick(env.PROBE_AT, scheduledTime, now);
		console.log(
			JSON.stringify({
				event: "TICK",
				scheduledTime: Number.isSafeInteger(scheduledTime)
					? scheduledTime
					: null,
				now: Number.isSafeInteger(now) ? now : null,
				code,
			}),
		);
		if (code !== "ADMIT") return;
		try {
			const id = env.PROBE.idFromName(singleton);
			const result = await env.PROBE.get(id).probe(scheduledTime);
			console.log(JSON.stringify({ event: "P2.1j", ...result }));
		} catch {
			console.log(
				JSON.stringify({
					event: "P2.1j",
					status: "failed",
					code: "PROBE_ERROR",
					proof: null,
				}),
			);
		}
	},
} satisfies ExportedHandler<Env>;
