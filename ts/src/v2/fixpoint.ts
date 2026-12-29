// Drain monotone rules, then service minimal outstanding work. New tuples
// wake the rule loop; a quiet frontier exposes choices or ends the run.

import type { Actor, ComponentOptions, FixpointStatus, Program, ProvLink, Rule } from "./types.js";
import { maxActor } from "./types.js";
import type { Span, Term } from "./term.js";
import { ACC_AT_HEAD, compileJsDefs, evaluateRule, type AccRow, type CompiledJs } from "./eval.js";
import { compileJsRels, type CompiledJsRel } from "./js-rel.js";
import { type Store, createStore, candidatesByHead, demandAcc, intern, tokenOf, GasError } from "./store.js";
import { copyHashcons } from "./hashcons.js";
import { applyExceptions, expand } from "./expand.js";
import {
  installIs,
  markDeadChoice,
  programSeededRandom,
  resolveRngChoice,
  type RngCommit,
} from "./scheduler.js";
import { runWorkRound, finishWork } from "./work-frontier.js";
import { accHandler, accRowsAt, compileAcc } from "./acc.js";
import { renderTermShallow } from "./print.js";
import { checkConstrainPlacement, computeComponents, type ConstraintPlacementError } from "./constraint-query.js";
import { attachRules, costEnter, costExit, inFrame } from "./stats.js";

import { choiceMap, replayChoices, type ChoiceInput } from "./choice-input.js";
export { captureChoices, type ChoiceInput } from "./choice-input.js";

export interface FixpointResult {
  store: Store;
  iterations: number;
  status: FixpointStatus;
  // The expanded rules the evaluator actually ran (set by `runFixpoint`;
  // absent on the inner `runLoop` results). Needed to decode per-tuple
  // bindings from the id slot (`tupleBindings` in print.ts).
  rules?: Rule[];
  // Every `rng` choice binding committed during this run, in commit order
  // (plans/v2-choice-actors.md). The harness can capture these as choice inputs
  // so a roll happens exactly once. Empty when nothing was rolled.
  rngCommits: RngCommit[];
  // Acc relations' rows at a settled moment (or `top`, the end of the run),
  // computed on the spot for inspection and displays (acc.ts `accRowsAt`;
  // nothing is written): every relation, or just `relations` and what they
  // read. Set by `runFixpoint` when the program declares acc relations.
  accAt?: (tok: number, relations?: readonly string[]) => Map<string, AccRow[]> | undefined;
}

interface RunOptions {
  stats?: boolean;
  profile?: boolean;
  random?: () => number;
  argIndex?: boolean;
}

// One startup group with no answers; then one group per accepted click.
export interface ChoiceGroup {
  answers: ChoiceInput[];
  rolls: ChoiceInput[];
}

export interface V2Session {
  readonly revision: number;
  // Detached and cached until the next answer. rngCommits covers only
  // fresh draws since that answer (or startup), never restored rolls.
  view(): FixpointResult;
  answer(revision: number, selection: readonly ChoiceInput[]): void;
}

type Binding = { moment: Term; bindings: RngCommit[] };

export function runFixpoint(program: Program, gas = 200, tupleGas = 5000,
  options?: RunOptions & { choices?: readonly ChoiceInput[] }): FixpointResult {
  const engine = prepare(program, gas, tupleGas, options);
  return engine.inspect(engine.drive(choiceMap(options?.choices ?? [])), false);
}

// A pause has no suspended joins: the only continuation is to install one
// answer as the next generation and drain again with the same engine state.
export function startSession(program: Program, gas = 200, tupleGas = 5000,
  options?: RunOptions & { history?: readonly ChoiceGroup[] }): V2Session {
  const engine = prepare(program, gas, tupleGas, options);
  const history = options?.history ?? [];
  if (history.length && history[0]!.answers.length) throw new Error("expected startup rolls before answers");
  let result = engine.drive(choiceMap(history[0]?.rolls ?? []), undefined, history.length > 0);
  let revision = 0;
  let cached: FixpointResult | undefined;
  let invalid = false;

  function answer(version: number, inputs: readonly ChoiceInput[], rolls?: readonly ChoiceInput[]) {
    if (invalid || version !== revision) throw new Error("stale session revision");
    if (result.status.kind !== "active-choices") throw new Error("session has no pending choices");
    const saved = choiceMap(inputs);
    // Validate the entire selection before installing anything. A display
    // may project a joint menu onto just some user-controlled slots.
    let selection: Binding | undefined;
    for (const c of result.status.components) {
      const bindings = replayChoices(result.store, c, saved, "you");
      if (!bindings.length) continue;
      selection = { moment: c.moment, bindings };
      break;
    }
    if (!selection || saved.size) throw new Error("invalid selection: expected one offered component");
    const recorded = choiceMap(rolls ?? []);
    // A throw after writes cannot be rolled back. Reject re-entry too.
    invalid = true;
    cached = undefined;
    result = engine.drive(recorded, selection, rolls !== undefined);
    revision++;
    invalid = false;
  }
  for (const group of history.slice(1)) answer(revision, group.answers, group.rolls);
  return {
    get revision() { return revision; },
    view() {
      if (invalid) throw new Error("invalid session");
      return cached ??= engine.inspect(result, true);
    },
    answer: (version, inputs) => answer(version, inputs),
  };
}

function prepare(program: Program, gas: number, tupleGas: number, options?: RunOptions) {
  // Eliminate `{...}` exception atoms first: the generated rules are part
  // of the program the handlers see.
  program = applyExceptions(program);
  const expanded = expand(program);
  const jsFuncs = compileJsDefs(expanded.jsDefs);
  const jsRelFuncs = compileJsRels(expanded.jsRels);
  const store = createStore({ argIndex: options?.argIndex ?? true });
  store.tupleGas = tupleGas;
  store.stats.enabled = options?.stats === true;
  if (options?.profile === true) store.stats.cost = { entries: new Map(), cur: undefined };
  attachRules(store.stats, expanded.rules.map((r) => r.name));
  // Display bookkeeping for the timeline (plans/v2-acc-timeline-display.md):
  // which acc relations exist, and which of them some ordinary rule reads.
  for (const name of expanded.accDecls.keys()) store.accRelations.set(name, { readByRules: false });
  // A read inside `!(...)` counts too: those sub-atoms travel as terms
  // nested in the `_constrain` row an `Emit` writes. Such a read also makes
  // the acc handler demand the relation at every decision point.
  const constrainReads = new Set<string>();
  const markAccReads = (t: Term): void => {
    if (t.tag !== "Atom" && t.tag !== "Id") return;
    const h = t.atom.terms[0];
    const info = h !== undefined && h.tag === "Symbol" ? store.accRelations.get(h.name) : undefined;
    if (info !== undefined) { info.readByRules = true; constrainReads.add((h as { name: string }).name); }
    for (const u of t.atom.terms) markAccReads(u);
  };
  // Relations some `not` reads (through their `_acc-at r` marker).
  const markerReads = new Set<string>();
  for (const rule of expanded.rules) {
    for (const a of rule.body) {
      if (a.tag === "Emit") {
        const eh = a.atom.terms[0];
        if (eh !== undefined && eh.tag === "Symbol" && eh.name === "_constrain") a.atom.terms.forEach(markAccReads);
        continue;
      }
      if (a.tag !== "Match") continue;
      const h = a.atom.terms[0];
      const info = h !== undefined && h.tag === "Symbol" ? store.accRelations.get(h.name) : undefined;
      if (info !== undefined) info.readByRules = true;
      if (h !== undefined && h.tag === "Symbol" && h.name === ACC_AT_HEAD) markerReads.add(accAtRelation(a.atom));
    }
  }
  // Static acc demand. A read is demanded when the evaluator reaches it
  // (eval.ts `evalMatch`), but a rule whose first match is an acc read (or a
  // `not` read's `_acc-at`) has only that read as its delta, and the
  // inner loop's empty-delta skip never runs it until rows appear there. Its
  // moment is the rule's initial anchor (`bot`): demand it up front. (A read
  // after another match is reached by the variants whose delta is earlier.)
  const rules: Rule[] = [];
  for (const rule of expanded.rules) {
    if (readsNothing(rule)) {
      rules.push({ ...rule, runOnce: true });
      continue;
    }
    const first = rule.body.find((a) => a.tag === "Match");
    const h = first?.tag === "Match" ? first.atom.terms[0] : undefined;
    if (first?.tag !== "Match" || h === undefined || h.tag !== "Symbol" ||
        !(store.accRelations.has(h.name) || h.name === ACC_AT_HEAD)) {
      rules.push(rule);
      continue;
    }
    if (first.l.tag === "Symbol" || first.l.tag === "Ref") {
      demandAcc(store, tokenOf(store, intern(store, first.l)), h.name === ACC_AT_HEAD ? accAtRelation(first.atom) : h.name);
      rules.push(rule);
    } else {
      // Not a fixed moment: never skip the rule, so the read is reached.
      rules.push({ ...rule, deltaSafeSkip: false });
    }
  }
  expanded.rules = rules;
  const compiledAcc = compileAcc(expanded);
  const aggregates = accHandler(compiledAcc, jsFuncs, jsRelFuncs, { markers: markerReads, constrainReads });
  const state = { ranOnce: new Set<Rule>(), random: options?.random ?? null, totalIters: 0 };

  function drive(saved: Map<string, string>, selection?: Binding, restoring = false): FixpointResult {
    const rngCommits: RngCommit[] = [];
    const cost = store.stats.cost;
    const frame = cost && costEnter(cost, "engine", 0, "engine (rest)");
    try {
      if (selection) {
        for (const binding of selection.bindings) installIs(store, selection.moment, binding);
        store.iteration++;
        swapHeads(store);
      }
      const result = runLoop(expanded, store, gas, jsFuncs, jsRelFuncs, aggregates, options?.random,
        rngCommits, saved, state, restoring);
      if (restoring && saved.size) throw new Error("unused rolls in session history");
      return result;
    } catch (e) {
      if (!(e instanceof GasError)) throw e;
      const iterations = store.stats.iterations.length;
      return { store, iterations, status: { kind: "gas", iterations, tuples: store.tuples.length }, rngCommits };
    } finally {
      if (frame) costExit(cost!, frame);
    }
  }

  function inspect(result: FixpointResult, detached: boolean): FixpointResult {
    // Even read-only display queries can intern terms, build indexes and
    // freeze otherwise inert moments. Never do that on a resumable store.
    const view = detached ? inspectionCopy(result) : result;
    const target = view.store;
    finishWork(target);
    resolveExceptionProvenance(target, program.provLinks);
    view.rules = expanded.rules;
    if (compiledAcc.decls.size) {
      const memo = new Map<string, Map<string, AccRow[]> | undefined>();
      const funcs = detached ? compileJsDefs(expanded.jsDefs) : jsFuncs;
      const rels = detached ? compileJsRels(expanded.jsRels) : jsRelFuncs;
      view.accAt = (tok, relations) => {
        const key = relations === undefined ? `${tok}` : `${tok}:${[...relations].sort().join(" ")}`;
        if (!memo.has(key)) memo.set(key, accRowsAt(target, compiledAcc, funcs, rels, tok, relations));
        return memo.get(key);
      };
    }
    return view;
  }
  return { drive, inspect };
}

// Keep menu, tuples and the rest of the store in a single clone graph.
// Argument indexes are lazy caches and will be rebuilt on demand. The only
// class in store data is FreeLattice; structuredClone drops its prototype.
function inspectionCopy(result: FixpointResult): FixpointResult {
  const { hash, ...rest } = result.store;
  const copy = structuredClone({ ...result, store: { ...rest, argIndex: new Map() } });
  Object.setPrototypeOf(copy.store.free, Object.getPrototypeOf(result.store.free));
  return { ...copy, store: { ...copy.store, hash: copyHashcons(hash) } };
}

// Post-fixpoint provenance fixup for exception default rules
// (plans/v2-exception-default-provenance.md). A default rule re-emits a
// matched `_<p>_prime<k>` tuple under the user head with identical argument
// terms and endpoints (only the head symbol and the trailing per-firing id
// slot differ), but its Emit atom's static span is the exception's line. The
// prime tuple keeps the original assertion's span, so re-attribute each
// linked tuple by locating its prime tuple in the store and copying the
// span, following links transitively for chained exceptions. Tuples with no
// structural match (emits that escaped renaming: off-arity)
// keep their own span.
function resolveExceptionProvenance(store: Store, links: ProvLink[] | undefined): void {
  if (links === undefined || links.length === 0) return;
  // Keyed by head only — a head can carry one link per arity (`{x => e}`
  // and `{x A => e}` coexist), so resolution selects by tuple width.
  const byHead = new Map<string, ProvLink[]>();
  for (const l of links) {
    const bucket = byHead.get(l.head);
    if (bucket === undefined) byHead.set(l.head, [l]);
    else bucket.push(l);
  }
  for (const head of byHead.keys()) {
    for (const idx of candidatesByHead(store, head)) {
      const span = chaseProvSpan(store, byHead, idx);
      if (span !== undefined) store.tupleSource[idx] = span;
    }
  }
}

// Span the tuple at `idx` should adopt, or undefined to keep its own: the
// deepest tuple with a defined span reachable by following prime links.
// Chains cannot cycle — link targets are freshly minted prime names.
function chaseProvSpan(
  store: Store,
  byHead: Map<string, ProvLink[]>,
  idx: number,
): Span | undefined {
  const tup = store.tuples[idx]!;
  const width = tup.atom.terms.length;
  const link = byHead
    .get(headName(tup.atom.terms[0]))
    // Stored width = user arity + head + trailing universal id slot.
    ?.find((l) => l.arity + 2 === width);
  if (link === undefined) return undefined;
  const primeIdx = findPrimeTuple(store, link.prime, idx);
  if (primeIdx === undefined) return undefined;
  return chaseProvSpan(store, byHead, primeIdx) ?? store.tupleSource[primeIdx];
}

// The relation of a `_acc-at r _` marker read (expand.ts decomposeAccRead).
function accAtRelation(atom: { terms: Term[] }): string {
  const r = atom.terms[1];
  if (r === undefined || r.tag !== "Symbol") throw new Error("internal: '_acc-at' read without a relation");
  return r.name;
}

function headName(t: { tag: string; name?: string } | undefined): string {
  return t !== undefined && t.tag === "Symbol" && t.name !== undefined ? t.name : "";
}

// Stored prime tuple matching the tuple at `idx`: same width, equal
// argument terms after the head and excluding the trailing id slot, equal
// endpoints — all by hashcons token.
function findPrimeTuple(store: Store, prime: string, idx: number): number | undefined {
  const tup = store.tuples[idx]!;
  const width = tup.atom.terms.length;
  const lTok = tokenOf(store, tup.l);
  const rTok = tokenOf(store, tup.r);
  for (const pIdx of candidatesByHead(store, prime)) {
    const pt = store.tuples[pIdx]!;
    if (pt.atom.terms.length !== width) continue;
    if (tokenOf(store, pt.l) !== lTok || tokenOf(store, pt.r) !== rTok) continue;
    let same = true;
    for (let i = 1; i < width - 1; i++) {
      if (tokenOf(store, tup.atom.terms[i]!) !== tokenOf(store, pt.atom.terms[i]!)) {
        same = false;
        break;
      }
    }
    if (same) return pIdx;
  }
  return undefined;
}

// One-line description of an error status, for hosts (web-v2, v2-cli).
// Null for the non-error kinds.
export function describeErrorStatus(store: Store, status: FixpointStatus): string | null {
  if (status.kind === "empty-fringe-error") {
    const term = renderTermShallow(store, status.activeTerm);
    return status.deferredOnly === true
      ? `empty-fringe-error: choice ${term} has no constraint of its own — its only '!' rows also mention a choice ` +
        `asked at a later moment. Ask them at the same moment for a joint choice, or constrain it on its own`
      : `empty-fringe-error: active term ${term} has no constraint row`;
  }
  if (status.kind === "late-constraint-error") {
    const where = status.line === undefined ? "" : ` (line ${status.line})`;
    const term = renderTermShallow(store, status.activeTerm);
    return status.reason === "late"
      ? `late-constraint-error${where}: constraint on ${term} after resolution. ` +
        `Contribute inside the named choice interval. Point ask? Move the '!' next to its '?'`
      : `late-constraint-error${where}: constraint on ${term} escapes its interval or joins different deadlines. ` +
        `Use '^' to share a deadline, or read a sub-choice's answer after it closes`;
  }
  return null;
}

function lateConstraintStatus(store: Store, e: ConstraintPlacementError): FixpointStatus {
  return {
    kind: "late-constraint-error",
    rowIndex: e.rowIndex,
    activeTerm: e.activeTerm,
    reason: e.reason,
    line: store.tupleSource[e.rowIndex]?.line,
  };
}

function runLoop(expanded: Program, store: Store, gas: number, jsFuncs: Map<string, CompiledJs>, jsRelFuncs: Map<string, CompiledJsRel[]>, aggregates: ReturnType<typeof accHandler>, explicitRandom: (() => number) | undefined, rngCommits: RngCommit[], saved: Map<string, string>,
  state: { ranOnce: Set<Rule>; random: (() => number) | null; totalIters: number }, restoring: boolean): FixpointResult {
  // The random stream is latched at the first rng roll: an explicitly
  // passed options.random wins (harness control); else a program-provided
  // seed (`+ rng-seed n`, read from the store — asserted rules have run to
  // quiescence by then); else Math.random. `rng-seed` tuples appearing
  // after the latch have no effect ("seed once, at startup").
  const cost = store.stats.cost;
  const { ranOnce } = state;
  let totalIters = state.totalIters;
  while (true) {
    const innerIters = inFrame(cost, "inner-loop sweeps", () => innerLoop(expanded, store, gas - totalIters, jsFuncs, jsRelFuncs, ranOnce));
    totalIters += innerIters;
    state.totalIters = totalIters;
    if (totalIters >= gas) {
      return { store, iterations: totalIters, status: { kind: "gas", iterations: totalIters, tuples: store.tuples.length }, rngCommits };
    }

    const round = inFrame(cost, "work frontier", () => runWorkRound(store, aggregates));
    if (round.kind === "exhausted") {
      // Check any constraints added after their choices were resolved.
      const misplaced = checkConstrainPlacement(store);
      if (misplaced !== null) {
        return { store, iterations: totalIters, status: lateConstraintStatus(store, misplaced), rngCommits };
      }
      return { store, iterations: totalIters, status: { kind: "done" }, rngCommits };
    }
    if (round.kind === "progress") {
      // Semi-naive: rows emitted by the handlers (acc rows, exception
      // checks, `_acc-at`) are the next inner-loop pass's delta.
      store.iteration++;
      swapHeads(store);
      continue;
    }
    // Only seed components at minimal blocked moments. Later choices may
    // share constraints with them, but must not surface yet.
    const cc = inFrame(cost, "choice components", () =>
      computeComponents(store, round.choices, round.seeds, jsRelFuncs));
    if (cc.kind === "late-constraint-error") {
      return { store, iterations: totalIters, status: lateConstraintStatus(store, cc), rngCommits };
    }
    if (cc.kind === "empty-fringe-error") {
      return {
        store,
        iterations: totalIters,
        status: { kind: "empty-fringe-error", choice: cc.choice, activeTerm: cc.activeTerm, deferredOnly: cc.deferredOnly },
        rngCommits,
      };
    }
    // Dead-choice resolution: a surfaced component with zero option
    // tuples can never gain any — temporal monotonicity: the component
    // is evaluated at its moment M, and no fact emitted after this
    // quiescence point can have an interval containing M. Such a
    // component is complete: mark every active term dead (`_dead-choice`
    // rows, read back by collectBlockedChooses / gatherChoiceContext as
    // resolutions) and re-enter the loop instead of blocking forever.
    // The owning asks' continuations simply never fire — the Ceptre
    // "transition not applicable" case. Applies to `you` and `rng`
    // components alike (this supersedes surfacing for empty rng
    // components, which previously fell through to active-choices).
    const emptyComps = cc.components.filter((c) => c.options.length === 0);
    if (emptyComps.length > 0) {
      for (const comp of emptyComps) {
        for (const t of comp.activeTerms) markDeadChoice(store, t);
      }
      // Semi-naive bookkeeping, mirroring the commit paths (the marker
      // rows trigger no rules, but keep every tuple in a proper
      // iteration bucket).
      store.iteration++;
      swapHeads(store);
      continue;
    }

    // Replay at the same point as a live decision (after settlement).
    // Roll rng components before taking user input. A mixed component
    // resolves its user slots first; recompute before replaying its rolls.
    const controlling = (c: ComponentOptions): Actor => c.actors.reduce(maxActor, "rng");
    const rngComps = cc.components.filter((c) => controlling(c) === "rng");
    if (rngComps.length > 0 || (!restoring && saved.size > 0)) {
      let committed = false;
      for (const comp of rngComps.length ? rngComps : cc.components) {
        const replay = saved.size ? replayChoices(store, comp, saved, controlling(comp)) : [];
        if (restoring && replay.length !== comp.activeTerms.length) {
          throw new Error("missing RNG bindings in session history");
        }
        if (replay.length) {
          for (const binding of replay) installIs(store, comp.moment, binding);
          // A program seed restarts on each run. Advance one draw per
          // saved component without touching an external RNG on replay.
          if (rngComps.length && !explicitRandom) {
            state.random ??= programSeededRandom(store) ?? Math.random;
            if (state.random !== Math.random) state.random();
          }
          committed = true;
        } else if (rngComps.length) {
          state.random ??= programSeededRandom(store) ?? Math.random;
          const got = inFrame(cost, "rng choice", () => resolveRngChoice(store, comp, state.random!));
          if (got !== null) {
            rngCommits.push(...got);
            committed = true;
          }
        }
      }
      if (committed) {
        // Semi-naive: the `is` rows emitted here are the next inner-loop
        // pass's delta, mirroring the agg-result path above.
        store.iteration++;
        swapHeads(store);
        continue;
      }
    }
    return {
      store,
      iterations: totalIters,
      status: { kind: "active-choices", choices: cc.surfaced, components: cc.components },
      rngCommits,
    };
  }
}

// A rule body that reads nothing from the store (`Rule.runOnce`): no match
// of any kind, no `≤` / max / min (they consult the moment order, which
// grows), only term or js `=`, emits, order assertions and js relations.
function readsNothing(rule: Rule): boolean {
  return rule.body.every((a) =>
    a.tag === "Emit" || a.tag === "AssertLt" || a.tag === "JsIterate" ||
    (a.tag === "Equal" && a.rhs.tag !== "Max" && a.rhs.tag !== "Min"));
}

// `ran`: the `runOnce` rules already evaluated this run (they are skipped
// from then on: running one again only re-derives its tuples).
function innerLoop(program: Program, store: Store, gas: number, jsFuncs: Map<string, CompiledJs>, jsRelFuncs: Map<string, CompiledJsRel[]>, ran: Set<Rule>): number {
  let iter = 0;
  while (iter < gas) {
    const before = store.tuples.length;
    const dupesBefore = store.tupleDupes;
    let rulesRan = 0;
    let rulesSkipped = 0;
    for (let i = 0; i < program.rules.length; i++) {
      const rule = program.rules[i]!;
      // Empty-delta short-circuit: if the variant's delta atom's head
      // received no inserts in the previous round, the delta bucket is
      // empty and the entire prefix walk would be wasted. Only safe
      // when no positive atom precedes the delta — otherwise we'd skip
      // the early asserts too. `deltaHead` is `undefined` for matchless
      // rules (always run) and `null` when the head is a non-Symbol.
      if (rule.runOnce === true) {
        if (ran.has(rule)) { rulesSkipped++; continue; }
        ran.add(rule);
      }
      const dh = rule.deltaHead;
      if (
        rule.deltaSafeSkip === true
        && dh !== undefined
        && dh !== null
        && !store.prevHeads.has(dh)
      ) {
        rulesSkipped++;
        const rs = store.stats.rules[i];
        if (rs !== undefined) rs.skipped++;
        continue;
      }
      rulesRan++;
      evaluateRule(rule, store, jsFuncs, jsRelFuncs, i);
    }
    const after = store.tuples.length;
    store.stats.iterations.push({
      iter: store.iteration,
      tuplesAdded: after - before,
      dupes: store.tupleDupes - dupesBefore,
      rulesRan,
      rulesSkipped,
    });
    iter++;
    if (before === after) break;
    // Semi-naive: bump after a productive sweep so the rows added this
    // round become next round's `delta`. Matching v1's "increment on
    // change" rule keeps the delta bucket non-empty exactly when there's
    // new work to push through it.
    store.iteration++;
    swapHeads(store);
  }
  return iter;
}

function swapHeads(store: Store): void {
  store.prevHeads = store.currHeads;
  store.currHeads = new Set();
}
