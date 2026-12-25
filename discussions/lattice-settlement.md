# Lattice moments and settlement in Turn v2

At `f298ebd`, the answer for the whole language is **no**. Here are two separate observations: an actual violation of settlement with exceptions, and dependence on query evaluation even without exceptions. Neither requires a cycle or a reversal of order between old moments.

## A settled snapshot changes

```turn
#acc latest : @last
p, q / latest pair
r / latest single
~phase; ~read; ~later
phase, +p
phase, +q
phase, +r
read, latest V, +first V
later, latest pair, {p => q, +back}
>later, latest V, +second V
```

Run from `ts/` with `node --import tsx src/v2-cli.ts --lattice` on stdin. The program finishes with `first pair`, `second pair`, `second single`. The decisive check is **at the very same moment**, not just comparing successive reads. After `runFixpoint` returns `result`, inspect:

```js
const s = result.store;
const t = tokenOf(s, s.tuples.find(r => r.atom.terms[0].name === 'read').l);
console.log(s.tuples.filter(r => r.atom.terms[0].name === 'latest' && tokenOf(s,r.l) === t)
  .map(r => r.atom.terms[1].name));
console.log(result.accAt(t).get('latest').map(r => r.terms[0].name));
```

| Mode | Stored at read.l | Recomputed at read.l |
|---|---|---|
| ordinary, demand or eager | pair | pair |
| lattice, demand or eager | pair | pair, single |

1. `p`, `q`, `r` start independently inside `phase`. In `evalAccContribute`, `leastUpperBound` searches the **existing graph**. For `p,q` it initially returns `phase.r`. That is after `r.l`, so `@last` drops `single`.
2. The exception depends on the snapshot at `later.l`. Its generated watcher and replacement rule peek at the context, then run on the original proposal's interval (`expand.ts`, `applyExceptions`, steps 5–6). The replacement matches `q` there. This constructs `J = p.l ∨ q.l` **below the already resolved `phase.r`**. The resolution set is temporarily not downward closed. In demand mode the tuple watermarks for `read.l` and J were 9 and 15 respectively (eager: 11 and 19).
3. Now `leastUpperBound` returns J, incomparable to `r.l`. Both contributions survive. `accWatermark` freezes tuple count, not the graph used to timestamp them. `back` itself contributes nothing. The old default and late interception also coexist; this is a separate issue with exceptions.

## No exception needed for query dependence

Delete the `later, latest pair, {…}` line: `first pair` alone. Now append `p, q, missing, +never` with no producer of `missing`: `first pair` **and** `first single`, although no `never` is emitted. A failed partial match materialized J early. This is not a second example of time travel; it shows why repairing exceptions alone is insufficient.

## What seems safe and what to fix

For an ordinary forward continuation awakened at t, its running left bound stays ≥ t. A new join is ≥ that bound; a new meet of right bounds is also ≥ t since t is a common lower bound. Sequencing moves forward. Thus such a step cannot introduce a strict predecessor of a settled moment if t is on the frontier and settlement was downward closed. This local argument is not a proof for arbitrary late handler demands, compiler-internal peeks, or graph-dependent aggregates.

- Remove the backwards dependency in exception handling. In debug builds reject a new edge from an unsettled moment into a settled one, including blocked decisions; also check resolution closure. Account for implicit top/bottom edges.
- Give aggregate contributions stable logical timestamps independent of which joins happen to have been allocated. For example, compare symbolic joins of source moments without scheduling them. Do not just call the graph-mutating `latticeMax` inside a snapshot read. Check both `evalAccContribute` and `foldRelation`, including nested folds.
- Keep the two examples as acceptance criteria: same stored and inspected snapshot, and no change from the failed rule. Keep lattice opt-in pending these fixes.

## Performance

Node 18.19.1 on the project VM. Parsed once per program, `runFixpoint(p,20000,600000,{lattice, random:()=>0.32})`, modes alternating in ABBA order, six warmups then twelve samples per mode, lower median wall ms. Includes expansion, not parsing or rendering. Noisy shared VM; use sizes and trends rather than exact ratios.

| Program | Ordinary ms | Lattice ms | New lattice moments |
|---|---:|---:|---:|
| SI `si/game/si-game.t` | 180 | 199 | 0 |
| Wolf-sheep | 78 | 68 | 0 |
| Tic-tac-toe | 8.9 | 8.2 | 0 |
| Pins | 10.6 | 8.9 | 0 |
| Dominion | 7.7 | 9.3 | 0 |
| 20 siblings, all pairs | 5.5 | 32 | 190 |
| 40 siblings, all pairs | 9.9 | 297 | 780 |
| 20 siblings, failed suffix | 5.8 | 17 | 190 |
| 40 siblings, failed suffix | 10.3 | 328 | 780 |

Games stop at first user decision with equal tuple and moment counts across modes. These are not full playthrough timings. Synthetic input: `~game`, one `game, ^n i` rule for each distinct integer i, then `n A, n B, ^pair A B` (insert `missing,` before the emit for failed suffix). At 40 the successful case grows from 81 to 1,641 tuples. Failed suffix keeps 41 tuples in both modes but grows from 44 to 824 moments. No memory timings taken.

In `wireLatticeNode` each new join scans prior lattice nodes and walks graph closures. With Θ(n²) distinct pair joins the scans alone visit Θ(n⁴) entries cumulatively. The store also clears closure metadata and negative caches, and the scheduler walks the extra moments. Avoid allocating nodes for failed prefixes, and index related nodes by operand rather than scanning every node, before optimizing minor constant factors.

Model: astra-6.3
