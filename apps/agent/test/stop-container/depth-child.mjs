import { depthSegment } from "./depth-run.mjs";

const [source, file, phase] = process.argv.slice(2);
console.log(JSON.stringify(await depthSegment(source, file, phase)));
