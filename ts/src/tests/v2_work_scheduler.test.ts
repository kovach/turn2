import assert from "node:assert/strict";
import { parse } from "../v2/parse.js";
import { captureChoices, runFixpoint, type ChoiceInput } from "../v2/fixpoint.js";
import { renderAtom, renderTerm } from "../v2/print.js";
import { tokenOf } from "../v2/store.js";
import { layoutTimeline, DEFAULT_OPTS } from "../v2/timeline.js";
import { accSnapshot } from "../v2/acc-view.js";

function program(src: string) {
  const p = parse(src);
  if ("message" in p) throw new Error(p.message);
  return p;
}
function run(src: string, choices: ChoiceInput[] = [], scheduler: "work" | "walk" = "work") {
  return runFixpoint(program(src), 500, 5000, { freeLattice: true, scheduler, choices });
}
assert.throws(() => runFixpoint(program("+x"), 500, 5000, {scheduler: "work"}), /free-lattice/);
assert.throws(() => runFixpoint(program("+x"), 500, 5000, {scheduler: "work", freeLattice: true, accMode: "eager"}), /demand/);

const siblings = `~phase
phase, +item a
phase, +item b
`;
const seen = `#acc seen : item
item X / seen X
`;
for (const rule of ["item A, item B, +pair A B", "item A, item B, missing, +pair A B"]) {
  const src = seen + siblings + rule + "\n";
  const { store: s, status, accAt } = run(src);
  assert.equal(status.kind, "done");
  assert.equal(s.work?.rounds, 0);
  assert.equal(s.orderFwd.size, 0);
  assert.equal(s.accComputed.size, 0);
  assert.equal(accAt!(s.topTok)!.get("seen")!.length, 2);
  assert.equal(s.orderFwd.size, 0);
  const walk = run(src, [], "walk");
  // All these moments are inert. Read-only inspection agrees with the
  // materialized walk, including the moment of each individual item.
  for (const tok of s.momentTerms.keys()) {
    assert.deepEqual(accAt!(tok), walk.accAt!(tok));
    assert.deepEqual(accSnapshot(s, tok, accAt), accSnapshot(walk.store, tok, walk.accAt));
  }
  assert.deepEqual(s.orderFwd, walk.store.orderFwd);
  assert.deepEqual(s.orderBwd, walk.store.orderBwd);
  assert.deepEqual(layoutTimeline(s, DEFAULT_OPTS, t => t.length), layoutTimeline(walk.store, DEFAULT_OPTS, t => t.length));
  assert.equal(s.work?.rounds, 0);
}
const joined = run(seen + siblings + `item a, item b, seen X, +both X
item b, item a, seen X, +again X
`);
assert.equal(joined.store.work?.rounds, 1);
assert.equal(joined.store.byHead.get("both")?.length, 2);
assert.equal(joined.store.byHead.get("again")?.length, 2);

// A wide empty batch is still progress; a pending choice cannot starve
// unrelated work, but blocks inspection strictly above its deadline.
const blocked = run(seen + `+opt a, ~phase
phase, ?(pick X : opt X)
phase, ~other
other, not seen a, +outside
>pick X, seen X, +future
`);
assert.equal(blocked.status.kind, "active-choices");
const m = tokenOf(blocked.store, blocked.status.components[0]!.moment);
assert(blocked.store.settled.has(m) && !blocked.store.resolved.has(m));
assert(blocked.accAt!(m));
assert.equal(blocked.accAt!(blocked.store.topTok), undefined);
assert.equal(blocked.store.byHead.get("outside")?.length, 1);
assert(!blocked.store.byHead.has("future"));
const wide = run(seen + "~phase\n" + Array.from({length: 50}, (_, i) => `phase, +probe x${i}`).join("\n") + "\nprobe X, seen X, +never\n");
assert.equal(wide.store.work?.maxWidth, 50);
assert.equal(wide.store.work?.comparisons, 0);
assert.equal(wide.status.kind, "done");

// A child answer introduces another decision before the parent's deadline.
const nested = `+opt a, ~phase
phase, ?(parent X : opt X)
parent X, ?(child Y : opt Y)
parent X, >child Y, is Y V, ?(next Z : opt Z)
`;
const inputs: ChoiceInput[] = [];
for (const name of ["child", "next", "parent"]) {
  const { store, status } = run(nested, inputs);
  assert.equal(status.kind, "active-choices");
  assert.equal(status.components.length, 1);
  const c = status.components[0]!;
  assert.equal(tokenOf(store, c.moment), tokenOf(store, store.tuples[store.byHead.get(name)![0]!]!.r));
  inputs.push(...captureChoices(store, c.activeTerms, c.options[0]!));
}
assert.equal(run(nested, inputs).status.kind, "done");

// Keep the old pre-answer watermark when the continuation reads a new
// relation at the decision moment. The answer appears only at a later read.
const late = `#acc answered : item
is _ V / answered V
+opt a, ?[rng] X, !opt X, is X V, not answered V, +before V, answered V, +after V
`;
for (const scheduler of ["walk", "work"] as const) {
  const { store, status } = run(late, [], scheduler);
  assert.equal(status.kind, "done");
  assert.equal(store.byHead.get("before")?.length, 1);
  assert.equal(store.byHead.get("after")?.length, 1);
}
const mixed = `+pair a b, +turn
turn, ? X, ?[rng] Y, !pair X Y
`;
const first = run(mixed);
assert.equal(first.status.kind, "active-choices");
const component = first.status.components[0]!;
const partial = captureChoices(first.store, component.activeTerms, component.options[0]!).filter((_, i) => component.actors[i] === "you");
const last = run(mixed, partial);
assert.equal(last.status.kind, "done");
assert.equal(last.rngCommits.length, 1);
assert.equal(run("+opt a, ?(pick X : opt X, absent X)\n").status.kind, "done");
assert.equal(run("+opt a, ?(^pick X : opt X)\n").status.kind, "active-choices");
assert.equal(run("+opt a, ?(pick X : opt X)\n>pick X, ?(: opt X)\n").status.kind, "late-constraint-error");

// Chained defaults must drain before a subsequent snapshot.
const exn = run(seen + `~phase; ~read
phase, +item a
absent, {item X => }
missing, {item X => }
read, seen X, +result X
`);
assert(exn.store.tuples.some(t => renderAtom(exn.store, t.atom) === "result a"));

// Don't batch shallow and deep reads into one delta: the opposite rule
// order would reverse the menu and hence select a different seeded option.
const roll = `+rng-seed 7
#acc exists : item
p A / exists A
~turn
turn, +p a, ~deep, ~deepest
deepest, exists a, +option a
turn, +p b, exists b, +option b
turn, ?[rng](^select X : option X)
`;
for (const mode of ["walk", "work"] as const) {
  const {store, rngCommits} = run(roll, [], mode);
  assert.equal(renderTerm(store, rngCommits[0]!.value), "b");
}
console.log("PASS: work frontier, deferred display, snapshots, nested decisions, RNG and replay");
