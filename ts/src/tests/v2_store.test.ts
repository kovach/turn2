import assert from "node:assert/strict";
import { addTuple, createStore, insertFreeMoment, intern, intervalContains,
  latticeMax, latticeMin, leastUpperBound, lessEq, lessThan, tokenOf } from "../v2/store.js";
import type { Term } from "../v2/term.js";

function sym(name: string): Term { return { tag: "Symbol", name }; }
const s = createStore();
const tok = (t: Term) => tokenOf(s, t);
function fresh(name: string, l = s.bot, r = s.top) {
  const x = intern(s, sym(name));
  insertFreeMoment(s, x, l, r);
  return x;
}
const lo = fresh("lo"), hi = fresh("hi", lo);
const a = fresh("a", lo, hi), b = fresh("b", lo, hi);
assert(!lessEq(s, a, b) && !lessEq(s, b, a));
assert(intervalContains(s, lo, hi, a, hi));
assert(!intervalContains(s, a, hi, b, hi));
assert.equal(leastUpperBound(s, []), s.bot);
const j = leastUpperBound(s, [a, b]);
assert(lessThan(s, j, hi) && lessThan(s, lo, latticeMin(s, a, b)));
assert.equal(tok(j), tok(leastUpperBound(s, [b, lo, a, b])));
assert.equal(tok(hi), tok(latticeMax(s, j, hi)));
assert.equal(tok(a), tok(latticeMin(s, a, j)));
assert.throws(() => fresh("empty", a, b), /empty/);
assert.throws(() => fresh("a", lo, j), /inconsistent/);
console.log("PASS: fresh windows, containment and canonical joins");

// Tuple insert and index
{
  const s = createStore();
  const atom = { terms: [intern(s, sym("foo")), intern(s, sym("a"))] };
  addTuple(s, atom, s.bot, s.top);
  assert.equal(s.tuples.length, 1);
  assert.deepEqual(s.byHead.get("foo"), [0]);
  console.log("PASS: tuple insert + index");
}
