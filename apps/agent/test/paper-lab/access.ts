import { timingSafeEqual } from "node:crypto";
// Only a short-lived, single-purpose test credential. No user-controlled input to either probe.
export async function authorized(
	request: Request,
	secret: string | undefined,
	now: number,
) {
	const url = new URL(request.url);
	if (
		request.method !== "POST" ||
		url.pathname !== "/verify" ||
		url.search ||
		(request.headers.has("content-length") &&
			request.headers.get("content-length") !== "0") ||
		!secret ||
		!Number.isSafeInteger(now)
	)
		return false;
	const [expires, token, ...other] = secret.split(":");
	if (
		other.length ||
		!expires ||
		!/^\d{13}$/.test(expires) ||
		Number(expires) <= now ||
		Number(expires) > now + 3600000 ||
		!token ||
		!/^[a-f0-9]{64}$/.test(token)
	)
		return false;
	const header = request.headers.get("authorization");
	if (!header || !/^Bearer [a-f0-9]{64}$/.test(header)) return false;
	if (
		!timingSafeEqual(
			new TextEncoder().encode(token),
			new TextEncoder().encode(header.slice(7)),
		)
	)
		return false;
	// workerd can expose an empty POST as a stream rather than a null body.
	if (!request.body) return true;
	const reader = request.body.getReader();
	try {
		return (await reader.read()).done === true;
	} catch {
		return false;
	} finally {
		reader.releaseLock();
	}
}
