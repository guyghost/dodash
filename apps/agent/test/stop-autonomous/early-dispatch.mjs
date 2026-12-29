// One container binding, two fixed Durable Object identities. Their SQLite
// databases, alarms and sessions are disjoint. The pilot also checks the
// qualification's durable STOPPED record before challenge and again before ARM.
import { earlyPilotOwner } from "./early-pilot.mjs";
import { earlyOwner } from "./early-worker.mjs";

const pilotName = "P2.1z10-v1-pilot";
const qualificationName = "P2.1z10-v1-qualification";
const pilot = (env) => env.OWNER.get(env.OWNER.idFromName(pilotName));
const blocked = () => ({ status: "BLOCKED", confirmed: false });
class Delegate {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
export function earlyDispatch(
	DO,
	Worker,
	now,
	{ qualificationPorts, pilotPorts } = {},
) {
	const { AutonomousOwner: Qualification, EarlyService: QualificationService } =
		earlyOwner(Delegate, Worker, now, qualificationPorts);
	class EarlyService extends QualificationService {
		identity() {
			return this.env.VERSION?.id ?? "";
		}
		challenge(bytes, control) {
			return pilot(this.env).challenge(bytes, control);
		}
		arm(bytes, control) {
			return pilot(this.env).arm(bytes, control);
		}
		pilotObserve(control) {
			return pilot(this.env).observe(control);
		}
		pilotPulse(message, control) {
			return pilot(this.env).pulse(message, control);
		}
		pilotStop() {
			return pilot(this.env).stop();
		}
	}
	class AutonomousOwner extends DO {
		#qualification;
		#pilot;
		constructor(ctx, env) {
			super(ctx, env);
			const same = (name) =>
				env.OWNER.idFromName(name).toString() === ctx.id.toString();
			if (same(qualificationName))
				this.#qualification = new Qualification(ctx, env);
			else if (same(pilotName)) {
				const Pilot = earlyPilotOwner(Delegate, {
					pins: env.TRUST,
					now,
					ports: pilotPorts,
				});
				this.#pilot = new Pilot(ctx, env);
			}
		}
		fetch() {
			return new Response(null, { status: 403 });
		}
		qualify(ticket) {
			return this.#qualification?.qualify(ticket) ?? blocked();
		}
		challenge(bytes, control) {
			return this.#pilot?.challenge(bytes, control) ?? blocked();
		}
		arm(bytes, control) {
			return this.#pilot?.arm(bytes, control) ?? blocked();
		}
		pulse(message, control) {
			if (this.#qualification && control === undefined)
				return this.#qualification.pulse(message);
			return this.#pilot?.pulse(message, control) ?? blocked();
		}
		observe(control) {
			if (this.#qualification && control === undefined)
				return this.#qualification.observe();
			return this.#pilot?.observe(control) ?? blocked();
		}
		stop() {
			return (this.#qualification ?? this.#pilot)?.stop() ?? blocked();
		}
		alarm() {
			return (this.#qualification ?? this.#pilot)?.alarm();
		}
	}
	return { AutonomousOwner, EarlyService };
}
