import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

function deny() {
	return new Response(null, { status: 403 });
}

// Keep both namespaces addressable without reading or changing their evidence.
export class EarlyControl extends DurableObject {
	fetch() {
		return deny();
	}
}
export class EarlySupervisor extends DurableObject {
	fetch() {
		return deny();
	}
}
export class ControlService extends WorkerEntrypoint {
	fetch() {
		return deny();
	}
	scheduled(controller) {
		controller.noRetry();
	}
}
export default ControlService;
