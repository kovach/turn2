# Compile Turn v2 from one user decision to the next

Investigation and executable control-flow experiment, not a change to the editor.
Run from `ts/`: `STEPS=50 node --import tsx src/scratch/v2-aot.ts`.

## What to compile

Compile a closed set of rules to one resumable machine. Its public continuations
are `start()` and `answer(menuVersion, component, option)`. Both drive until a
menu, completion, error or fuel limit. An episode is a time window, **not** a
call frame. The continuation of a user decision is the whole residual machine,
not the suffix of the rule introducing the choice. Other authors can extend the
choice, its answer can drive many rules, and incomparable deadlines can coexist.

Take procedures and saved execution state from v3, not its frame-completion
test. For example, facts from sibling firings can now jointly enable a read at
`l₁ ∨ l₂`; its deadline may be `r₁ ∧ r₂`. Neither sibling owns that computation.
Use v2's free lattice and work frontier as the residual operations after static
analysis. Don't approximate joins by the end of a common scope.

## First experiment

`ts/src/scratch/v2-aot.ts` emits straight-line dispatch blocks for startup and
single-head deltas before play. A block calls exactly the eligible expanded
variants in canonical order. For a multi-head delta merge the statically
indexed lists by variant number. Always-run variants occur once. Successful
blocks whose emits all have the same known head can name their successor
without testing the delta. Answer, RNG and dead-choice effects also have known
successors. The experiment checks those predictions. A JS generator holds the
store and outstanding work across answers. It never calls `runFixpoint` to
advance; the separate test driver calls that only as an oracle.

This is **control specialization**, not yet native compilation of joins,
folds or constraint queries. `evaluateRule`, `runWorkRound`, `accHandler` and
`computeComponents` are still v2 kernels. In particular a single-head block
still filters candidate generations in `evaluateRule`. `new Function` sees
only compiler-generated call indices; an offline emitter can write the same
blocks to a module instead. Compile time includes expansion and block generation;
JS bindings are initialized at the first step.

Seed 17, first component, random legal row, through `done` (one VM run):

| program | answers | live sweeps | replay sweeps | single-head transitions | linked transitions |
|---|---:|---:|---:|---:|---:|
| choice-intervals | 2 | 20 | 54 | 17 | 3 |
| ttt | 6 | 67 | 289 | 57 | 34 |
| exceptions | 0 | 8 | 8 | 4 | 0 |
| SI game | 23 | 516 | 6,040 | 284 | 69 |

On SI, 621 variants × 516 sweeps = 320,436 potential variant visits; 8,904
calls were needed. V2 already skips most *calls*, but visits the list to
decide. 163 frontier scans were internal to the 24 host interactions. ~99 ms
compile + 625 ms live vs ~6,279 ms replaying every prefix. Not a codegen
speedup measurement: the big saving is not repeating history. Times exclude
parsing, comparison, rendering and host work. Compare with one final-prefix
run and a resumable interpreter before attributing gains to specialization.

At each stop the harness checks ordered tuples, interned reference definitions,
ordered component menus, computed aggregate sets and live watermarks against
fresh v2 runs. Explicit seeded randomness on both sides; reference replays only
user bindings and repeats the random stream. This is evidence for these traces,
not a proof. Not a UI, error-status or gas-equivalence harness. Scratch limits,
no display finalization, assumes deterministic JS, one chosen component at a
time. It does not exercise all answer orders. A saved map of bindings isn't an
event log: if several components were offered together, replay may install more
than one at once. Test ordered answer batches separately before relying on undo.

## Fuse the levels without changing the order

Build one finite control-flow graph (CFG), with data-dependent backedges, not a
bounded unfolding of gameplay. Use post-exception v2 `expandStages.resolved`
for shared definitions and `variants` for the reference schedule. Retain source
sites, exact-anchor cases, id templates and generation tags. Give each effect a
successor in the same graph:

    BOOT → ordered variants → productive? → next delta block
                               quiet? → late reads → minimal pending wave
    wave → exception batch → delta block for flags/defaults
         → freeze + local stratum loops → publish batch → delta block for rows
         → empty read → retry minima with that read retired
         → blocked → component queries → empty / automatic / yield(menu)
         → exhausted → final placement validation → done
    resume → commit controlling user slots → delta block for is

These are control transfers, not calls back into a generic evaluator. A new
row starts a new generation only at a prescribed batch boundary. General
frontiers and query shapes are residual branches, not deoptimizations that
restart from source. In `choice-intervals.t`, resume from terrain goes to
`is` consumers, including the independent constraint contributor. Only after
those drain may the joint source/destination menu be built. A direct call to
the journey continuation would omit a constraint.

1. **Compile rule kernels.** Generate loops over indexed buckets, slot loads,
   binding tests, unification rollback and fresh templates. For a delta probe
   use the previous generation's range; `old` stops before it. `any` must see
   exactly what v2 sees at the corresponding site, including current-sweep
   inserts. Never fire listeners immediately on every insert: this can change
   option order and hence a seeded draw. Preserve multiplicity and the order
   of JS iteration. Lower ground demand registration before the lookup, even
   if the lookup returns no rows. Share prefixes only when generation guards,
   effects and candidate visibility agree.
2. **Compile aggregate subplans.** Precompute dependency closures and SCCs for
   static demands; emit straight-line acyclic strata, and loops for recursive
   strata with v2's round cap and equality test. Read only the frozen tuple
   prefix. A negative read needs a completion marker even for zero rows.
   Inline a fold into a consumer only if no other observer needs the stored
   result, the watermark and contribution identity agree, and no intervening
   publication can affect its readers. Otherwise keep a batch buffer. User JS
   aggregates and other opaque calls are effects unless proven pure.
3. **Specialize pending work.** Maintain pending keys from read/ask/wait and
   resolution effects instead of rescanning historical rows. For a single
   pending key, frontier selection is trivial; for sibling generators in one
   window it is an antichain. Preserve `nextWave` tie policy. Drain late reads
   first, then exception waits before new snapshots. No decision until the
   full eligible frontier is blocked. Keep decision keys even after freezing
   their pre-answer watermarks. A chained default can enqueue another wait.
4. **Compile choices.** Compile each static constraint template as an ordered
   query fragment with runtime slot bindings. Assemble components dynamically:
   constraints may arrive independently and slots can become parameters. Keep
   placement checks, dead components before RNG, RNG batches before user input,
   and mixed-component re-enumeration after just the user slots are installed.
   Latch the RNG on first roll. Yield the entire ordered menu with a version;
   reject stale answers. A pause is not an opportunity to drain future work.

## What licenses more aggressive fusion?

A static region carries (a) possible delta heads and generation order, (b)
possible writes, reads, waits, decisions and their symbolic time bounds, (c)
a summary of effects still reachable from other live continuations. Widen
recursive summaries to unknown; keep dynamic iteration, not unbounded compiler
specialization. Prove order facts with window construction, matching guards,
transitivity, and lattice identities. For example, `l` constructed in `(L,R)`
makes `max(L,l)` redundant; two fresh starts with the same bounds do **not**
justify picking either one as the join. Preserve runtime occurrence identity:
two firings at the same site need not be the same moment.

There are two distinct optimizations:

- **Fuse control, retain logical cuts.** Thread the known successor directly,
  retaining generation counters and freeze points. This needs no proof of
  confluence. By induction on sweeps the selected variant list equals v2's
  filtered list; identical ordered calls produce identical rows and demands.
  A quiet sweep therefore presents identical inputs to the work kernel. Same
  selected batch, same next delta. At yield, installing the selected slots is
  exactly the ordinary `is` transition, without an extra quiet sweep.
- **Remove a cut.** Much stronger. To freeze a read early, exclude every
  outstanding producer that might still change its input prefix or enqueue
  earlier/same-time work, including through transitive aggregate, exception,
  answer and negative-marker dependencies. To reorder independent jobs also
  prove their ordered effects commute (including later menu enumeration,
  opaque JS, allocation identity and diagnostics), or buffer and publish in
  reference order. Unknown means retain the cut. A relation SCC alone cannot
  establish this: `is` can create a new earlier sub-choice before a parent
  closes. Finite templates do not imply finite dynamic work or termination.

## Integration sequence

Extract shared planning and decision-transition code before promoting the
prototype. First add a resumable reference session with gas accounted across
steps. Separate read-only pause views from finalization: `finishWork` fills in
inert points, provenance rewrites source data, the display graph is projected
once and `accAt` caches misses. Do not let an inspector mutate the live run;
use a versioned view or separate snapshot state. Check pauses with and without
inspection. For undo or edits restart with an ordered log until checkpointing
also handles mutable indexes, RNG and user JS state.

Next generate rule and aggregate kernels. Compare against both the reference
session and cold v2, including order of RNG calls, mixed actors, incomparable
menus answered in reverse order, recursive folds, failed matches, errors and
partial stores. Report cold compile, single-run, per-answer and cumulative
costs separately. Only then try removing logical cuts, with a per-site report
of what was proved and which unknown producer prevented each optimization.

Model: astra-6.3
