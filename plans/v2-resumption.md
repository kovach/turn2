# Resumable v2 sessions

Goal: a forward click costs one new stretch of execution, without changing the
rules, the scheduler or the meaning of a snapshot. Independent of AOT codegen
(`plans/v2-aot.md`). Keep `runFixpoint` as the one-shot API.

## 1. Pause the existing evaluator, not a second implementation

Extract session initialization and a `drive` loop from `v2/fixpoint.ts`.
Retain the expanded program, JS bindings, aggregate handler (including its
choice cursor), store, ran-once set, iteration and tuple budgets, latched RNG,
commit log and the currently offered components. No generator is necessary:
there is exactly one resumable return site. Keep scheduler progress, dead
choices, RNG batches, errors and the one-shot saved-binding replay path common.

- `start(program, options)` drives to the first pause or terminal result.
- `answer(session, revision, selection)` validates the session, menu revision,
  component and offered user slots against **one** legal option before writing.
  Accept the editor's projected user answers, not just whole option indices.
  Use the live terms to install `is` at the component moment. Advance the
  generation and swap heads exactly once, as on successful replay. Drive to
  the next pause. Never rerun a quiet sweep before installing the answer.
- Return the full menu, cumulative fuel usage and **only new rolls**. Stop
  profiling while paused. A rejected click changes nothing. A runtime throw
  after mutation poisons the session; discard it. Done, gas and errors are
  terminal for now. Preserve the last quiet cut for partial views.

## 2. Give each pause a disposable inspection store

Invariant: rendering or inspecting a pause zero, one or many times must produce
identical future evaluation, including allocation IDs and option order.
Initially favor a simple detached snapshot over clever invalidation. Keep the
live store private. Copy its data graph once per displayed revision, preserving
shared references and explicitly rebuilding class instances (in particular
`FreeLattice`; `structuredClone` alone loses its methods). No closures or live
handler state in the clone. Share only immutable program metadata. Keep the
last displayed view valid for asynchronous rendering but reject its clicks
once superseded. One-shot callers can finalize the original, discarded store.

| Existing operation | At a resumable pause |
|---|---|
| `finishWork` | Infer inert resolved/settled points and watermarks **on the view**. Never promote them to execution barriers. Keep actual pre-answer watermarks on the live store. |
| `resolveExceptionProvenance` | Rewrite only the view's `tupleSource`; leave live source spans alone. |
| `ensureDisplayGraph` | Start with empty adjacency and `projected=false` on each view. Project lazily once, including newly visible compound moments. |
| `accAt` | Bind to the view and its own memo. A miss above a blocked choice must not survive the answer. Inspection can intern terms, construct joins, create indexes and touch stats even when it writes no tuples. |

Use independent JS bindings for inspection; require deterministic, side-effect-free
host functions for replay equivalence. Arbitrary external JS effects cannot be
isolated by copying a store. Measure snapshot time and memory separately. If
expensive, replace cloning with immutable tuple-prefix views and private mutable
overlays for hashcons, lattice and indexes. Do not share mutable arrays just
because their existing entries are immutable.

## 3. Editor history is a log, not a checkpoint

In `web-v2.ts` retain the live session for forward clicks only. Check source,
engine, limits, session identity and render generation, not just store identity.
Capture portable bindings from the displayed selection; validate against the
live menu. Persist startup rolls separately and one group per accepted click
plus its ensuing rolls. Append exactly once. Keep automatic decisions internal.

Undo/reload: discard and replay the retained **ordered groups**, pausing at
each user boundary. `groups.flat()` can answer two concurrently offered
components in the same generation even if the player answered them separately.
Use recorded rolls at their original batches; advance a seeded stream once per
replayed RNG component, never redraw external randomness. Keep legacy flat
`runFixpoint({choices})` behavior for existing callers. Version saved histories;
reject incompatible histories rather than silently choosing another option.
Reset or changed source starts fresh. Defer cloning live continuations, redo
and branching. No cross-tab or worker persistence of the evaluator itself.

## 4. Acceptance gates

1. Headless session first. Compare every pause with cold v2 for single-menu
   traces, then use an ordered-batch replay oracle for concurrent menus. Check
   ordered rows, option order, RNG calls, pre-answer snapshots, errors and gas.
2. Run identical sessions with no views versus timeline, provenance, inspector
   and display queries at every stop. Inspect a blocked `top` before and after
   answering, a newly visible join, and a late aggregate read at the deadline.
3. Exercise mixed actors, empty choices, nested and shared deadlines, chained
   exceptions, reverse click order on incomparable menus, invalid and duplicate
   clicks, edit/undo/reset/reload, and delayed renders. Test cumulative gas.
4. Compare SI and tic-tac-toe cold replay vs live execution, separately reporting
   initialization, per-click compute, view creation, rendering and peak memory.
   Ship editor resumption only after equivalence and end-to-end latency checks.

Model: astra-6.3
