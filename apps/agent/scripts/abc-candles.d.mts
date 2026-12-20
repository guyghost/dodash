export function readExperimentResponses(
	cursor: number,
	signal: AbortSignal,
	request: typeof fetch,
): Promise<readonly unknown[]>;
export function readCandleResponses(
	bodies: readonly unknown[] | null,
	request: typeof fetch,
	parent?: AbortSignal,
): Promise<readonly unknown[]>;
