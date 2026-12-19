import { timingSafeEqual } from "node:crypto";
// Only a short-lived, single-purpose test credential. No user-controlled input to either probe.
export function authorized(
	request: Request,
	secret: string | undefined,
	now: number,
) {
	const url = new URL(request.url);
	if (
		request.method !== "POST" ||
		url.pathname !== "/verify" ||
		url.search ||
		request.body !== null ||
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
	return timingSafeEqual(
		new TextEncoder().encode(token),
		new TextEncoder().encode(header.slice(7)),
	);
}
