// `#acc` relations: a snapshot per settled moment, computed where read
// (plans/v2-acc-relations.md; timing from
// plans/v2-choice-components-by-moment.md step 6).
//
// An acc relation's rows are a function of the state alive at a moment:
// `body / head` rules derive contributions from the stored tuples alive at
// `m` (and from other acc relations' rows at `m`), the declared op folds
// them per key (acc-ops.ts: η, ⊕, ρ), and the result is written as point
// rows `name k… v <id>` at `[m, m]`.
// Ordinary rules read them with a point match at their anchor's left
// endpoint (expand.ts `decomposeAccRead`); a `!(...)` block reads them with
// its ordinary stored-tuple match at the component's moment.
//
// Evaluation stratifies the acc relations over their read dependencies
// (edge r → s when a rule with head s reads r), evaluates each SCC in
// topological order, and iterates a recursive SCC to a fixpoint with
// accumulating contributions. For idempotent ops and monotone rules this
// computes the least fixpoint on convergence. Monotonicity is not checked;
// a round cap guards against divergence.
//
// The work frontier freezes a tuple watermark before serving the first
// read or choice at a moment. Later reads use that same prefix, so a
// choice's continuation cannot change the snapshot it just observed.
// Demand comes from ordinary reads, `not` markers and constraint reads at
// choice points. Serving it computes the transitive read dependencies too;
// any new rows wake their readers through the ordinary semi-naive delta.

import { choiceMoment } from "./types.js";
import type { Atom, Term } from "./term.js";
import { hashconsTerm } from "./hashcons.js";
import type { AccDecl, Program, Rule, RuleAtom } from "./types.js";
import { addTuple, candidatesByHead, demandAcc, leastUpperBound, tokenOf, type Store } from "./store.js";
import { costEnter, costExit } from "./stats.js";
import { ACC_MOMENT_VAR, evaluateRule, type AccEvalCtx, type AccRow, type CompiledJs } from "./eval.js";
import { resolveJsModes, type CompiledJsRel } from "./js-rel.js";
import { decomposeAccRule, SYM_ACC_AT } from "./expand.js";
import { accOp, compileJsAcc, type JsAccFactory } from "./acc-ops.js";

// Rounds a recursive stratum may take at one moment before the run fails.
export const ACC_ROUND_CAP = 1000;

const SYM_ACC_ID: Term = { tag: "Symbol", name: "*acc" };
const SYM_ACC_AT_ID: Term = { tag: "Symbol", name: "*acc-at" };

export interface AccStratum {
  relations: string[];
  rules: Rule[];       // lowered acc rules whose heads are in `relations`
  recursive: boolean;  // some rule reads a relation of this stratum
}

export interface CompiledAcc {
  factories: Map<string, JsAccFactory>;
  decls: Map<string, AccDecl>;
  strata: AccStratum[];
  // Relation -> the acc relations its rules read.
  reads: Map<string, Set<string>>;
}

// Lower every acc rule, resolve js modes, and stratify (§5.1).
export function compileAcc(program: Program): CompiledAcc {
  const lowered = resolveJsModes(
    program.accRules.map((r) => decomposeAccRule(r, program)),
    program.jsRels,
  );
  // Dependency graph over acc relations.
  const headOf = (r: Rule): string => {
    const c = r.body.find((a) => a.tag === "AccContribute");
    if (c === undefined || c.tag !== "AccContribute") throw new Error(`internal: acc rule '${r.name}' has no head`);
    return c.relation;
  };
  const readsOf = (r: Rule): string[] =>
    r.body.flatMap((a) => (a.tag === "AccMatch" ? [a.relation] : []));
  const succ = new Map<string, Set<string>>(); // r -> relations that read r
  const reads = new Map<string, Set<string>>(); // r -> relations r's rules read
  for (const name of program.accDecls.keys()) { succ.set(name, new Set()); reads.set(name, new Set()); }
  for (const r of lowered) {
    const h = headOf(r);
    for (const read of readsOf(r)) { succ.get(read)!.add(h); reads.get(h)!.add(read); }
  }
  const sccs = tarjan([...program.accDecls.keys()], (n) => succ.get(n) ?? new Set());
  // Stratified negation: `not r` in a rule for `h` needs `r` in a strictly
  // lower stratum, i.e. not in `h`'s SCC.
  const sccOf = new Map<string, number>();
  sccs.forEach((rels, i) => rels.forEach((r) => sccOf.set(r, i)));
  for (const r of lowered) {
    const h = headOf(r);
    for (const a of r.body) {
      if (a.tag === "AccMatch" && a.negated && sccOf.get(a.relation) === sccOf.get(h)) {
        throw new Error(
          `acc rule '${r.name}': 'not ${a.relation}' is recursive through '${h}' — ` +
          `negation must read a relation computed strictly before '${h}' (stratified negation)`,
        );
      }
    }
  }
  const strata: AccStratum[] = sccs.map((relations) => {
    const set = new Set(relations);
    const rules = lowered.filter((r) => set.has(headOf(r)));
    const recursive = rules.some((r) => readsOf(r).some((x) => set.has(x)));
    return { relations, rules, recursive };
  });
  const factories = new Map<string, JsAccFactory>();
  for (const [name, def] of program.jsAccs) factories.set(`js@${name}`, compileJsAcc(name, def.body));
  return { decls: program.accDecls, strata, reads, factories };
}

// `rels` and every acc relation they read, transitively.
export function accClosure(compiled: CompiledAcc, rels: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const stack = [...rels];
  while (stack.length > 0) {
    const r = stack.pop()!;
    if (out.has(r)) continue;
    out.add(r);
    for (const d of compiled.reads.get(r) ?? []) stack.push(d);
  }
  return out;
}

// Tarjan's SCC, emitting components in topological order (a component is
// emitted after every component it has an edge into — i.e. dependencies
// first when edges point from a relation to its readers).
function tarjan(nodes: string[], succ: (n: string) => Iterable<string>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let next = 0;
  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next);
    next++;
    stack.push(v);
    onStack.add(v);
    for (const w of succ(v)) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      out.push(comp);
    }
  };
  for (const n of nodes) if (!index.has(n)) visit(n);
  // Tarjan emits a component only after everything reachable from it, so
  // `out` lists readers before what they read; reverse for dependencies
  // first.
  return out.reverse();
}

// One deduplicated contribution (§2.2): key/value tokens, moment, firing.
interface Contribution {
  key: Term[];
  value: Term | null;
  moment: Term;
}

// Compute acc relations' rows at the point `m` (§5.2): every relation, or
// the strata holding a relation of `only` (which must be closed under
// `accClosure`; the result then has just those strata's relations).
// `bound`: only stored tuples with index below it are read (the moment's
// watermark; default the whole store).
export function computeAccAt(
  store: Store,
  compiled: CompiledAcc,
  m: Term,
  jsFuncs: Map<string, CompiledJs>,
  jsRels: Map<string, CompiledJsRel[]>,
  bound?: number,
  only?: ReadonlySet<string>,
): Map<string, AccRow[]> {
  const rows = new Map<string, AccRow[]>();
  const pin: RuleAtom = {
    tag: "Equal",
    lhs: { tag: "Variable", name: ACC_MOMENT_VAR },
    rhs: m,
    span: { line: 0 },
  };
  const cost = store.stats.cost;
  for (const stratum of compiled.strata) {
    if (only !== undefined && !stratum.relations.some((r) => only.has(r))) continue;
    for (const rel of stratum.relations) rows.set(rel, []);
    const frame = cost !== undefined ? costEnter(cost, "engine", 0, `acc fold {${stratum.relations.join(", ")}}`) : undefined;
    // Contributions accumulate across rounds, keyed by
    // (key tokens, value token, moment token, firing identity).
    const contribs = new Map<string, Map<string, Contribution>>();
    for (const rel of stratum.relations) contribs.set(rel, new Map());
    let rounds = 0;
    for (;;) {
      const ctx: AccEvalCtx = {
        rows: (relation) => rows.get(relation) ?? [],
        contribute: (relation, terms, moment, firing) => {
          const decl = compiled.decls.get(relation)!;
          const key: Term[] = [];
          let value: Term | null = null;
          terms.forEach((t, i) => {
            if (i === decl.aggIndex) value = t;
            else key.push(t);
          });
          const sig = [
            ...key.map((t) => tokenOf(store, t)),
            value === null ? "" : tokenOf(store, value),
            tokenOf(store, moment),
            firing,
          ].join("|");
          const bucket = contribs.get(relation)!;
          if (!bucket.has(sig)) bucket.set(sig, { key, value, moment });
        },
      };
      if (bound !== undefined) ctx.tupleBound = bound;
      for (const rule of stratum.rules) {
        evaluateRule({ ...rule, body: [pin, ...rule.body] }, store, jsFuncs, jsRels, -1, ctx);
      }
      let changed = false;
      for (const rel of stratum.relations) {
        const decl = compiled.decls.get(rel)!;
        const fresh = foldRelation(store, compiled, decl, [...contribs.get(rel)!.values()]);
        if (!sameRows(store, rows.get(rel)!, fresh)) {
          rows.set(rel, fresh);
          changed = true;
        }
      }
      if (!changed || !stratum.recursive) break;
      if (++rounds >= ACC_ROUND_CAP) {
        throw new Error(
          `acc: stratum {${stratum.relations.join(", ")}} did not converge at moment ` +
          `${renderMoment(store, m)} after ${ACC_ROUND_CAP} rounds`,
        );
      }
    }
    if (frame !== undefined) costExit(cost!, frame);
  }
  return rows;
}

// For inspection (the web moment inspector) and displays: the relations'
// rows at the settled moment `tok`, computed from its watermark, without
// adding demand or writing tuples. `only` selects relations and dependencies
// (the result may hold more); omitted, every relation. Undefined when `tok`
// has not settled (`top` settles last, once every other moment resolved).
export function accRowsAt(
  store: Store,
  compiled: CompiledAcc,
  jsFuncs: Map<string, CompiledJs>,
  jsRels: Map<string, CompiledJsRel[]>,
  tok: number,
  only?: Iterable<string>,
): Map<string, AccRow[]> | undefined {
  const bound = store.accWatermark.get(tok);
  const m = store.momentTerms.get(tok);
  if (bound === undefined || m === undefined) return undefined;
  const rels = only === undefined ? undefined : accClosure(compiled, [...only].filter((r) => compiled.decls.has(r)));
  return computeAccAt(store, compiled, m, jsFuncs, jsRels, bound, rels);
}

// ρ(⊕ᵢ η(cᵢ)) per key group (§2.2). Generic over the op registry; no
// op-specific code here.
function foldRelation(store: Store, compiled: CompiledAcc, decl: AccDecl, contribs: Contribution[]): AccRow[] {
  const aggCol = decl.aggIndex === null ? null : decl.columns[decl.aggIndex]!;
  const name = aggCol?.kind === "agg" ? aggCol.op : "bool";
  const native = accOp(name, true);
  const factory = compiled.factories.get(name);
  // Group by key tokens.
  const groups = new Map<string, { key: Term[]; items: Contribution[] }>();
  for (const c of contribs) {
    const sig = c.key.map((t) => tokenOf(store, t)).join("|");
    let g = groups.get(sig);
    if (g === undefined) { g = { key: c.key, items: [] }; groups.set(sig, g); }
    g.items.push(c);
  }
  // A keyless relation folds its (single, possibly empty) group so ρ(e)
  // gives the zero row; a keyed relation has no row for absent keys.
  if (groups.size === 0 && decl.columns.length === (aggCol === null ? 0 : 1)) {
    groups.set("", { key: [], items: [] });
  }
  const out: AccRow[] = [];
  for (const g of groups.values()) {
    let values: Term[];
    try {
      const op = native ?? factory!(store);
      let acc = op.identity;
      for (const c of g.items) {
        const v = c.value ?? { tag: "Atom", atom: { terms: [] } };
        acc = op.combine(acc, op.inject(v, c.moment, store, decl.relation), store);
      }
      values = op.readout(acc, store);
    } catch (e) {
      if (native) throw e;
      throw new Error(`acc '${decl.relation}': ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const groupMoment = leastUpperBound(store, g.items.map((c) => c.moment));
    for (const value of values) {
      const terms: Term[] = [];
      let vi = 0;
      for (let i = 0; i < decl.columns.length; i++) {
        if (i === decl.aggIndex) {
          terms.push(hashconsTerm(value, store.hash));
        } else {
          terms.push(g.key[vi++]!);
        }
      }
      out.push({ terms, moment: groupMoment });
    }
  }
  return out;
}

function rowSig(store: Store, r: AccRow): string {
  // Even a losing contribution can advance the moment without changing the value.
  // Acc readers propagate that moment, and @last observes it.
  return [tokenOf(store, r.moment), ...r.terms.map((t) => tokenOf(store, t))].join("|");
}

function sameRows(store: Store, a: readonly AccRow[], b: readonly AccRow[]): boolean {
  if (a.length !== b.length) return false;
  const sa = new Set(a.map((r) => rowSig(store, r)));
  return b.every((r) => sa.has(rowSig(store, r)));
}

function renderMoment(store: Store, m: Term): string {
  if (m.tag === "Symbol") return m.name;
  return `#${tokenOf(store, m)}`;
}

export interface AccHandlerOptions {
  // Relations some `not` reads: computing one also writes its `_acc-at r`
  // point row, which the read waits on (expand.ts decomposeAccRead).
  markers?: ReadonlySet<string>;
  // Relations some `!(...)` reads: they are demanded at every decision
  // point, so the rows exist before its component is enumerated
  // (constraint-query.ts reads them at the component's moment).
  constrainReads?: ReadonlySet<string>;
}

// One per store: retain a cursor into the store's `_choose` rows.
export function accHandler(
  compiled: CompiledAcc,
  jsFuncs: Map<string, CompiledJs>,
  jsRels: Map<string, CompiledJsRel[]>,
  opts: AccHandlerOptions = {},
) {
  let choiceSeen = 0;
  const scanChoices = (store: Store): void => {
    if (opts.constrainReads === undefined || opts.constrainReads.size === 0) return;
    const rows = candidatesByHead(store, "_choose");
    for (; choiceSeen < rows.length; choiceSeen++) {
      const tok = tokenOf(store, choiceMoment(store.tuples[rows[choiceSeen]!]!));
      for (const rel of opts.constrainReads) demandAcc(store, tok, rel);
    }
  };
  // Serve pending demand from the frozen snapshot. Even zero-row results
  // retire the request. Return true only if readers have new tuples.
  const serve = (store: Store, tok: number): boolean => {
    const m = store.momentTerms.get(tok)!;
    store.accPending.delete(tok);
    let done = store.accComputed.get(tok);
    if (done === undefined) { done = new Set(); store.accComputed.set(tok, done); }
    const want = [...store.accDemand.get(tok)!].filter((r) => !done.has(r));
    const need = accClosure(compiled, want);
    for (const r of need) done.add(r);
    let any = false;
    for (const rel of need) {
      if (opts.markers?.has(rel) !== true) continue;
      const relSym: Term = { tag: "Symbol", name: rel };
      const id: Term = hashconsTerm({ tag: "Id", atom: { terms: [SYM_ACC_AT_ID, relSym, m] } }, store.hash);
      if (addTuple(store, { terms: [SYM_ACC_AT, relSym, id] }, m, m)) any = true;
    }
    if (need.size === 0) return any;
    const rows = computeAccAt(store, compiled, m, jsFuncs, jsRels, store.accWatermark.get(tok), need);
    const frame = store.stats.cost !== undefined ? costEnter(store.stats.cost, "engine", 0, "acc write rows") : undefined;
    for (const [relation, rs] of rows) {
      const head: Term = { tag: "Symbol", name: relation };
      for (const r of rs) {
        const id: Term = hashconsTerm(
          { tag: "Id", atom: { terms: [SYM_ACC_ID, head, ...r.terms, m] } },
          store.hash,
        );
        const atom: Atom = { terms: [head, ...r.terms, id] };
        if (addTuple(store, atom, m, m)) any = true;
      }
    }
    if (frame !== undefined) costExit(store.stats.cost!, frame);
    return any;
  };
  return { scanChoices, serve };
}
