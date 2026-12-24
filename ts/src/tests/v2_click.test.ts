import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "../v2/parse.js";
import { captureChoices, runFixpoint } from "../v2/fixpoint.js";
import { renderAtom, renderTerm } from "../v2/print.js";

// Click the top-left cell in the live ttt program, not a synthetic choice id.
const src = readFileSync(new URL("../../data/v2/ttt.t", import.meta.url), "utf8");
const p = parse(src);
if ("message" in p) throw new Error(`parse error line ${p.line}: ${p.message}`);

const first = runFixpoint(p);
assert.equal(first.status.kind, "active-choices");
const comp = first.status.components[0]!;
const cell = "(cell z z)";
const option = comp.options.find(([v]) => renderTerm(first.store, v!) === cell);
assert.ok(option, "expected the top-left cell to be available");
const choices = captureChoices(first.store, comp.activeTerms, option);
const second = runFixpoint(p, 200, 5000, { choices });
assert.equal(second.status.kind, "active-choices");
assert.ok(second.store.tuples.some((t) => renderAtom(second.store, t.atom) === `filled ${cell} o`));
const remaining = second.status.components[0]!.options.map(([v]) => renderTerm(second.store, v!));
assert.equal(remaining.length, 8);
assert.ok(!remaining.includes(cell));
console.log("PASS: clicking (cell z z) fills it for o and removes it from the next turn");
