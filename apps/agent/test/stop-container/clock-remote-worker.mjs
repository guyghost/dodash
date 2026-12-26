import { createClockRemoteWorker } from "./clock-remote-worker-factory.mjs";

const { ContainerProbe, handler } = createClockRemoteWorker("clock-remote");

export { ContainerProbe, handler as default };
