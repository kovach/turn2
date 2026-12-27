// v2 store: interval-bearing tuples + an output sink + the moment-order
// relation. All Term values pass through hashcons so identity comparison
// is just integer equality on Ref ids.

import { FreeLattice } from "./free-lattice.js";
import type { Atom, Span, Term } from "./term.js";
import type { Tuple } from "./types.js";
import {
  createHashcons,
  hashconsAtom,
  hashconsTerm,
  tokenOfId,
  type HashconsState,
} from "./hashcons.js";
import { createTracker, getOrCreateHead, type StatsTracker } from "./stats.js";

export interface Store {
  hash: HashconsState;
  free: FreeLattice;
  // Primitive insertion windows and scheduling counters. Edges are for display only.
  work: {
    bounds: Map<number, [Term, Term]>;
    projected: boolean;
    // Last quiet cut, including any still-blocked decisions. For inspecting
    // a partial run without using the prefix of an unfinished rule sweep.
    cut?: { moments: number; tuples: number; pending: number[] };
    scans: number;
    rounds: number;
    maxPending: number;
    maxWidth: number;
    comparisons: number;
  };
  tuples: Tuple[];
  // Parallel to `tuples`: span of the source RuleAtom that emitted each
  // tuple. `undefined` for tuples whose origin has no span (e.g. test
  // fixtures that call `addTuple` directly). Used by the editor for
  // source ↔ output highlight linking. Exception default-rule re-emits are
  // re-attributed to the original assertion's span post-fixpoint by
  // `resolveExceptionProvenance` (fixpoint.ts).
  tupleSource: (Span | undefined)[];
  // head-sym name -> tuple indices in `tuples` whose first term is that sym
  byHead: Map<string, number[]>;
  // head-sym name -> left-endpoint token -> tuple indices: the same buckets
  // split by start moment, so a match whose left endpoint is already bound
  // (every acc point read, `[l, l]`) visits only the rows at that moment
  // instead of every row the relation has had at every moment.
  byHeadL: Map<string, Map<number, number[]>>;
  // Argument indexes (`argIndexFor`): head-sym name -> indexed argument
  // positions ("1,3") -> the head's tuples bucketed by the tokens at those
  // positions, in insertion order. Built on first use, then kept current by
  // `addTuple`. Off when `!useArgIndex`.
  argIndex: Map<string, Map<string, ArgIndex>>;
  useArgIndex: boolean;
  // Groundness of hashconsed Refs (`groundStored`), memoized.
  groundRefs: Map<number, boolean>;
  // Lazy display projection; bot/top edges are implicit.
  orderBwd: Map<number, Set<number>>;
  orderFwd: Map<number, Set<number>>;
  bot: Term;
  top: Term;
  botTok: number;
  topTok: number;
  // Visible moments in activation order, not all interned timestamp expressions.
  momentTerms: Map<number, Term>;
  momentSeq: Map<number, number>;
  // Resolved moments form a down-set at a quiet return. Pending decisions
  // have settled snapshots but are not yet resolved.
  resolved: Set<number>;
  settled: Set<number>;
  // `#acc` display bookkeeping (plans/v2-acc-timeline-display.md); never
  // consulted by evaluation. `accRelations` names every declared acc
  // relation and says whether some ordinary rule reads it (static; set by
  // `runFixpoint`). `accConsulted` records, per relation, the moment tokens
  // at which an ordinary rule's point read was attempted — whether or not
  // a row matched (`evalMatch`).
  accRelations: Map<string, { readByRules: boolean }>;
  accConsulted: Map<string, Set<number>>;
  // Demand-driven `#acc` evaluation (acc.ts `accHandler`), per relation:
  // a relation's rows at a moment are computed only where something reads
  // it. `accDemand` maps a moment token to the relations asked for there —
  // by an ordinary rule's point read of the relation, a `not` read's
  // `_acc-at r` read (both in `evalMatch`), or a `_constrain` row's moment
  // for the relations some `!(...)` reads (the handler). `accComputed` maps
  // a moment to the relations whose rows have been written there (the
  // demanded ones plus the relations their acc rules read). `accPending`
  // holds the moments with a demanded relation not yet computed. Use
  // `demandAcc` to add demand. `accWatermark` maps each settled moment to
  // `tuples.length` at its settle: the rows at `m` are a pure function of
  // the tuples with index below it (the store is append-only, and by the
  // immutability of the order — whether an old tuple is
  // alive at `m` never changes), so they can be computed at any later time
  // and equal the settle-time snapshot.
  accDemand: Map<number, Set<string>>;
  accPending: Set<number>;
  accComputed: Map<number, Set<string>>;
  accWatermark: Map<number, number>;
  // Dedup set for tuples, keyed as `${atomTok},${lTok},${rTok}`.
  tupleSet: Set<string>;
  // Hard cap on inserted tuples. When exceeded, `addTuple` throws GasError;
  // `runFixpoint` catches it and surfaces a `gas` status. 0 disables the
  // check (initial value; runFixpoint sets a real budget).
  tupleGas: number;
  // Semi-naive evaluation: monotone round counter, bumped by the fixpoint
  // loop. Tuples carry the round they were inserted in (`gens`), so the
  // match candidate filter can split candidates into old/delta/any buckets.
  // Starts at 1 so that round-1 inserts get `gen === 1` and the inner-loop
  // delta filter (`gen === iteration - 1`) becomes nontrivial only from
  // round 2 onward — exactly the v1 contract.
  iteration: number;
  // Parallel to `tuples`: insertion-round of each tuple.
  gens: number[];
  // Diagnostic: number of `addTuple` calls rejected because the tuple was
  // already in `tupleSet`. With strict semi-naive (gen-strict any/old)
  // this would be 0; with our loose `any`, within-sweep cascades can
  // produce a tuple via the "any" path in round K and again via the
  // "delta" path in round K+1, so it's expected to be nonzero.
  tupleDupes: number;
  // Empty-delta short-circuit. `currHeads` accumulates head symbols of
  // tuples inserted during the *current* round; `prevHeads` is the
  // snapshot from the previous round. `innerLoop` swaps them when it
  // bumps `iteration`. A variant whose delta atom's head is not in
  // `prevHeads` can be skipped wholesale — there can be no delta-bucket
  // candidate for it this round.
  prevHeads: Set<string>;
  currHeads: Set<string>;
  // Diagnostic counters. Always present; counters are unconditional integer
  // adds (cheap). Only `wallMs` and report formatting consult `enabled`.
  // See plans/v2-stats-tracker.md.
  stats: StatsTracker;
}

export interface StoreOptions {
  // Index stored tuples by bound argument positions (default on).
  argIndex?: boolean;
}

// One argument index: `positions` are atom term positions (1 = the first
// argument after the head; 0, the head's slot, stands for the left
// endpoint, since the head is fixed per index). A stored tuple whose argument at an indexed
// position is not ground would unify with any probe, so it makes the index
// `usable: false` and lookups fall back to the head bucket (stored tuples
// are ground in practice; this is a guard).
export interface ArgIndex {
  positions: number[];
  buckets: Map<string | number, number[]>;
  usable: boolean;
}

// Sentinel thrown by `addTuple` when `tupleGas` is exhausted. Caught by
// `runFixpoint` so deeply nested CPS evaluator state can unwind cleanly.
export class GasError extends Error {
  constructor() { super("v2: tupleGas exhausted"); }
}

export function createStore(opts: StoreOptions = {}): Store {
  const hash = createHashcons();
  const bot = hashconsTerm({ tag: "Symbol", name: "bot" }, hash);
  const top = hashconsTerm({ tag: "Symbol", name: "top" }, hash);
  const botTok = tokenOfId(bot, hash);
  const topTok = tokenOfId(top, hash);
  const momentTerms = new Map<number, Term>([[botTok, bot], [topTok, top]]);
  return {
    hash,
    work: {
      bounds: new Map<number, [Term, Term]>(), projected: false,
      scans: 0, rounds: 0, maxPending: 0, maxWidth: 0, comparisons: 0,
    },
    free: new FreeLattice(botTok, topTok),
    tuples: [],
    tupleSource: [],
    byHead: new Map(),
    byHeadL: new Map(),
    argIndex: new Map(),
    useArgIndex: opts.argIndex ?? true,
    groundRefs: new Map(),
    orderFwd: new Map(),
    bot,
    top,
    botTok,
    topTok,
    momentTerms,
    momentSeq: new Map(),
    orderBwd: new Map(),
    resolved: new Set(),
    settled: new Set(),
    accRelations: new Map(),
    accConsulted: new Map(),
    accDemand: new Map(),
    accPending: new Set(),
    accComputed: new Map(),
    accWatermark: new Map(),
    tupleSet: new Set(),
    tupleGas: 0,
    iteration: 1,
    gens: [],
    tupleDupes: 0,
    prevHeads: new Set(),
    currHeads: new Set(),
    stats: createTracker(false),
  };
}

export function intern(store: Store, term: Term): Term {
  return hashconsTerm(term, store.hash);
}

export function internAtom(store: Store, atom: Atom): Atom {
  return hashconsAtom(atom, store.hash);
}

export function tokenOf(store: Store, term: Term): number {
  return tokenOfId(term, store.hash);
}

// Add a tuple. Returns true iff the tuple was new. Assumes endpoints are
// already interned; the atom's `terms` may be a mix of Refs and atomic Terms
// (Symbol/Variable/Wildcard) — we re-hashcons to obtain a stable id.
export function addTuple(
  store: Store,
  atom: Atom,
  l: Term,
  r: Term,
  span?: Span,
  sourceRuleIdx?: number,
): boolean {
  const atomRef = hashconsTerm({ tag: "Atom", atom }, store.hash);
  const atomTok = tokenOfId(atomRef, store.hash);
  const lTok = tokenOf(store, l);
  const rTok = tokenOf(store, r);
  activateFreeMoment(store, lTok);
  activateFreeMoment(store, rTok);
  const key = `${atomTok},${lTok},${rTok}`;
  if (store.tupleSet.has(key)) {
    store.tupleDupes++;
    if (sourceRuleIdx !== undefined && sourceRuleIdx >= 0) {
      const rs = store.stats.rules[sourceRuleIdx];
      if (rs !== undefined) rs.tuplesDeduped++;
    }
    return false;
  }
  if (store.tupleGas > 0 && store.tuples.length >= store.tupleGas) {
    throw new GasError();
  }
  store.tupleSet.add(key);
  const t: Tuple = { atom, l, r };
  const idx = store.tuples.length;
  store.tuples.push(t);
  store.tupleSource.push(span);
  store.gens.push(store.iteration);
  const head = atom.terms[0];
  if (head !== undefined && head.tag === "Symbol") {
    let bucket = store.byHead.get(head.name);
    if (bucket === undefined) {
      bucket = [];
      store.byHead.set(head.name, bucket);
    }
    bucket.push(idx);
    let byL = store.byHeadL.get(head.name);
    if (byL === undefined) { byL = new Map(); store.byHeadL.set(head.name, byL); }
    const lBucket = byL.get(lTok);
    if (lBucket === undefined) byL.set(lTok, [idx]);
    else lBucket.push(idx);
    const argIdx = store.argIndex.get(head.name);
    if (argIdx !== undefined) for (const ai of argIdx.values()) argIndexAdd(store, ai, atom.terms, l, idx);
    store.currHeads.add(head.name);
    const hs = getOrCreateHead(store.stats, head.name);
    hs.bucketSize = bucket.length;
    if (bucket.length > hs.peakBucketSize) hs.peakBucketSize = bucket.length;
  }
  if (sourceRuleIdx !== undefined && sourceRuleIdx >= 0) {
    const rs = store.stats.rules[sourceRuleIdx];
    if (rs !== undefined) rs.tuplesEmitted++;
  }
  const cf = store.stats.cost?.cur;
  if (cf !== undefined) cf.entry.added++;
  return true;
}

export function insertFreeMoment(store: Store, term: Term, l: Term, r: Term): void {
  const tok = tokenOf(store, term), lo = tokenOf(store, l), hi = tokenOf(store, r);
  store.free.fresh(tok, lo, hi);
  if (store.momentTerms.has(tok)) return;
  activateFreeMoment(store, lo);
  activateFreeMoment(store, hi);
  store.work.bounds.set(tok, [l, r]);
  store.momentSeq.set(tok, store.momentSeq.size);
  store.momentTerms.set(tok, term);
}

// The v3 display bridge supplies each primitive as two consecutive edges
// (lo, fresh), (fresh, hi). Import whole windows, never mutate the order.
const bridgeWindows = new WeakMap<Store, [Term, Term]>();
export function addOrder(store: Store, lt: Term, gt: Term): void {
  const pending = bridgeWindows.get(store);
  if (!pending) { bridgeWindows.set(store, [lt, gt]); return; }
  if (tokenOf(store, pending[1]) !== tokenOf(store, lt)) throw new Error("expected a complete display window");
  bridgeWindows.delete(store);
  insertFreeMoment(store, lt, pending[0], gt);
}

// Compounds used only in matches or provenance stay implicit.
function activateFreeMoment(store: Store, tok: number): void {
  if (store.momentTerms.has(tok)) return;
  const term = store.free.terms.get(tok);
  if (!term) throw new Error(`unregistered free moment ${tok}`);
  store.momentSeq.set(tok, store.momentSeq.size);
  store.momentTerms.set(tok, term);
}

// Only for returned stores. Replay activation order; primitive edges follow
// the insertion window, compounds link to the closest visible neighbors.
export function ensureDisplayGraph(store: Store): void {
  if (store.work.projected) return;
  function edge(a: number, b: number) {
    if (a === store.botTok || b === store.topTok) return;
    if (!store.orderFwd.has(a)) store.orderFwd.set(a, new Set());
    if (!store.orderBwd.has(b)) store.orderBwd.set(b, new Set());
    store.orderFwd.get(a)!.add(b);
    store.orderBwd.get(b)!.add(a);
  }
  for (const tok of store.momentSeq.keys()) {
    const bounds = store.work.bounds.get(tok);
    if (bounds) {
      edge(tokenOf(store, bounds[0]), tok);
      edge(tok, tokenOf(store, bounds[1]));
      continue;
    }
    const below = new Set<number>(), above = new Set<number>();
    for (const t of store.momentSeq.keys()) {
      if (t === tok) break;
      if (store.free.le(t, tok)) below.add(t);
      else if (store.free.le(tok, t)) above.add(t);
    }
    for (const t of below) {
      if (![...(store.orderFwd.get(t) ?? [])].some(s => below.has(s))) edge(t, tok);
    }
    for (const t of above) {
      if (![...(store.orderBwd.get(t) ?? [])].some(s => above.has(s))) edge(tok, t);
    }
  }
  store.work.projected = true;
}

export function lessThan(store: Store, a: Term, b: Term): boolean {
  const x = tokenOf(store, a), y = tokenOf(store, b);
  // Semantically equal expressions share a token.
  return x !== y && store.free.le(x, y);
}

export function lessEq(store: Store, a: Term, b: Term): boolean {
  return store.free.le(tokenOf(store, a), tokenOf(store, b));
}

export function intervalContains(
  store: Store,
  outerL: Term, outerR: Term,
  innerL: Term, innerR: Term,
): boolean {
  return lessEq(store, outerL, innerL) && lessEq(store, innerR, outerR);
}

// Record that `relation`'s rows at the moment `tok` are read (store.ts
// `accDemand`). A relation already computed there needs nothing more;
// otherwise the moment is pending until the acc handler computes it (at
// settle, or later from the watermark).
export function demandAcc(store: Store, tok: number, relation: string): void {
  activateFreeMoment(store, tok);
  let d = store.accDemand.get(tok);
  if (d === undefined) { d = new Set(); store.accDemand.set(tok, d); }
  if (d.has(relation)) return;
  d.add(relation);
  if (store.accComputed.get(tok)?.has(relation) !== true) store.accPending.add(tok);
}

// Tuple candidates whose first term is the given symbol. Returned by index
// in `tuples` so callers can iterate without copying.
export function candidatesByHead(store: Store, head: string): readonly number[] {
  return store.byHead.get(head) ?? [];
}

const NO_CANDIDATES: readonly number[] = [];

// Candidates with the given head whose left endpoint is the moment `l`, when
// `l` is ground (a Ref or Symbol); otherwise every candidate with the head.
// A ground endpoint unifies only with a token-equal stored endpoint, so the
// narrowing never drops a tuple `candidatesByHead` would have matched.
export function candidatesByHeadAt(store: Store, head: string, l: Term): readonly number[] {
  if (l.tag !== "Ref" && l.tag !== "Symbol") return candidatesByHead(store, head);
  return store.byHeadL.get(head)?.get(tokenOf(store, l)) ?? NO_CANDIDATES;
}

// The argument index on `head` at `positions` (sorted, 1-based atom term
// positions), building it from the head's tuples on first use. Undefined
// when indexing is off or the index met a non-ground argument.
export function argIndexFor(store: Store, head: string, positions: number[]): ArgIndex | undefined {
  if (!store.useArgIndex) return undefined;
  const pk = positions.join(",");
  let byPos = store.argIndex.get(head);
  if (byPos === undefined) { byPos = new Map(); store.argIndex.set(head, byPos); }
  let ai = byPos.get(pk);
  if (ai === undefined) {
    ai = { positions, buckets: new Map(), usable: true };
    for (const idx of store.byHead.get(head) ?? NO_CANDIDATES) {
      const t = store.tuples[idx]!;
      argIndexAdd(store, ai, t.atom.terms, t.l, idx);
    }
    byPos.set(pk, ai);
  }
  return ai.usable ? ai : undefined;
}

// The bucket key for ground terms at an index's positions (`l` at
// position 0): the token for one position, the joined tokens otherwise.
// Undefined if any is not ground.
export function argKey(
  store: Store, terms: readonly Term[], positions: number[], l: Term | undefined,
): string | number | undefined {
  if (positions.length === 1) {
    const p = positions[0]!;
    const t = p === 0 ? l : terms[p];
    return t !== undefined && groundStored(store, t) ? tokenOf(store, intern(store, t)) : undefined;
  }
  const toks: number[] = [];
  for (const p of positions) {
    const t = p === 0 ? l : terms[p];
    if (t === undefined || !groundStored(store, t)) return undefined;
    toks.push(tokenOf(store, intern(store, t)));
  }
  return toks.join(",");
}

function argIndexAdd(store: Store, ai: ArgIndex, terms: readonly Term[], l: Term, idx: number): void {
  if (!ai.usable) return;
  const key = argKey(store, terms, ai.positions, l);
  if (key === undefined) { ai.usable = false; ai.buckets.clear(); return; }
  const b = ai.buckets.get(key);
  if (b === undefined) ai.buckets.set(key, [idx]);
  else b.push(idx);
}

// No Variable or Wildcard anywhere inside (Refs walked through the hashcons
// table, memoized per Ref).
export function groundStored(store: Store, t: Term): boolean {
  switch (t.tag) {
    case "Variable":
    case "Wildcard":
      return false;
    case "Symbol":
      return true;
    case "Atom":
    case "Id":
      return t.atom.terms.every((x) => groundStored(store, x));
    case "Ref": {
      const known = store.groundRefs.get(t.id);
      if (known !== undefined) return known;
      const atom = store.hash.refToAtom.get(t.id);
      const g = atom === undefined || atom.terms.every((x) => groundStored(store, x));
      store.groundRefs.set(t.id, g);
      return g;
    }
  }
}

export function leastUpperBound(store: Store, moments: readonly Term[]): Term {
  return moments.reduce((a, b) => latticeMax(store, a, b), store.bot);
}

export function latticeMax(store: Store, a: Term, b: Term): Term {
  return latticeOp(store, "max", a, b);
}

export function latticeMin(store: Store, a: Term, b: Term): Term {
  return latticeOp(store, "min", a, b);
}

const LATTICE_HEAD: Record<"max" | "min", Term> = {
  max: { tag: "Symbol", name: "*max" },
  min: { tag: "Symbol", name: "*min" },
};

function momentTermOf(store: Store, tok: number): Term {
  const t = store.momentTerms.get(tok);
  if (t === undefined) throw new Error(`internal: moment token ${tok} has no term`);
  return t;
}

function latticeOp(store: Store, kind: "max" | "min", a: Term, b: Term): Term {
  const x = tokenOf(store, a), y = tokenOf(store, b);
  const t = store.free.combine(kind, x, y, () => {
    const term = intern(store, { tag: "Id", atom: { terms: [LATTICE_HEAD[kind], a, b] } });
    const tok = tokenOf(store, term);
    store.free.terms.set(tok, term);
    return tok;
  });
  return store.free.terms.get(t) ?? momentTermOf(store, t);
}
