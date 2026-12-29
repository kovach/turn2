# Does v2 inspection need its own IDs?

At `bba28e0`, test two sessions with seed 17 and the same first-component
policy. In a scratch build let only the second view share its live `hash` and
`free`; call `accAt` on every settled point before answering it. Compare
statuses, tuple counts, ordered actor/slot lists and all ordered option values
using structural choice keys. All matched through completion for named choices
(2 answers), TTT (6) and SI (23). SI's next reference number nevertheless
differed at all 23 stops after startup. Not a general equivalence proof.

`constraint-query.ts` sorts active keys numerically (column order), not option
rows (query enumeration order). Merely shifting newly minted IDs preserves
relative order; pre-interning one of the keys need not. `work-frontier.ts`
uses activation order (`momentSeq`). Raw reference labels, timeline ties and
aggregate display chains do use numeric IDs.

A distinct issue: `FreeLattice.combine` retains the first syntactic representative
of a semantic class. Try two fresh views of:

```turn
#acc seen : item
q, p / seen pair
~phase; ~read
phase, +p
phase, +q
```

On just one, first call `accAt` at the start of `read`. Then ask both for
`latticeMax(store, p.l, q.l)`. The uninspected view has `(*max 14 18)`;
the inspected one has `(*max 18 14)` (numbers denote refs). Structural keys
via `captureChoices` on these moments differ even though their order semantics
agree. This demonstrates representation dependence, not a changed game answer.
Use a private interning overlay for inspection if retaining exact identity.

Provenance needs no full copy. Keep raw spans append-only and look up
`overrides.get(i) ?? tupleSource[i]` for display. Alternatively resolve each
exception default's source once at insertion: the proposal it matched already
exists. Preserve raw spans for diagnostics and test chained replacements and
multiple arities. Existing callers read `tupleSource[i]` directly, so an
overlay needs a shared accessor or an API change.
