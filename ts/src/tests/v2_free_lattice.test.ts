import assert from "node:assert/strict";
import { runFixpoint } from "../v2/fixpoint.js";
import { parse } from "../v2/parse.js";
import { renderAtom } from "../v2/print.js";
import { createStore, demandAcc, insertFreeMoment, intern, latticeMax, latticeMin, lessEq, lessThan, tokenOf } from "../v2/store.js";
import type { Term } from "../v2/term.js";

// Independent finite reference: close the original constraints under
// transitivity and the two universal properties, without using clamps.
type Step = ["bound" | "fresh" | "join" | "meet", number, number];
function saturate(steps: Step[]) {
  const n = steps.length;
  const m = steps.map((_, i) => steps.map((_, j) => i === j || i === 0 || j === 1));
  let changed = true;
  function add(i: number, j: number) {
    if (!m[i]![j]) { m[i]![j] = true; changed = true; }
  }
  steps.forEach(([op, a, b], i) => {
    if (op === "fresh") { add(a, i); add(i, b); }
    if (op === "join") { add(a, i); add(b, i); }
    if (op === "meet") { add(i, a); add(i, b); }
  });
  while (changed) {
    changed = false;
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) if (m[i]![k])
      for (let j = 0; j < n; j++) if (m[k]![j]) add(i, j);
    steps.forEach(([op, a, b], i) => {
      for (let j = 0; j < n; j++) {
        if (op === "join" && m[a]![j] && m[b]![j]) add(i, j);
        if (op === "meet" && m[j]![a] && m[j]![b]) add(j, i);
      }
    });
  }
  return m;
}

let seed = 712;
function pick(n: number) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(n * seed / 2 ** 32);
}
for (let trial = 0; trial < 500; trial++) {
  const s = createStore({ freeLattice: true });
  const steps: Step[] = [["bound", 0, 0], ["bound", 1, 1]];
  const terms = [s.bot, s.top];
  const tok = (x: Term) => tokenOf(s, x);
  while (steps.length < 40) {
    const op = steps.length < 6 ? "fresh" : (["fresh", "join", "meet"] as const)[pick(3)]!;
    const a = steps.length < 6 ? 0 : pick(terms.length), b = steps.length < 6 ? 1 : pick(terms.length);
    const x = terms[a]!, y = terms[b]!;
    if (op === "fresh") {
      if (!lessThan(s, x, y)) continue;
      const z = intern(s, { tag: "Symbol", name: `fresh${steps.length}` });
      insertFreeMoment(s, z, x, y);
      assert(lessThan(s, x, z) && lessThan(s, z, y));
      terms.push(z);
    } else terms.push(op === "join" ? latticeMax(s, x, y) : latticeMin(s, x, y));
    steps.push([op, a, b]);
  }
  const ref = saturate(steps);
  // Activate in reverse order. The materialized scheduler graph must give
  // exactly the same answers as the logical order (sentinels are implicit).
  for (const t of [...terms].reverse()) demandAcc(s, tok(t), "example");
  terms.forEach((x, i) => {
    const reached = new Set([tok(x)]);
    for (const t of reached) for (const next of s.orderFwd.get(t) ?? []) reached.add(next);
    terms.forEach((y, j) => {
      assert.equal(lessEq(s, x, y), ref[i]![j]);
      assert.equal(tok(x) === tok(y), ref[i]![j] && ref[j]![i]);
      assert.equal(tok(x) === s.botTok || tok(y) === s.topTok || reached.has(tok(y)), ref[i]![j]);
    });
  });
}
console.log("PASS: 800,000 order, equality and scheduler reachability checks");

function run(src: string, accMode: "eager" | "demand" = "demand") {
  const p = parse(src);
  if ("message" in p) throw new Error(p.message);
  const result = runFixpoint(p, 500, 5000, { freeLattice: true, accMode });
  assert.equal(result.status.kind, "done");
  return result;
}

// Aggregate provenance is stable with or without a failed query. Neither
// operation should turn a timestamp into an extra walk step.
const base = `#acc latest : @last
p, q / latest pair
r / latest single
~phase; ~read
phase, +p
phase, +q
phase, +r
read, latest V, +result V
`;
for (const mode of ["eager", "demand"] as const) {
  for (const suffix of ["", "p, q, missing, +never\n"]) {
    const { store: s, accAt } = run(base + suffix, mode);
    const rows = (head: string) => (s.byHead.get(head) ?? []).map(i => s.tuples[i]!);
    assert.deepEqual(rows("result").map(t => renderAtom(s, t.atom)).sort(), ["result pair", "result single"]);
    const m = tokenOf(s, rows("read")[0]!.l);
    assert.equal(accAt!(m)!.get("latest")!.length, 2);
    assert(s.free!.terms.size > 0);
    for (const t of s.free!.terms.keys()) assert(!s.momentTerms.has(t));
  }
}

// Actual reads at a join must activate it, and repeated reads must share it.
const { store: s } = run(`#acc present : item
thing X / present X
~phase
phase, +thing a
phase, +thing b
thing a, thing b, present X, +both X
thing b, thing a, present X, +again X
`);
assert.equal(s.byHead.get("both")?.length, 2);
assert.equal(s.byHead.get("again")?.length, 2);
assert.equal([...s.free!.terms.keys()].filter(t => s.settled.has(t)).length, 1);
console.log("PASS: stable @last, failed matches, demanded join snapshots");
