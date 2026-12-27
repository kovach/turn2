import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "../v2/parse.js";
import { captureChoices, runFixpoint, type ChoiceInput, type FixpointResult } from "../v2/fixpoint.js";
import { renderAtom, renderTerm } from "../v2/print.js";
import { lessThan, tokenOf } from "../v2/store.js";
import { choiceInputs } from "../v2/scenario.js";

const example = readFileSync(new URL("../../data/v2/choice-intervals.t", import.meta.url), "utf8");
function run(src: string, choices: ChoiceInput[] = [], lattice: boolean | "free" | "work" = false) {
  const p = parse(src);
  if ("message" in p) throw new Error(`line ${p.line}: ${p.message}`);
  return runFixpoint(p, 500, 5000, { choices, lattice: lattice === true, freeLattice: typeof lattice === "string", scheduler: lattice === "work" ? "work" : "walk", random: () => 0 });
}
function rows({ store }: FixpointResult, head: string) {
  return (store.byHead.get(head) ?? []).map(i => store.tuples[i]!);
}
function menu({ store, status }: FixpointResult) {
  assert.equal(status.kind, "active-choices");
  assert.equal(status.components.length, 1);
  const c = status.components[0]!;
  return c.options.map(o => o.map(t => renderTerm(store, t)).join(",")).sort();
}
function answer({ store, status }: FixpointResult, want: string) {
  assert.equal(status.kind, "active-choices");
  const inputs = choiceInputs(store, status.components, want);
  if (typeof inputs === "string") throw new Error(inputs);
  return inputs;
}
for (const lattice of [false, true, "free", "work"] as const) {
  const child = run(example, [], lattice);
  assert.deepEqual(menu(child), ["coast", "inland"]);
  const a = rows(child, "source")[0]!, b = rows(child, "destination")[0]!, t = rows(child, "pick-terrain")[0]!;
  const s = child.store;
  assert(lessThan(s, a.l, b.l) && lessThan(s, a.l, t.l));
  assert.equal(tokenOf(s, a.r), tokenOf(s, b.r));
  assert(lessThan(s, t.r, a.r));
  const coast = answer(child, "coast");
  const joint = run(example, coast, lattice);
  assert.deepEqual(menu(joint), ["bay,hill", "quay,bay"]);
  assert.deepEqual(menu(run(example, answer(child, "inland"), lattice)), ["hill,quay"]);
  const done = run(example, [...coast, ...answer(joint, "quay,bay")], lattice);
  assert.equal(done.status.kind, "done");
  const travel = rows(done, "travel")[0]!;
  assert.equal(renderAtom(done.store, travel.atom), "travel red quay bay");
  const deadline = rows(done, "source")[0]!.r;
  assert(lessThan(done.store, deadline, travel.l));
  assert.equal(rows(done, "is").filter(r => tokenOf(done.store, r.l) === tokenOf(done.store, deadline)).length, 2);
}

// A short-lived contribution survives; a fact made after registration
// affects the acc predicate at close. No answer is visible inside the ask.
const delayed = `
#acc forbidden : land
ban L / forbidden L
+land a, +land b, +land c, +allowed a, +allowed b, ~turn
turn, ?(pick X : land X, not forbidden X)
pick X, ~modifier X
modifier X, ?(: allowed X), +ban a
pick X, is X V, +too-soon V
>pick X, is X V, +chosen V
`;
const pending = run(delayed);
assert.deepEqual(menu(pending), ["b"]);
const played = run(delayed, answer(pending, "b"));
assert.equal(played.status.kind, "done");
assert.equal(rows(played, "too-soon").length, 0);
assert.equal(rows(played, "chosen").length, 1);
assert.throws(() => run(delayed.replace("+ban a", "+ban b"), answer(pending, "b")), /no longer matches/);

// A group can rely entirely on constraints supplied by other rules.
const group = `+pair a b, ?(from A, to B)\nfrom A, to B, ?(: pair A B)\n`;
const two = run(group);
assert.deepEqual(menu(two), ["a,b"]);
assert.deepEqual(rows(two, "from").map(r => [r.l, r.r]), rows(two, "to").map(r => [r.l, r.r]));
const rng = run(group.replace("?(from", "?[rng](from"));
assert.equal(rng.status.kind, "done");
assert.equal(rng.rngCommits.length, 2);
const saved = rng.rngCommits.flatMap(c => captureChoices(rng.store, [c.activeTerm], [c.value]));
assert.equal(run(group.replace("?(from", "?[rng](from"), saved).rngCommits.length, 0);
assert.equal(run("?(pick A)\n").status.kind, "empty-fringe-error");
assert.equal(run("+opt a, ?(pick A : opt A, absent A)\n").status.kind, "done");
assert.throws(() => run("+item a\nitem A, ?(pick A)\n"), /already bound/);
for (const suffix of ["pick A, ?(~child B : pair A B)", "pick A, ~short, ?(^child B : pair A B)", ">pick A, ?(: opt A)"]) {
  const result = run(`+opt a, +pair a b, ?(pick A : opt A)\n${suffix}\n`);
  assert.equal(result.status.kind, "late-constraint-error", suffix);
}
console.log("PASS: named choices, joint deadlines, sub-choices, late contributions, snapshots, replay");
