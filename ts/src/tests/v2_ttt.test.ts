// End-to-end ttt regression: drive the fixture program through three turns
// by accumulating choice inputs between fixpoint runs, and
// verify that the count of newly-emitted `eligible` rows decreases as
// 9 → 8 → 7 across turns 1, 2, 3.
//
// This exercises:
//   - an `#acc` view with stratified negation (`eligible` from `cell` and
//     `not taken`) read inside a `!(...)` block at the choice's moment,
//   - cross-turn visibility of `+ was-filled` facts through `taken`,
//   - `is` rows anchored at their choice's ask moment,
//   - constraint-query scoping (acc rows at the component's moment gate
//     which `eligible` candidates appear as options).
//
// If any of those pieces regresses, the option count for some turn will
// either go to 0 (engine stuck) or stay at 9 (fills not seen).

import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { parse } from "../v2/parse.js";
import { captureChoices, runFixpoint, type ChoiceInput } from "../v2/fixpoint.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "fixtures/ttt.t");
const baseSource = readFileSync(fixturePath, "utf-8");

const GAS = 500;
const TUPLE_GAS = 100000;
const TURNS_TO_PLAY = 3;

const parsed = parse(baseSource);
if ("message" in parsed) {
  throw new Error(`parse error line ${parsed.line}: ${parsed.message}`);
}
const choices: ChoiceInput[] = [];
const optionCounts: number[] = [];

for (let turn = 1; turn <= TURNS_TO_PLAY; turn++) {
  const { store, status } = runFixpoint(parsed, GAS, TUPLE_GAS, { choices });

  assert.equal(status.kind, "active-choices",
    `turn ${turn}: expected status 'active-choices', got '${status.kind}'`);
  if (status.kind !== "active-choices") break;

  // The ttt program presents one component per turn (the cell choice).
  assert.equal(status.components.length, 1,
    `turn ${turn}: expected 1 component, got ${status.components.length}`);
  const comp = status.components[0]!;
  optionCounts.push(comp.options.length);

  assert.ok(comp.options.length > 0,
    `turn ${turn}: no options available; the constraint query produced an empty fringe`);

  choices.push(...captureChoices(store, comp.activeTerms, comp.options[0]!));
}

assert.deepEqual(optionCounts, [9, 8, 7],
  `expected eligible-option counts of [9, 8, 7] across turns, got [${optionCounts.join(", ")}]`);

console.log("PASS: ttt eligibility decreases 9 → 8 → 7 across turns");
console.log("ALL v2 ttt tests passed");
