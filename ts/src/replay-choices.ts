// Capture a JSON input list for v2-cli --choices, without modifying the program.
//   node --import tsx src/replay-choices.ts <program.t> <value>... > choices.json
// Each value resolves the next component offering it (comma-separated for a joint row).

import { readFileSync } from "node:fs";
import { parse } from "./v2/parse.js";
import { captureChoices, runFixpoint, type ChoiceInput } from "./v2/fixpoint.js";
import { choiceInputs } from "./v2/scenario.js";

const [file, ...values] = process.argv.slice(2);
if (file === undefined) {
  console.error("usage: replay-choices.ts <program.t> <value>...");
  process.exit(2);
}
const parsed = parse(readFileSync(file, "utf8"));
if ("message" in parsed) throw new Error(`parse error line ${parsed.line}: ${parsed.message}`);
const choices: ChoiceInput[] = [];
for (const want of values) {
  const { store, status, rngCommits } = runFixpoint(parsed, 5000, 400000, { choices });
  choices.push(...captureChoices(store, rngCommits.map(c => c.activeTerm), rngCommits.map(c => c.value)));
  if (status.kind !== "active-choices") throw new Error(`before '${want}': status ${status.kind}, expected a pending choice`);
  const inputs = choiceInputs(store, status.components, want);
  if (typeof inputs === "string") throw new Error(inputs);
  choices.push(...inputs);
}
console.log(JSON.stringify(choices, null, 2));
