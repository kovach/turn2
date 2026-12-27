# Work-driven scheduling for v2 free-lattice time

Proposal against `52f188e`. Follow-up to `discussions/implicit-moments.md` and `plans/v2-moment-walk.md`. Do not change the default evaluator while establishing equivalence. Compare with **the current free-lattice walk**, not the older graph lattice, which has different aggregate semantics.

## Scope and example

Keep semi-naive evaluation, including running ahead through `;` and `>`. Change what we wait for, not which ordinary rules can run. In particular, `>phase` gives a timestamp, not a request to execute a callback when phase closes.

```turn
#acc seen : item
item X / seen X
~phase
phase, +item a
phase, +item b
item a, item b, missing, +never
item a, item b, seen X, +both X
```

Before the first scheduler turn, the monotone engine has produced phase and both items. The failed match creates no job. The last rule registers `seen` at `J = a.l ∨ b.l`. With no earlier pending job we can go straight to J. Fold there and resume the rules. The two `both` emissions introduce fresh timestamps, not new jobs. Delete the last rule and the whole program needs **zero** scheduler turns. A query for the final display is not an evaluator turn.

Contrast a pending child decision at d < J. The continuation of that decision might contribute an item visible at J. We must keep J pending even if nothing currently in the store mentions both jobs. The dependency is temporal, not a predicate dependency extracted from the program.

## Three sets, not one

1. **Logical expressions.** `FreeLattice` owns order, semantic equality and insertion. No schedule operation on `fresh`, `combine`, `leastUpperBound` or `lessEq`. Reuse the existing canonical tokens. Keep a term lookup for all primitive roots and materialized compound terms.
2. **Observable timestamps.** Endpoints of stored tuples, bot/top, requested inspection points and actual jobs. For display, not a queue. A tuple can be visible at its start before a read there would be legal.
3. **Pending work P.** One bucket per canonical moment with any unfinished semantic obligation. This is the only set the scheduler orders. A blocked decision is unfinished. An already served snapshot retained for later inspection is not.

| Source in v2 | Work key | Retirement |
|---|---|---|
| `demandAcc` (including `not` markers and initial bot reads) | read anchor | demanded closure computed, even if empty |
| `_exn-wait` | proposal start | `_exn-held` or `_exn-clear` for that wait ID |
| `_choose` | `choiceMoment`: named right endpoint, legacy left | all owned slots answered or dead |
| `_constrain` | no separate job | existing placement and component logic determines target; may require acc reads at deadline |
| `is`, `_dead-choice`, exception answers | update owning bucket | only after resulting rule consequences have drained |
| ordinary emit, time comparison, aggregate contribution timestamp | none | — |

Do not infer progress just from added rows. An empty fold can discharge work; a blocked choice can share a bucket with runnable reads. `top` is an ordinary key if needed, not a mandatory end-of-run job. A global `^` decision ending at top must still block completion.

## First implementation: reconstruct P at each quiet point

Start with `runFixpoint(..., {freeLattice:true, scheduler:'work'})` in demand mode only. Keep the existing walk for eager mode and for non-free time; reject unsupported explicit combinations. Reuse the current `runLoop` gas, tuple deltas, actor, replay and return-status paths. Avoid a second implementation of choice resolution.

Extract a collector in `moment-walk.ts` or `work-frontier.ts`. Expose **all** pending aggregate demand after `acc.ts`'s `scanChoices`, not just `accHandler.demanded()` (which currently filters to already-settled moments). Include `pendingExnWaits` and `collectBlockedChooses` once per drain, grouped by moment. Do not call the existing scan-all choice and exception handlers once per moment. Keep the conservative `constrainReads` demand at every choice for now. Retain the existing static bot demand for rules starting with an acc read.

```
repeat:
    drain ordinary rules to quiescence
    collect unfinished waits, reads, and answers into P
    if P empty: check remaining constraint placements; finish
    F = minimal keys of P under strict free-lattice order
    answer outstanding exception waits in F
    if any rows added: publish delta; restart
    freeze pre-answer watermarks where needed in F; serve requested reads
    if any rows added: publish delta; restart
    remove discharged work, including zero-row reads
    if any key left F by completion: recompute minima before surfacing choices
    otherwise all minimal buckets must be blocked solely on choices
    invoke existing component/empty/actor/replay path with those seeds
    return a status or publish the answers and restart
```

An empty frontier with nonempty P is a bug, not completion. A quiet, unblocked wait that cannot be answered is a diagnostic, not a spin. Quiet recomputations need no extra rule sweep. After any progress, collect again **before** deciding that an answered choice has released its successors. A new child can appear between an answered job and an already waiting parent. The entire runtime is single-threaded; no job executes during drain.

Use a simple minimum scan: start with an empty antichain F; for each p discard it if an f < p exists, else remove every f with p < f and add p. Invariant: F is exactly the minima of the processed prefix. For P keys and width W (largest antichain), O(PW) order queries per reconstruction, not a bound on the whole run. Avoid sorting by a partial order or using creation order as a topological order.

## Same-moment behavior and stability

Use the existing temporal policy, not a new language rule hidden in an optimization:

- Exception defaults precede freezing the snapshot. Answer one quiescent wave of waits, drain, and repeat; a default can feed another exception. Strict `ctx.l < proposal.l < ctx.r` is essential. Test chained defaults, including newly generated waits after an initial read, separately.
- Record `accWatermark[t]` once before publishing any aggregate rows or choice answers at t. An answer must never be folded into its own pre-answer snapshot. A later demand for another relation at t uses that same watermark. Computing a dependency closure and publishing zero-row markers must respect `accComputed` and `accPending`.
- Keep blocked decisions pending while serving same-time reads. If an answer enables a new legacy ask at the same time, keep the old watermark and recompute the decision batch. Partial mixed-actor answers do not retire the whole deadline. Never update a published menu by silently accepting a late constraint.
- Only surface choices after exhausting **all** reachable non-blocked work, including work incomparable to blocked decisions. Preserve `computeComponents(store, allChoices, seeds, ...)`: a seed is not the entire constraint graph. Keep existing empty-component, RNG, saved-input and user priorities. Test seed consumption and option ordering; a changed row order can affect the outcome of a draw even when option sets agree. Preserve stable source/decision ordering or report a mismatch before rollout.
- In debug runs, retain sealed barriers and log any newly enabled semantic job strictly before one of them; also log same-time writes to already-frozen inputs. Include source spans, generating handler, decision ID and bounds. Mere discovery of a timestamp is legal. Treat retroactive executable work as an investigation stop, not as authorization to reopen a snapshot. Exclude inert bookkeeping such as `_dead-choice` at bot. Audit late demands by causal origin rather than banning read-only access to old snapshots.

## Why skipping moments is sound, and where the proof stops

After a full drain every future semantic job either is pending, or is behind some pending job: take the first missing non-monotone input in its derivation. Ordinary matches only refine forward, sequencing advances, fresh starts follow their lower bound, and exceptions test a strictly earlier context. Therefore a future job u has a pending ancestor p ≤ u. For minimal t in P, unseen u < t would imply p < t, a contradiction. This proves **strict-past readiness**, not local closure at t. The local phases above handle equality. The argument requires complete registration, no retroactive handlers and terminating drains. Compare fixed answers and RNG behavior, not JS side effects or accidental iteration counts.

Removing inert moments can change which incomparable jobs are serviced in the same iteration. In particular it is **not** enough to prove that their timestamps are incomparable: host functions, global RNG, order-sensitive folds and tie breaking need checks. If observable order differs, keep the path opt-in until the policy is explicit. A schedule that only preserves sets is insufficient for replay.

## Cut graph maintenance out of evaluation

Do this as a separate milestone. The first work frontier can run with today's projection still enabled; this isolates scheduling errors. Then split `insertFreeMoment` into free registration and optional projection. `addTuple` records endpoint terms, `demandAcc` registers work, and neither calls `activateFreeMoment` on the fast path. A join used just as a successful insertion bound need not be scheduled or wired. No changing `momentCone` back to graph comparisons. Audit all `orderFwd`, `orderBwd`, `momentTerms`, `resolved`, `settled` and watermark consumers.

For timeline/acc views, build the old projection lazily on the displayed set, or compute order by pairwise `lessThan` and derive covers on request. Do not mutate evaluation or register demand during inspection. Time the display separately. For compatibility an initial debug adapter can reconstruct the projection after the run.

At a quiescent returned status, a moment t has a complete strict past iff no pending p < t. It is fully resolved iff no pending p ≤ t, assuming the local phase has drained. Use explicit watermarks wherever one exists. For an inert, ready moment with no watermark, an inspector may evaluate against the returned tuple prefix **only after testing** that later additions cannot change its inputs. In particular compare `accAt` against the old walk at unvisited points, at a blocked decision and at top. Until that equivalence is checked, retain the walk for callers needing eager history. Never claim a snapshot for a moment above a blocked decision.

## Incremental second pass

Only if profiles justify it: replace reconstruction with one cursor through newly appended tuples after each drain, plus a callback or dirty set for `demandAcc` (no tuple required). Index answers by active token, waits by wait ID, buckets by canonical deadline. Keep one count of strictly earlier live buckets per bucket; compare to all live buckets on entry and decrement affected counts on retirement. Never retire a bucket halfway through processing a delta. Coalesce equal keys before comparing. Retain a slow reconstruction assertion in tests. A dirty relation or newly registered same-time decision must wake a formerly blocked or empty bucket.

With B bucket lifetimes, maximum live size K, this requires O(BK) external comparisons and O(K) counter storage if we recompute neighbors on removal; O(B²) worst case. A large batch of independent decisions is a real worst case. These bounds exclude tuple indexing, the cost of `FreeLattice.le`, canonicalization, component enumeration and repeated scans in the first version. No bound in program size alone: a program can demand all subset joins. No need to optimize the agenda before measuring actual K and number of drains.

## Delivery and acceptance

1. **Instrumentation and shadow mode.** Measure schedule keys vs primitive roots vs projected nodes; per-drain pending reasons, frontier width, aggregate calls, wait scans, partial answers, rule sweeps, comparison counts, wall time and peak memory. At quiescence check that the old walk never services real work with an earlier pending blocker. Do not demand identical layer numbers.
2. **Reconstructed work frontier.** Run the same program twice using free time, walk vs work. Diff visible tuples, relation values at shared checkpoints, decisions and slot bindings, option rows and weights, replay prefixes, random draws, final statuses and error categories. Compare structural IDs, not store-local numbers. Include zero rows, negation, sibling joins, same-moment reads after answers, chained defaults, zero-option choices, incomparable deadlines, mixed actors, co-resolving groups, and a child spawning another job before the parent closes.
3. **Remove runtime projection.** Verify the same differentials; compare view snapshots and ordering separately. Add `--work-scheduler` and editor opt-in only once that path is usable. Keep eager and reference modes available.
4. **Measure and decide.** Bench a long no-read chain (zero jobs), 40 siblings with failed and successful pair matches (zero jobs without reads), one read at a shared join (one bucket), thousands of simultaneous reads and a serial chain of reads. Replay tic-tac-toe, wolf-sheep, and fixed-seed Spirit Island past the opening choices. Report parse/expand, monotone evaluation, scheduling, fold, component and display times separately. Optimize incremental registration only if reconstruction dominates. No default switch in this plan.

Model: astra-6.3
