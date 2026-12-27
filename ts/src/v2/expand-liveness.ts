// Backward-pass chain-liveness optimization for decomposed rule bodies.
//
// Each fresh-* template (`*id`, `*mom`, `*choose`) snapshots `state.chain`
// at construction time. A chain entry is droppable only if it's both
// non-essential (does not carry per-firing identity) and dead (not
// referenced by any later atom). The essential set is supplied by
// `decomposeRule` and contains the names whose values distinguish
// firings of the rule (user Variables and endpoint slots `_l_K` /
// `_r_K`); everything else in the chain (anchor SSA `_xl_K` / `_xr_K`,
// minted only by match intersections) is a pure reduction of other
// entries.
//
// The universal `emitIdTpl` doubles as a per-firing dedup fingerprint on
// stored rows, so essential entries must stay in chains regardless of
// downstream liveness — otherwise two distinct firings could collide on
// the same row id and dedup would coalesce them.
//
// Run between `decomposeRule` and `splitRule`. After pruning, the producer
// and consumer halves of a split rule share the same (smaller) idTpl term
// objects, so structural unification on idTpl still recovers chain Vars —
// just minus the redundant ones.

import type { Term } from "./term.js";
import type { Rule, RuleAtom } from "./types.js";
import { exprTerms, mapExpr } from "./types.js";

// Recursively rewrite a term: chain Variables inside any `*chain`-headed
// Id sub-term that aren't essential or live get filtered out. `*`-headed
// compounds are reserved for the compiler (parser rejects user-written
// ones), so finding `(*chain ...)` is unambiguous regardless of which
// outer fresh-* template wraps it.
function rewriteTerm(t: Term, live: Set<string>, essential: Set<string>): Term {
  if (t.tag !== "Atom" && t.tag !== "Id") return t;
  const inner = t.atom.terms.map((x) => rewriteTerm(x, live, essential));
  const head = inner[0];
  if (t.tag === "Id" && head !== undefined && head.tag === "Symbol" && head.name === "*chain") {
    const filtered = inner.slice(1).filter((v) => {
      if (v.tag !== "Variable") return true;
      return essential.has(v.name) || live.has(v.name);
    });
    return { tag: "Id", atom: { terms: [head, ...filtered] } };
  }
  return { tag: t.tag, atom: { terms: inner } };
}

function collectVars(t: Term, out: Set<string>): void {
  if (t.tag === "Variable") out.add(t.name);
  else if (t.tag === "Atom" || t.tag === "Id") {
    for (const x of t.atom.terms) collectVars(x, out);
  }
}

function rewriteAtom(a: RuleAtom, live: Set<string>, essential: Set<string>): RuleAtom {
  const rw = (t: Term) => rewriteTerm(t, live, essential);
  switch (a.tag) {
    case "Match":
    case "Emit":
      return { ...a, atom: { terms: a.atom.terms.map(rw) }, l: rw(a.l), r: rw(a.r) };
    case "Equal":
      return { ...a, lhs: rw(a.lhs), rhs: mapExpr(a.rhs, rw) };
    case "Le":
    case "AssertLt":
      if (a.tag === "AssertLt" && a.freshUpper) {
        return { ...a, a: rw(a.a), b: rw(a.b), freshUpper: rw(a.freshUpper) };
      }
      return { ...a, a: rw(a.a), b: rw(a.b) };
    case "JsIterate":
      return { ...a, args: a.args.map(rw) };
    case "AccMatch":
      return { ...a, atom: { terms: a.atom.terms.map(rw) }, moment: rw(a.moment) };
    case "AccContribute":
      return { ...a, terms: a.terms.map(rw), moments: a.moments.map(rw), ids: a.ids.map(rw) };
    case "Atom":
    case "Sub":
    case "Exception":
      // Pre-expand kinds shouldn't reach this pass. Pass through unchanged.
      return a;
  }
}

function addUses(a: RuleAtom, live: Set<string>): void {
  switch (a.tag) {
    case "Match":
    case "Emit":
      for (const t of a.atom.terms) collectVars(t, live);
      collectVars(a.l, live); collectVars(a.r, live);
      break;
    case "Equal":
      collectVars(a.lhs, live);
      for (const t of exprTerms(a.rhs)) collectVars(t, live);
      break;
    case "Le":
    case "AssertLt":
      collectVars(a.a, live); collectVars(a.b, live);
      if (a.tag === "AssertLt" && a.freshUpper) collectVars(a.freshUpper, live);
      break;
    case "JsIterate":
      for (const t of a.args) collectVars(t, live);
      break;
    case "AccMatch":
      for (const t of a.atom.terms) collectVars(t, live);
      collectVars(a.moment, live);
      break;
    case "AccContribute":
      for (const t of a.terms) collectVars(t, live);
      for (const t of a.moments) collectVars(t, live);
      for (const t of a.ids) collectVars(t, live);
      break;
    case "Atom":
    case "Sub":
    case "Exception":
      break;
  }
}

// A Max/Min `Equal`'s lhs is freshly defined here; in decomposed output
// it's always a non-essential anchor SSA Variable. If it isn't essential and
// not live downstream, the atom is pure dead code. Other Equals are left
// alone (may be a user constraint, not a binding).
function definedVar(a: RuleAtom, essential: Set<string>): string | null {
  if (a.tag !== "Equal" || (a.rhs.tag !== "Max" && a.rhs.tag !== "Min")) return null;
  if (a.lhs.tag !== "Variable") return null;
  return essential.has(a.lhs.name) ? null : a.lhs.name;
}

export function pruneChains(rule: Rule, essential: Set<string>): Rule {
  const live = new Set<string>();
  const reversed: RuleAtom[] = [];
  for (let i = rule.body.length - 1; i >= 0; i--) {
    const a = rule.body[i]!;
    const def = definedVar(a, essential);
    if (def !== null && !live.has(def)) continue;
    const pruned = rewriteAtom(a, live, essential);
    reversed.push(pruned);
    addUses(pruned, live);
  }
  return { ...rule, body: reversed.reverse() };
}
