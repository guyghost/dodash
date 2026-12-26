import { validateRemoteCheckpoint } from "./clock-remote-witness.mjs";
import { createClockRemoteWorker } from "./clock-remote-worker-factory.mjs";

const { ContainerProbe, handler } = createClockRemoteWorker(
	"clock-remote-checkpoint",
	validateRemoteCheckpoint,
);

export { ContainerProbe, handler as default };
