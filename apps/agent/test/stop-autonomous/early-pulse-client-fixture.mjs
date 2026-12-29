// Test client only. Exercise both real owner RPCs without sharing its decoder.
import { randomUUID } from "node:crypto";
import { expect } from "vitest";

const uuid4 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const prepareMessage = () => ({ type: "PREPARE", id: randomUUID() });
export async function prepareEarlyPulse(owner) {
	const request = prepareMessage();
	const challenge = await owner.pulse(request);
	expect(challenge).toStrictEqual({
		type: "CHALLENGE",
		id: request.id,
		nonce: expect.stringMatching(uuid4),
	});
	return { type: "CONFIRM", id: request.id, nonce: challenge.nonce };
}
export async function sendEarlyPulse(owner) {
	const confirm = await prepareEarlyPulse(owner);
	const response = await owner.pulse(confirm);
	expect(response).toStrictEqual({ ...confirm, type: "ACK" });
	return response;
}
