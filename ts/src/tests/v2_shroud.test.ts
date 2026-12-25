// Exercise the actual SI rules, with the targeting decision exposed for
// inspection in addition to the headless, seeded game.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "../v2/parse.js";
import { runFixpoint } from "../v2/fixpoint.js";
import { renderTerm } from "../v2/print.js";
import { lessThan, tokenOf } from "../v2/store.js";

const load = (file: string) => readFileSync(new URL(`../../../si/${file}.t`, import.meta.url), "utf8");
const core = load("core");
const shroud = load("spirit-shroud");
function run(src: string) {
  const p = parse(core + "\n" + src);
  if ("message" in p) throw new Error(`line ${p.line}: ${p.message}`);
  return runFixpoint(p, 3000, 50000);
}
const { store, status } = run(shroud);
assert.equal(status.kind, "done");
const rows = (head: string) => (store.byHead.get(head) ?? []).map(i => store.tuples[i]!);
const target = rows("targets")[0]!, plan = rows("mists-choice")[0]!;
assert.equal(tokenOf(store, target.r), tokenOf(store, plan.r));
const answers = rows("is").filter(t => tokenOf(store, t.l) === tokenOf(store, target.r));
assert.deepEqual(answers.map(t => renderTerm(store, t.atom.terms[2]!)).sort(), ["(gather h1 l2)", "l3"]);
const moves = rows("move").filter(t => lessThan(store, target.r, t.l) && lessThan(store, t.r, rows("target-power")[0]!.r));
assert.deepEqual(moves.map(t => t.atom.terms.slice(1, 3).map(v => renderTerm(store, v))), [["h1", "l2"]]);
assert.equal(rows("still-damaged").length, 1);
assert.equal(rows("heal").length, 1);

// Remove the mountain and Sacred Site requirements to inspect every
// range-zero option. h3 is off-board; River's p1 isn't ours to gather.
function menu(second: string) {
  const src = shroud.replaceAll("?[rng](", "?(")
    .replace("+power:range creeping-mist 1, +power:origin creeping-mist sacred", "+power:range creeping-mist 0")
    .replace("targets S P T, ?(: land:terrain T mountain)", "")
    .replace("~>move h2 l2", `~>move h2 ${second}`);
  const r = run(src);
  assert.equal(r.status.kind, "active-choices");
  assert.equal(r.status.components.length, 1);
  return r.status.components[0]!.options.map(o => o.map(t => renderTerm(r.store, t)).join(" ")).sort();
}
assert.deepEqual(menu("supply"), ["l1 decline", "l2 (gather h1 l2)"]);
assert.deepEqual(menu("l1"), [
  "l1 (gather h1 l2)", "l1 (gather h2 l2)", "l1 decline",
  "l2 (gather h1 l2)", "l2 (gather h2 l2)",
]);
console.log("PASS: Mists Shift and Flow — post-gather range, Sacred Site, decline, one piece");
