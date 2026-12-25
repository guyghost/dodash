import { rolloverSegment } from "./rollover-run.mjs";

const [source, file, end, expected] = process.argv.slice(2);
if (process.argv.length !== 6) throw Error("INVALID_ARGUMENTS");
console.log(
	JSON.stringify(
		await rolloverSegment(source, file, Number(end), JSON.parse(expected)),
	),
);
