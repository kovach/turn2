// `>p` (match, continue after p) and `~>p` (assert episode p, continue after
// it). See `after` on the pre-expand Atom in v2/types.ts.
import assert from "node:assert/strict";
import { parse } from "../v2/parse.js";
import { runFixpoint } from "../v2/fixpoint.js";
import { lessThan, type Store } from "../v2/store.js";
import { renderTermShallow } from "../v2/print.js";
import type { Term } from "../v2/term.js";

function run(src: string, lattice = false): Store {
  const p = parse(src);
  if ("message" in p) throw new Error(`parse error line ${p.line}: ${p.message}`);
  const { store, status } = runFixpoint(p, 200, 5000, { lattice });
  assert.equal(status.kind, "done");
  return store;
}

function rows(store: Store, head: string): { l: Term; r: Term }[] {
  return store.tuples.filter((t) => renderTermShallow(store, t.atom.terms[0]!) === head);
}

function one(store: Store, head: string): { l: Term; r: Term } {
  const rs = rows(store, head);
  assert.equal(rs.length, 1, `exactly one '${head}' row`);
  return rs[0]!;
}

function parseError(src: string): string {
  const p = parse(src);
  assert.ok("message" in p, `expected a parse error for: ${src}`);
  return (p as { message: string }).message;
}

// 1) `~>a, ~b`: b is placed after a ends, inside the outer window
{
  const s = run("~game\ngame, ~>a, ~b\n");
  const g = one(s, "game"), a = one(s, "a"), b = one(s, "b");
  assert(lessThan(s, a.r, b.l), "b starts after a ends");
  assert(lessThan(s, g.l, a.l) && lessThan(s, b.r, g.r), "both inside game");
  console.log("PASS: ~>p continues after the asserted episode");
}

// 2) `>a` matches an episode and continues after it, with the outer right
// end kept
{
  const s = run("~game\ngame, ~a\ngame, >a, ~c\n");
  const g = one(s, "game"), a = one(s, "a"), c = one(s, "c");
  assert(lessThan(s, a.r, c.l), "c after a");
  assert(lessThan(s, c.r, g.r), "c still inside game");
  console.log("PASS: >p matches p and continues after it");
}

// 3) `>p` does not require p to overlap the anchor, only to end before its
// right end: a finished `a` is matched from inside a later sibling
{
  const s = run("~game\ngame, ~>a, ~b\nb, >a, ~c\n");
  const a = one(s, "a"), b = one(s, "b"), c = one(s, "c");
  assert(lessThan(s, a.r, b.l), "a ended before b started");
  assert(lessThan(s, b.l, c.l) && lessThan(s, c.r, b.r), "c inside b");
  console.log("PASS: >p does not need p to overlap the anchor");
}

// 4) `>p` on a fact: a fact never ends, so nothing can be placed after it
{
  const s = run("~game\ngame, +f\ngame, >f, ~never\ngame, >f, +also-never\n");
  assert.equal(rows(s, "never").length, 0);
  assert.equal(rows(s, "also-never").length, 0);
  console.log("PASS: nothing is asserted after a fact");
}

// 5) `>p` with p ending after the anchor's right end does not match
{
  const s = run("~outer\nouter, ~inner\ninner, ~late\ninner, >outer, ~x\n");
  assert.equal(rows(s, "x").length, 0, "outer ends after inner, so nothing fits");
  console.log("PASS: >p requires p to end within the anchor");
}

// 5b) `>p` with p ending exactly where the anchor ends leaves a single-point
// window: the match fails (it used to fire and order the new episode's
// right end before its left, a cycle)
{
  const s = run("~game\ngame, ^v\ngame, >v, ~x\nstep, ^w\nstep, >w, ~y\n~step\n");
  assert.equal(rows(s, "x").length, 0, "v ends where game ends");
  assert.equal(rows(s, "y").length, 0, "w ends where step ends");
  for (const t of s.tuples) assert(!lessThan(s, t.r, t.l), "no interval ends before it starts");
  console.log("PASS: >p fails when the window would be a single point");
}

// 6) sequence `;` is unchanged and still available alongside `>`
{
  const s = run("~game\ngame, ~a; ~b\n");
  const a = one(s, "a"), b = one(s, "b");
  assert(lessThan(s, a.r, b.l));
  console.log("PASS: ';' still sequences");
}

// 7) lattice mode: sibling facts join, and `>` then moves past an episode
// on top of the joined start — `after a b` lands after both pins began and
// after warmup ended
{
  const src = `~setup
setup, ~>warmup, +n a
setup, +n b
n X, +pin X
pin A, pin B, >warmup, ~after A B
`;
  // By default only `a a` fires: `pin b` is not ordered against warmup's
  // end, so the `>warmup` step's max fails (and so do the cross pairs).
  assert.equal(rows(run(src, false), "after").length, 1, "only a a by default");
  const s = run(src, true);
  const after = rows(s, "after");
  assert.equal(after.length, 4, "all pairs in lattice mode");
  const w = one(s, "warmup");
  const pinStart = (name: string): Term =>
    s.tuples.find((t) => renderTermShallow(s, t.atom.terms[0]!) === "pin" &&
      renderTermShallow(s, t.atom.terms[1]!) === name)!.l;
  for (const x of s.tuples.filter((t) => renderTermShallow(s, t.atom.terms[0]!) === "after")) {
    assert(lessThan(s, w.r, x.l), "after warmup ends");
    for (const arg of x.atom.terms.slice(1, 3)) {
      assert(lessThan(s, pinStart(renderTermShallow(s, arg)), x.l), "after both of its pins start");
    }
  }
  console.log("PASS: >p composes with lattice joins");
}

// 8) parse errors: only matches and episodes take `>`
{
  for (const src of ["+>p\n", "^>p\n", "?>X\n", "!>p\n"]) {
    assert.match(parseError(src), /'>'|marker/, src);
  }
  // (`>p -> W` used to be rejected as an aggregate; weights are gone.)
  assert.match(parseError(">p -> W, +q W\n"), /'-> weight' was removed/);
  // `not` reads at a point; there is no "after" a negated read.
  assert.match(parseError("#acc f : e\na, >not f y, +q\n"), /not to 'not'/);
  assert.match(parseError("{>p => ~q}\n~p\n"), /marker/);
  assert.match(parseError("#acc t : e @count\n>p / t p\n"), /acc rule bodies/);
  console.log("PASS: '>' is rejected outside matches and episodes");
}

// 9) A sequence may resume only strictly before its enclosing deadline.
for (const lattice of [false, true]) {
  const s = run("~a\na, ^p same\na, ~p inner\na, (p X); +q X\n", lattice);
  one(s, "q");
  const q = s.tuples.find((t) => renderTermShallow(s, t.atom.terms[0]!) === "q")!;
  assert.equal(renderTermShallow(s, q.atom.terms[1]!), "inner");
  assert(lessThan(s, q.l, one(s, "a").r));

  const point = run("~a\na, (+p); +q\n", lattice);
  one(point, "p"); // the guard must not suppress the group's own effects
  assert.equal(rows(point, "q").length, 0);
}
console.log("PASS: sequence close rejects point continuations in both order modes");

// Ordinary parentheses retain both bounds, including nested emit groups
// and dot notation. Only the explicit sequence exits the inner episode.
for (const lattice of [false, true]) {
  const s = run(`~outer, ~inner
outer, ((inner)), ~inside
outer, (~made), ~within
outer, (inner); ~following
~owner X, ~property X
owner.(property), ~dot-result
`, lattice);
  for (const [parent, child] of [["inner", "inside"], ["made", "within"], ["property", "dot-result"]] as const) {
    const a = one(s, parent), b = one(s, child);
    assert(lessThan(s, a.l, b.l) && lessThan(s, b.r, a.r), `${child} inside ${parent}`);
  }
  assert(lessThan(s, one(s, "inner").r, one(s, "following").l));
  const disjoint = run("~game, ~>early, ~late\ngame, (early), late, +impossible\n", lattice);
  assert.equal(rows(disjoint, "impossible").length, 0);
  // The private exception watcher still sees an overlapping later context.
  const exn = run("~a, +p x, ~ctx\nctx, {p x => +r x}\n", lattice);
  assert.equal(rows(exn, "p").length, 0);
  one(exn, "r");
}

// Even at bot, a caret advances the rule and cannot alter the snapshot it read.
for (const lattice of [false, true]) {
  const s = run(`#acc seen : item
p X / seen X
not seen a, ^p a, seen a, ^later a
seen a, +retroactive
^seed, ^next
`, lattice);
  assert(lessThan(s, s.bot, one(s, "seed").l));
  assert(lessThan(s, one(s, "seed").l, one(s, "next").l));
  assert(lessThan(s, s.bot, one(s, "p").l));
  assert(lessThan(s, one(s, "p").l, one(s, "later").l));
  assert.equal(rows(s, "retroactive").length, 0);
}
console.log("ALL v2 after tests passed");
