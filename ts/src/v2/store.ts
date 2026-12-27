// v2 store: interval-bearing tuples + an output sink + the moment-order
// relation. All Term values pass through hashcons so identity comparison
// is just integer equality on Ref ids.

// Moment-order strategy. "old" preserves the lazy DFS + ltPos/ltNeg memo
// path; eager bookkeeping is fully inert in this mode. "eager" maintains
// the full forward closure `gt[a] = { b | a < b }` plus a thin back-edge
// map `orderBwd` used only at insert time to enumerate ancestors.
// `const` so V8 can dead-code-eliminate the unused branch.
export const ORDER_STRATEGY: "old" | "eager" = "old";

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
  // Moment-lattice mode (`createStore({ lattice: true })`; see the "Moment
  // lattice" section below). Off by default: `max` / `min` of incomparable
  // moments fail relationally (the original semantics). On: they build a
  // `(*max ...)` / `(*min ...)` lattice-node moment instead.
  lattice: boolean;
  free: FreeLattice | undefined;
  // Work mode records insertion bounds for lazy display projection, never
  // order edges during evaluation. Counters exclude display operations.
  work?: {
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
  // Lattice-node moments by token: the node's kind and its element tokens
  // (an antichain, sorted by token). Empty unless `lattice`.
  latticeNodes: Map<number, LatticeNode>;
  // Memo for `latticeLe` (lattice mode only), same contract as
  // `ltPos` / `ltNeg`: positives are permanent, negatives are cleared on
  // every edge insert.
  lePos: Map<number, Set<number>>;
  leNeg: Map<number, Set<number>>;
  // `ltClosedAt` for `reachTok` (lattice mode only): the `momentSeq` size
  // when `lePos[a]` last held a's complete reachability set, which answers
  // "no" for every moment older than that without a walk. Cleared when a
  // lattice node is created: its wiring adds edges between existing moments
  // one at a time, querying in between, so a set taken meanwhile can miss
  // some.
  leClosedAt: Map<number, number>;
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
  // Forward adjacency on the moment-order relation. Keyed and valued by
  // hashcons token (NodeId from tokenOfId). Closure is computed lazily by
  // BFS in `lessThan`.
  orderFwd: Map<number, Set<number>>;
  bot: Term;
  top: Term;
  botTok: number;
  topTok: number;
  // Token → Term recovery for moments — populated by addOrder, addTuple
  // (endpoints), and createStore (bot/top). Used by leastUpperBound to
  // return a Term when the LUB is a moment not in the input set.
  momentTerms: Map<number, Term>;
  // Dedup set for moment-order edges already asserted, keyed as
  // `${ltTok},${gtTok}`. Avoids re-walking the closure during inserts.
  edgeSet: Set<string>;
  // Memoization for `lessThanTok`. `ltPos` records pairs known to satisfy
  // a < b — monotone w.r.t. edge inserts, never invalidated. `ltNeg` records
  // pairs known to be false at the time they were computed; cleared on every
  // `addOrder` since a new edge can flip a previous `false` to `true`.
  ltPos: Map<number, Set<number>>;
  ltNeg: Map<number, Set<number>>;
  // Creation sequence number of each moment token (the order in which
  // `momentTerms` first saw it), and, per token `a`, the sequence number at
  // which `ltPos[a]` was last made complete by an exhaustive DFS. By the
  // creation-time ordering invariant (see `addOrder`) the order between two
  // existing moments never changes, so a complete closure answers every
  // query about a moment that existed when it was computed.
  momentSeq: Map<number, number>;
  ltClosedAt: Map<number, number>;
  // Eager-strategy state. Populated only when ORDER_STRATEGY === "eager".
  // `gt[a]` is the full forward closure { b | a < b }.
  gt: Map<number, Set<number>>;
  // Immediate predecessors of each moment over asserted edges (not the
  // closure): `orderBwd[b] = { a | addOrder(a, b) }`. Maintained under both
  // strategies. The eager branch back-walks ancestors with it; the moment
  // walk (moment-walk.ts) computes its frontier from it. Bot/top edges are
  // implicit and never recorded — `bot` is a predecessor of everything.
  orderBwd: Map<number, Set<number>>;
  // Moments the moment walk has resolved (plans/v2-moment-walk.md): the
  // non-monotone part has run to completion at each of them. Kept as a
  // down-set of the moment order — a moment is marked only once everything
  // strictly below it is marked. In-memory only: every run starts from a
  // fresh store.
  resolved: Set<number>;
  // Moments whose `settle` hooks have run (moment-walk.ts `settleMoments`):
  // the walk was quiet there, and the acc snapshot at the moment is fixed
  // (`accWatermark`; its rows are written then or on demand). A superset of
  // `resolved` — a moment with a pending choice is settled but not
  // resolved.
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
  // creation-time ordering invariant — `addOrder` — whether an old tuple is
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

export interface LatticeNode {
  kind: "max" | "min";
  elems: number[];
}

export interface StoreOptions {
  // Moment-lattice semantics for `max` / `min` (see `latticeMax`).
  lattice?: boolean;
  freeLattice?: boolean;
  scheduler?: "walk" | "work";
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
  if (opts.scheduler === "work" && !opts.freeLattice) throw new Error("work scheduler requires free-lattice time");
  if ((opts.lattice || opts.freeLattice) && ORDER_STRATEGY !== "old") {
    throw new Error("v2: lattice mode requires ORDER_STRATEGY 'old'");
  }
  const hash = createHashcons();
  const bot = hashconsTerm({ tag: "Symbol", name: "bot" }, hash);
  const top = hashconsTerm({ tag: "Symbol", name: "top" }, hash);
  const botTok = tokenOfId(bot, hash);
  const topTok = tokenOfId(top, hash);
  const momentTerms = new Map<number, Term>([[botTok, bot], [topTok, top]]);
  return {
    hash,
    lattice: !!(opts.lattice || opts.freeLattice),
    ...(opts.scheduler === "work" ? { work: {
      bounds: new Map<number, [Term, Term]>(), projected: false,
      scans: 0, rounds: 0, maxPending: 0, maxWidth: 0, comparisons: 0,
    } } : {}),
    free: opts.freeLattice ? new FreeLattice(botTok, topTok) : undefined,
    latticeNodes: new Map(),
    lePos: new Map(),
    leNeg: new Map(),
    leClosedAt: new Map(),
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
    edgeSet: new Set(),
    ltPos: new Map(),
    ltNeg: new Map(),
    momentSeq: new Map(),
    ltClosedAt: new Map(),
    gt: new Map(),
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
  if (store.free) {
    activateFreeMoment(store, lTok);
    activateFreeMoment(store, rTok);
  }
  if (!store.momentTerms.has(lTok)) { store.momentTerms.set(lTok, l); store.momentSeq.set(lTok, store.momentSeq.size); }
  if (!store.momentTerms.has(rTok)) { store.momentTerms.set(rTok, r); store.momentSeq.set(rTok, store.momentSeq.size); }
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

// Assert lt < gt. No-op if already known. Bot/top edges are implicit and
// not stored.
//
// Creation-time ordering invariant: the evaluator only ever asserts order
// edges that involve a moment *as it is created* — an emit places its fresh
// `l` / `r` inside the current window (`XL < l < r < XR`), and that window is
// already known to be non-empty (`XL ≤ XR`, checked by the match `Le`s). So
// an edge never orders two pre-existing moments that were not already
// ordered: once both of two moments exist, whether they are comparable is
// fixed for the rest of the run. (The scheduler / comp-aggregate
// `addOrder(blocked.l, blocked.r)` calls are always already implied or
// bot/top no-ops.) Lattice mode depends on this — it is what makes collapsing
// `max(a, b)` to `b` when `a ≤ b` deterministic, and lets a lattice node be
// wired to its covers once, at creation. Not enforced here.
export function addOrder(store: Store, lt: Term, gt: Term): void {
  if (store.free) throw new Error("free moments require a complete insertion window");
  recordEdge(store, lt, gt);
}

// The graph in free mode is only a projection for the walk and timeline.
// A primitive's comparisons to all older terms factor through its bounds.
export function insertFreeMoment(store: Store, term: Term, l: Term, r: Term): void {
  const tok = tokenOf(store, term), lo = tokenOf(store, l), hi = tokenOf(store, r);
  store.free!.fresh(tok, lo, hi);
  if (store.momentTerms.has(tok)) return;
  activateFreeMoment(store, lo);
  activateFreeMoment(store, hi);
  if (store.work) {
    store.work.bounds.set(tok, [l, r]);
    store.momentSeq.set(tok, store.momentSeq.size);
    store.momentTerms.set(tok, term);
    return;
  }
  recordEdge(store, l, term);
  recordEdge(store, term, r);
}

// A compound used only for matching or aggregate provenance stays implicit.
// When needed, link it to the closest already visible predecessors/successors.
function activateFreeMoment(store: Store, tok: number): void {
  if (store.momentTerms.has(tok)) return;
  const free = store.free!;
  const term = free.terms.get(tok);
  if (!term) throw new Error(`unregistered free moment ${tok}`);
  if (store.work) {
    store.momentSeq.set(tok, store.momentSeq.size);
    store.momentTerms.set(tok, term);
    return;
  }
  const below = new Set<number>(), above = new Set<number>();
  for (const t of store.momentTerms.keys()) {
    if (t === store.botTok || t === store.topTok) continue;
    if (free.le(t, tok)) below.add(t);
    else if (free.le(tok, t)) above.add(t);
  }
  store.momentTerms.set(tok, term);
  store.momentSeq.set(tok, store.momentSeq.size);
  for (const t of below) {
    if (![...(store.orderFwd.get(t) ?? [])].some(s => below.has(s))) recordEdge(store, momentTermOf(store, t), term);
  }
  for (const t of above) {
    if (![...(store.orderBwd.get(t) ?? [])].some(s => above.has(s))) recordEdge(store, term, momentTermOf(store, t));
  }
}

// Called only on a returned store. Replay visibility in insertion order so
// the existing timeline/acc views can use their ordinary graph algorithms.
export function ensureDisplayGraph(store: Store): void {
  if (!store.work || store.work.projected) return;
  const { work, ...rest } = store;
  const view: Store = { ...rest, momentSeq: new Map(),
    momentTerms: new Map([[store.botTok, store.bot], [store.topTok, store.top]]) };
  for (const [tok, term] of store.momentTerms) {
    const bounds = work.bounds.get(tok);
    if (!bounds) activateFreeMoment(view, tok);
    else {
      recordEdge(view, bounds[0], term);
      recordEdge(view, term, bounds[1]);
    }
  }
  work.projected = true;
}

function recordEdge(store: Store, lt: Term, gt: Term): void {
  const ltTok = tokenOf(store, lt);
  const gtTok = tokenOf(store, gt);
  if (!store.momentTerms.has(ltTok)) { store.momentTerms.set(ltTok, lt); store.momentSeq.set(ltTok, store.momentSeq.size); }
  if (!store.momentTerms.has(gtTok)) { store.momentTerms.set(gtTok, gt); store.momentSeq.set(gtTok, store.momentSeq.size); }
  if (ltTok === gtTok) return;
  if (ltTok === store.botTok || gtTok === store.topTok) return;
  if (ORDER_STRATEGY === "old") {
    const key = `${ltTok},${gtTok}`;
    if (store.edgeSet.has(key)) return;
    store.edgeSet.add(key);
    // A new edge can convert previously-false reachability into true; ltPos
    // remains valid (monotone), but ltNeg must be discarded.
    store.ltNeg.clear();
    store.leNeg.clear();
    let succs = store.orderFwd.get(ltTok);
    if (succs === undefined) {
      succs = new Set();
      store.orderFwd.set(ltTok, succs);
    }
    succs.add(gtTok);
    let preds = store.orderBwd.get(gtTok);
    if (preds === undefined) { preds = new Set(); store.orderBwd.set(gtTok, preds); }
    preds.add(ltTok);
    return;
  }
  // Eager: maintain `gt` as full forward closure.
  // 1. Already implied → no-op.
  const gtLt = store.gt.get(ltTok);
  if (gtLt !== undefined && gtLt.has(gtTok)) return;
  // 2. Reverse edge already implied → cycle.
  const gtGt = store.gt.get(gtTok);
  if (gtGt !== undefined && gtGt.has(ltTok)) {
    throw new Error("v2: moment-order cycle");
  }
  // 3. Enumerate ancestors of ltTok (including ltTok itself) via back-DFS
  //    over orderBwd. Each ancestor x gains the new descendants B = gt[gt] ∪ {gt}.
  const ancestors = collectAncestors(store, ltTok);
  const newDescendants: number[] = [gtTok];
  if (gtGt !== undefined) for (const t of gtGt) newDescendants.push(t);
  for (const x of ancestors) {
    let row = store.gt.get(x);
    if (row === undefined) { row = new Set(); store.gt.set(x, row); }
    for (const d of newDescendants) row.add(d);
  }
  // 4. Record the immediate back-edge for future ancestor walks.
  let preds = store.orderBwd.get(gtTok);
  if (preds === undefined) { preds = new Set(); store.orderBwd.set(gtTok, preds); }
  preds.add(ltTok);
}

// Back-DFS over `orderBwd` returning { node | node ≤ start } as token list.
// Includes `start` itself. Eager strategy only.
function collectAncestors(store: Store, start: number): number[] {
  const out: number[] = [start];
  const seen = new Set<number>([start]);
  const stack = [start];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const preds = store.orderBwd.get(cur);
    if (preds === undefined) continue;
    for (const p of preds) {
      if (seen.has(p)) continue;
      seen.add(p);
      out.push(p);
      stack.push(p);
    }
  }
  return out;
}

// The moments at or below / at or above `m` over the current asserted edges
// (bot/top implicit, as in `lessThanTok`). An acc computation at `m` asks
// `l ≤ m` and `m ≤ r` once per stored tuple; answering those from two
// walks per computation replaces a closure walk per tuple's endpoint, which
// `lessThanTok` redoes whenever newer moments exist than its cached closure.
// The order graph does not change while acc rows are computed. Not built
// under the eager strategy.
//
// In lattice mode `≤` is `latticeLe`, which is reachability except at
// lattice nodes: a join is below `b` iff all its elements are, and `a` is
// below a meet iff it is below all its elements, whether or not an edge
// path exists (a moment created after a join, above all its elements, has
// no edge from the join). So the cone starts from reachability (for a join
// `m`, the intersection of its elements' up-walks; for a meet `m`, of its
// elements' down-walks) and then decides each join (down) / meet (up) by its
// elements alone. One pass suffices: a join's elements are never joins and
// a meet's never meets, so their membership is already exact. Creating a
// lattice node adds edges between existing moments, so a lattice cone is
// valid only while the node count is unchanged (`nodes`; `coneLe` declines
// otherwise).
export interface MomentCone {
  tok: number;
  down: Set<number>;
  up: Set<number>;
  nodes?: number;
}

export function momentCone(store: Store, m: Term): MomentCone | undefined {
  if (store.free || ORDER_STRATEGY !== "old") return undefined;
  const tok = tokenOf(store, m);
  const walk = (adj: Map<number, Set<number>>, from: number): Set<number> => {
    const seen = new Set<number>([from]);
    const stack = [from];
    while (stack.length > 0) {
      const next = adj.get(stack.pop()!);
      if (next === undefined) continue;
      for (const x of next) {
        if (!seen.has(x)) { seen.add(x); stack.push(x); }
      }
    }
    return seen;
  };
  if (!store.lattice) return { tok, down: walk(store.orderBwd, tok), up: walk(store.orderFwd, tok) };
  const node = store.latticeNodes.get(tok);
  // Reachability from `tok`, or for a node on the structural side, from all
  // of its elements.
  const base = (adj: Map<number, Set<number>>, structural: LatticeNode["kind"]): Set<number> => {
    if (node?.kind !== structural) return walk(adj, tok);
    const [first, ...rest] = node.elems.map((e) => walk(adj, e));
    for (const r of rest) for (const x of first!) if (!r.has(x)) first!.delete(x);
    first!.add(tok);
    return first!;
  };
  const down = base(store.orderBwd, "min");
  const up = base(store.orderFwd, "max");
  for (const [n, nn] of store.latticeNodes) {
    if (n === tok) continue;
    const set = nn.kind === "max" ? down : up;
    if (nn.elems.every((e) => set.has(e))) set.add(n);
    else set.delete(n);
  }
  return { tok, down, up, nodes: store.latticeNodes.size };
}

// `a ≤ b` when one side is the cone's moment (same answer as `lessEq`);
// undefined otherwise. Distinct moments are below each other only strictly,
// so in lattice mode (where `latticeLe` can hold both ways) `a ≤ m` also
// needs `m ≰ a`, as `lessThanTok` does; this also answers `a < b`.
export function coneLe(store: Store, cone: MomentCone, aTok: number, bTok: number): boolean | undefined {
  if (aTok === bTok) return true;
  if (cone.nodes !== undefined && cone.nodes !== store.latticeNodes.size) return undefined;
  const m = cone.tok;
  if (bTok === m) {
    if (aTok === store.topTok || m === store.botTok) return false;
    if (aTok === store.botTok || m === store.topTok) return true;
    return cone.down.has(aTok) && !(store.lattice && cone.up.has(aTok));
  }
  if (aTok === m) {
    if (m === store.topTok || bTok === store.botTok) return false;
    if (m === store.botTok || bTok === store.topTok) return true;
    return cone.up.has(bTok) && !(store.lattice && cone.down.has(bTok));
  }
  return undefined;
}

// Strict less-than over the moment-order relation, with bot/top sentinels
// universally below/above every other moment.
export function lessThan(store: Store, a: Term, b: Term): boolean {
  const aTok = tokenOf(store, a);
  const bTok = tokenOf(store, b);
  return lessThanTok(store, aTok, bTok);
}

function lessThanTok(store: Store, aTok: number, bTok: number): boolean {
  if (aTok === bTok) return false;
  if (store.free) return store.free.le(aTok, bTok); // distinct canonical tokens
  if (store.lattice) return latticeLe(store, aTok, bTok) && !latticeLe(store, bTok, aTok);
  if (aTok === store.topTok) return false;
  if (bTok === store.botTok) return false;
  if (aTok === store.botTok) return true;
  if (bTok === store.topTok) return true;
  if (ORDER_STRATEGY === "eager") {
    return store.gt.get(aTok)?.has(bTok) ?? false;
  }
  const pos = store.ltPos.get(aTok);
  if (pos !== undefined && pos.has(bTok)) return true;
  const neg = store.ltNeg.get(aTok);
  if (neg !== undefined && neg.has(bTok)) return false;
  // A complete closure of aTok computed after bTok existed decides the query.
  const closedAt = store.ltClosedAt.get(aTok);
  if (closedAt !== undefined) {
    const bSeq = store.momentSeq.get(bTok);
    if (bSeq !== undefined && bSeq < closedAt) return false;
  }
  // DFS closure search. Every node we reach from aTok satisfies aTok < node,
  // so cache it as we go — even on early-return for the queried bTok the
  // partial walk leaves useful positive facts behind for future queries.
  let posCache = store.ltPos.get(aTok);
  if (posCache === undefined) { posCache = new Set(); store.ltPos.set(aTok, posCache); }
  const stack = [aTok];
  const seen = new Set<number>([aTok]);
  // Exhaustive (no early exit): the visited set becomes aTok's complete
  // closure, which answers all later queries from aTok in O(1).
  let found = false;
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const succs = store.orderFwd.get(cur);
    if (succs === undefined) continue;
    for (const s of succs) {
      if (seen.has(s)) continue;
      seen.add(s);
      posCache.add(s);
      if (s === bTok) found = true;
      stack.push(s);
    }
  }
  store.ltClosedAt.set(aTok, store.momentSeq.size);
  if (found) return true;
  let negCache = store.ltNeg.get(aTok);
  if (negCache === undefined) { negCache = new Set(); store.ltNeg.set(aTok, negCache); }
  negCache.add(bTok);
  return false;
}

export function lessEq(store: Store, a: Term, b: Term): boolean {
  const aTok = tokenOf(store, a);
  const bTok = tokenOf(store, b);
  if (aTok === bTok) return true;
  return lessThanTok(store, aTok, bTok);
}

// Comparable: a < b, b < a, or a == b derivable.
export function comparable(store: Store, a: Term, b: Term): boolean {
  const aTok = tokenOf(store, a);
  const bTok = tokenOf(store, b);
  if (aTok === bTok) return true;
  return lessThanTok(store, aTok, bTok) || lessThanTok(store, bTok, aTok);
}

// Overlap match per spec: (l1, r1) overlaps (l2, r2) iff l1 <= r2 && l2 <= r1
// AND the endpoint pairs are each comparable.
export function intervalsOverlap(
  store: Store,
  l1: Term, r1: Term,
  l2: Term, r2: Term,
): boolean {
  if (!comparable(store, l1, l2)) return false;
  if (!comparable(store, r1, r2)) return false;
  if (!lessEq(store, l1, r2)) return false;
  if (!lessEq(store, l2, r1)) return false;
  return true;
}

// Aggregation containment: outer contains inner iff
// outer_l <= inner_l && inner_r <= outer_r, with comparability required.
export function intervalContains(
  store: Store,
  outerL: Term, outerR: Term,
  innerL: Term, innerR: Term,
): boolean {
  if (!comparable(store, outerL, innerL)) return false;
  if (!comparable(store, outerR, innerR)) return false;
  if (!lessEq(store, outerL, innerL)) return false;
  if (!lessEq(store, innerR, outerR)) return false;
  return true;
}

// Record that `relation`'s rows at the moment `tok` are read (store.ts
// `accDemand`). A relation already computed there needs nothing more;
// otherwise the moment is pending until the acc handler computes it (at
// settle, or later from the watermark).
export function demandAcc(store: Store, tok: number, relation: string): void {
  if (store.free) activateFreeMoment(store, tok);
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

// Least upper bound (join) of a finite set of moments under the moment-
// order partial order. Empty input returns `bot` (the join of {}).
// Singleton returns its element. Otherwise folds `lubPair`; returns null
// if any intermediate step has no unique minimum (≥2 incomparable minimal
// upper bounds). See plans/v2-moment-lub.md.
export function leastUpperBound(store: Store, moments: Term[]): Term | null {
  if (store.free) return moments.reduce((a, b) => latticeMax(store, a, b), store.bot);
  if (moments.length === 0) return store.bot;
  let acc = moments[0]!;
  for (let i = 1; i < moments.length; i++) {
    const next = lubPair(store, acc, moments[i]!);
    if (next === null) return null;
    acc = next;
  }
  return acc;
}

function lubPair(store: Store, a: Term, b: Term): Term | null {
  const aT = tokenOf(store, a);
  const bT = tokenOf(store, b);
  if (aT === bT) return a;
  if (lessThanTok(store, aT, bT)) return b;
  if (lessThanTok(store, bT, aT)) return a;
  const ua = upperSetTok(store, aT);
  const ub = upperSetTok(store, bT);
  const [small, big] = ua.size <= ub.size ? [ua, ub] : [ub, ua];
  const U = new Set<number>();
  for (const m of small) if (big.has(m)) U.add(m);
  if (U.size === 0) return null; // unreachable: top is in every upper set
  // U is upward-closed → m is non-minimal iff some asserted-edge ancestor
  // is in U. `top` is universally above other moments but has no incoming
  // edges in orderFwd, so it must be disqualified explicitly when U has
  // any other member.
  const notMin = new Set<number>();
  for (const m of U) {
    const succ = store.orderFwd.get(m);
    if (succ === undefined) continue;
    for (const n of succ) if (U.has(n)) notMin.add(n);
  }
  if (U.size > 1 && U.has(store.topTok)) notMin.add(store.topTok);
  let lub = -1;
  for (const m of U) {
    if (notMin.has(m)) continue;
    if (lub !== -1) return null; // ≥2 incomparable minimal upper bounds
    lub = m;
  }
  if (lub === -1) return null;
  return store.momentTerms.get(lub) ?? null;
}

function upperSetTok(store: Store, t: number): Set<number> {
  if (ORDER_STRATEGY === "eager") {
    const closure = store.gt.get(t);
    const out = new Set<number>(closure ?? []);
    out.add(t);
    out.add(store.topTok);
    return out;
  }
  const out = new Set<number>([t, store.topTok]);
  const stack = [t];
  while (stack.length > 0) {
    const x = stack.pop()!;
    const succ = store.orderFwd.get(x);
    if (succ === undefined) continue;
    for (const y of succ) if (!out.has(y)) { out.add(y); stack.push(y); }
  }
  return out;
}

// ===== Moment lattice (lattice mode only) =====
//
// With `store.lattice` set, `max` / `min` never fail (eval.ts `evalExpr`).
// The join / meet of two moments is:
//   - the larger / smaller argument when the two are comparable (this
//     collapse is deterministic by the creation-time ordering invariant on
//     `addOrder`: comparability of existing moments never changes);
//   - otherwise a lattice-node moment `(*max e1 .. en)` / `(*min e1 .. en)`.
//     Its elements are flattened (no `*max` directly inside a `*max`),
//     stripped of the unit (`bot` for max, `top` for min; the other sentinel
//     absorbs), reduced to an antichain, and sorted by token, so equal
//     joins / meets hashcons to the same token.
//
// A node is wired into the order graph when it is created, so the moment
// walk, the timeline and `lessThan`'s reachability see it as an ordinary
// moment: a join gets edges from its elements and to the minimal common
// upper bounds of its elements; a meet gets edges to its elements and from
// the maximal common lower bounds. Later moments are ordered against it by
// the edges asserted when *they* are created (e.g. `+ (*max ..) < l`), which
// stay conjunctive: asserting `+ j < l` for a join `j` means "l after every
// element of j", and `+ m < l` for a meet `m` means "l after every common
// lower bound of m's elements" — weaker than "after one of them", which
// would be a disjunction.
//
// `latticeLe` decides `≤` exactly over this structure: a join is below `b`
// iff all its elements are; `a` is below a meet iff it is below all its
// elements; everything else is reachability over the wired graph.

export function latticeMax(store: Store, a: Term, b: Term): Term {
  return latticeOp(store, "max", a, b);
}

export function latticeMin(store: Store, a: Term, b: Term): Term {
  return latticeOp(store, "min", a, b);
}

const LATTICE_HEAD: Record<LatticeNode["kind"], Term> = {
  max: { tag: "Symbol", name: "*max" },
  min: { tag: "Symbol", name: "*min" },
};

function momentTermOf(store: Store, tok: number): Term {
  const t = store.momentTerms.get(tok);
  if (t === undefined) throw new Error(`internal: moment token ${tok} has no term`);
  return t;
}

function latticeOp(store: Store, kind: LatticeNode["kind"], a: Term, b: Term): Term {
  if (store.free) {
    const x = tokenOf(store, a), y = tokenOf(store, b);
    const t = store.free.combine(kind, x, y, () => {
      const term = intern(store, { tag: "Id", atom: { terms: [LATTICE_HEAD[kind], a, b] } });
      const tok = tokenOf(store, term);
      store.free!.terms.set(tok, term);
      return tok;
    });
    return store.free.terms.get(t) ?? momentTermOf(store, t);
  }
  const unit = kind === "max" ? store.botTok : store.topTok;
  const absorb = kind === "max" ? store.topTok : store.botTok;
  const toks = new Set<number>();
  for (const t of [a, b]) {
    const tok = tokenOf(store, t);
    if (!store.momentTerms.has(tok)) { store.momentTerms.set(tok, t); store.momentSeq.set(tok, store.momentSeq.size); }
    const node = store.latticeNodes.get(tok);
    if (node !== undefined && node.kind === kind) for (const e of node.elems) toks.add(e);
    else toks.add(tok);
  }
  if (toks.has(absorb)) return momentTermOf(store, absorb);
  toks.delete(unit);
  // x is dropped when some other element is at least as extreme; between
  // mutually-≤ distinct tokens, the smaller token survives.
  const below = (x: number, y: number) => kind === "max" ? latticeLe(store, x, y) : latticeLe(store, y, x);
  const cand = [...toks].sort((x, y) => x - y);
  const elems = cand.filter((x) => !cand.some((y) => y !== x && below(x, y) && (!below(y, x) || y < x)));
  if (elems.length === 0) return momentTermOf(store, unit);
  if (elems.length === 1) return momentTermOf(store, elems[0]!);
  const term = intern(store, {
    tag: "Id",
    atom: { terms: [LATTICE_HEAD[kind], ...elems.map((e) => momentTermOf(store, e))] },
  });
  const tok = tokenOf(store, term);
  if (!store.latticeNodes.has(tok)) {
    store.momentTerms.set(tok, term);
    store.momentSeq.set(tok, store.momentSeq.size);
    store.latticeNodes.set(tok, { kind, elems });
    wireLatticeNode(store, tok, kind, elems);
    store.leClosedAt.clear();
  }
  return term;
}

function addEdgeTok(store: Store, a: number, b: number): void {
  addOrder(store, momentTermOf(store, a), momentTermOf(store, b));
}

// Edges from / to a new node's covers. See the section comment.
function wireLatticeNode(store: Store, n: number, kind: LatticeNode["kind"], elems: number[]): void {
  const up = kind === "max";
  // Structural side: the elements, plus older same-kind nodes related to n
  // only through the all-elements rule (a join below n whose elements are
  // spread over several of n's), filtered to the covers.
  for (const e of elems) up ? addEdgeTok(store, e, n) : addEdgeTok(store, n, e);
  const related: number[] = [];
  for (const [y, yn] of store.latticeNodes) {
    if (y === n || yn.kind !== kind || elems.includes(y)) continue;
    const rel = up ? latticeLe(store, y, n) && !latticeLe(store, n, y) : latticeLe(store, n, y) && !latticeLe(store, y, n);
    if (rel) related.push(y);
  }
  for (const y of related) {
    const covered = related.some((z) => z !== y && (up ? latticeLe(store, y, z) : latticeLe(store, z, y)));
    if (!covered) up ? addEdgeTok(store, y, n) : addEdgeTok(store, n, y);
  }
  // Other side: the extreme elements of the common upper (join) / lower
  // (meet) set of the elements. That set is closed under reachability, so an
  // element is extreme iff none of its immediate neighbours toward the
  // elements is in the set.
  const adjOut = up ? store.orderFwd : store.orderBwd;
  const adjIn = up ? store.orderBwd : store.orderFwd;
  let common: Set<number> | null = null;
  for (const e of elems) {
    const reach = closure(adjOut, e);
    if (common === null) common = reach;
    else for (const x of common) if (!reach.has(x)) common.delete(x);
  }
  if (common === null) return;
  common.delete(n);
  common.delete(store.topTok);
  common.delete(store.botTok);
  for (const x of common) {
    const ins = adjIn.get(x);
    let extreme = true;
    if (ins !== undefined) for (const p of ins) if (p !== n && common.has(p)) { extreme = false; break; }
    if (extreme) up ? addEdgeTok(store, n, x) : addEdgeTok(store, x, n);
  }
}

// Strict closure of `start` over `adj` (excluding `start` unless on a cycle).
function closure(adj: Map<number, Set<number>>, start: number): Set<number> {
  const out = new Set<number>();
  const stack = [start];
  while (stack.length > 0) {
    const x = stack.pop()!;
    const next = adj.get(x);
    if (next === undefined) continue;
    for (const y of next) if (!out.has(y)) { out.add(y); stack.push(y); }
  }
  return out;
}

// `a ≤ b` in lattice mode. Recursion depth is at most two: node elements
// are never nodes of the same kind.
function latticeLe(store: Store, a: number, b: number): boolean {
  if (a === b || a === store.botTok || b === store.topTok) return true;
  if (a === store.topTok || b === store.botTok) return false;
  if (store.lePos.get(a)?.has(b)) return true;
  if (store.leNeg.get(a)?.has(b)) return false;
  let res: boolean;
  const na = store.latticeNodes.get(a);
  const nb = store.latticeNodes.get(b);
  if (na?.kind === "max") res = na.elems.every((s) => latticeLe(store, s, b));
  else if (nb?.kind === "min") res = nb.elems.every((t) => latticeLe(store, a, t));
  else {
    // `b` existed when a's complete reachability set was taken and is not
    // in it (else the `lePos` check above answered): no walk needed.
    const closedAt = store.leClosedAt.get(a);
    const bSeq = store.momentSeq.get(b);
    res = closedAt !== undefined && bSeq !== undefined && bSeq < closedAt ? false : reachTok(store, a, b);
  }
  const memo = res ? store.lePos : store.leNeg;
  let set = memo.get(a);
  if (set === undefined) { set = new Set(); memo.set(a, set); }
  set.add(b);
  return res;
}

// Reachability over asserted edges, caching every visited node as `a ≤ x`.
// Exhaustive (no early exit), like `lessThanTok`'s walk: the visited set is
// a's complete reachability set, recorded in `leClosedAt` so later "no"
// answers about older moments need no walk.
function reachTok(store: Store, a: number, b: number): boolean {
  let pos = store.lePos.get(a);
  if (pos === undefined) { pos = new Set(); store.lePos.set(a, pos); }
  const stack = [a];
  const seen = new Set<number>([a]);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const succs = store.orderFwd.get(cur);
    if (succs === undefined) continue;
    for (const s of succs) {
      if (seen.has(s)) continue;
      seen.add(s);
      pos.add(s);
      stack.push(s);
    }
  }
  store.leClosedAt.set(a, store.momentSeq.size);
  return pos.has(b);
}
