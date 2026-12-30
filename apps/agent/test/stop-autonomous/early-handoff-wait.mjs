// Exercise only. No line editor, echo, transcript or decision text.
export async function waitForHandoff(
	limit,
	input = process.stdin,
	output = process.stderr,
) {
	if (!input.isTTY || !output.isTTY || input.isRaw) throw Error("NO_TTY");
	output.write(
		"Exercice sans autorisation. Entrée : finir la mesure ; autre touche : arrêt.\n",
	);
	const start = performance.now();
	let timer, finish;
	const cancel = () => finish(true);
	const key = (bytes) =>
		finish(bytes.length !== 1 || ![10, 13].includes(bytes[0]));
	input.setRawMode(true);
	try {
		const veto = await new Promise((resolve) => {
			finish = resolve;
			timer = setTimeout(cancel, limit);
			input
				.once("end", cancel)
				.once("error", cancel)
				.once("close", cancel)
				.once("data", key);
			input.resume();
		});
		return { veto, delayMs: Math.ceil(performance.now() - start) };
	} finally {
		clearTimeout(timer);
		input
			.off("data", key)
			.off("end", cancel)
			.off("error", cancel)
			.off("close", cancel);
		input.pause();
		input.setRawMode(false);
	}
}
