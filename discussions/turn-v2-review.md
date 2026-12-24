# Turn v2: syntax and semantics review

I used `ts/src/v2` at `1191e64` as the authority, with default CLI settings (in particular, no `--lattice`). Examples below that report output were run through `node --import tsx src/v2-cli.ts` from `ts/`. Recommendations are changes, not claims about current behavior.

## What to keep

Turn's most useful idea is that an episode is itself a tuple. A rule can introduce a turn, a second rule can describe whose turn it is, and a third can offer actions during it. The first rule need not know about either extension. `~>setup, ~play` expresses a temporal dependency without imposing an order on everything that happens inside setup. That's a particularly good fit for independently authored game rules.

I'd teach a rule as a **sequence of prefixes**, each carrying bindings and a time window `[L,R]`. Each successful prefix can have consequences. `+p a, missing, +q b` produces `p a` even when there is no `missing`. A comma is neither symmetric conjunction nor an atomic transaction. This is essential to understanding guards, choices and exceptions (`expand.ts:splitRule`).

| Form | What it does to the window or result |
|---|---|
| `p X` | Match a stored tuple and narrow to a positive-width intersection. In default mode a required max or min of incomparable endpoints fails. See finding 2. |
| `(body)` | Execute the body, retaining bindings and effects, then restore the outer window. Not merely precedence or a local variable scope. |
| `(body);` | Resume at the body's final right end, keeping the outer right end. Not a wait for all concurrent work. |
| `>p` | Match by end, not overlap: require `end(p) < R`, advance to `max(L,end(p))`. |
| `+p` | Start a persistent tuple inside the window. The continuation advances to its start but retains the old deadline. |
| `^p` | End at `R`; usually advance to a fresh start, with a significant exception at `bot` (finding 3). |
| `~p` / `~>p` | Create an episode strictly inside the window; continue inside it / after it. |
| `r X` for `#acc r` | Sample the settled snapshot at `L` without narrowing. `not` tests absence in such a relation, not arbitrary stored tuples. |
| `?C, !legal C` | Create a choice handle and constrain it at the same moment. `is C V` reads the answer. |

The last distinction is worth demonstrating early. With `^opt a` and `?C, !opt C, +next C`, the CLI reports `active-choices` **and already contains `next`** with a handle, not `a`. That's useful for attaching context to an unanswered choice. To require an answer, write `?C, !opt C, is C V, +next V`. A UI should distinguish handles from resolved values.

## Three semantic issues to resolve first

### 1. Sequencing can produce an impossible interval

```turn
~a
a, (+p); +q
```

The CLI reports `done` and emits `q`. `--stage decompose` shows both `end(a) < start(q)` and `start(q) < end(a)`. The fact `p` persists, but its continuation still ends at `end(a)`. Closing the group sets the outer left end to that very same end. The next emit constructs a cycle. Unlike an ordinary failed match, this compromises the order used by other rules.

**Recommendation:** specify whether a point continuation permits observations such as `?` or an acc read. Regardless, check for room *before* asserting any fresh interior moment. Test both `+q` and `~q`, and verify that the already-produced `p` survives. See `expand.ts:decomposeBody`, `decomposeEmit`, `eval.ts:evalAssertLt`.

### 2. A redundant premise changes which bindings escape a group

```turn
^ok
+p a
+p b
(p X, p Y), +pair X Y
(p X, p Y, ok), +checked X Y
```

`pair` contains all four combinations; `checked` contains only `a a` and `b b`. The sole `ok` spans `bot..top`. It should neither narrow the window nor filter bindings. The two `p` starts are incomparable. The first group discards the final intersection, so `expand-liveness.ts:pruneChains` deletes its unused `Max`/`Min`. The second needs that intersection to match `ok`. Those computations can **fail**, even when their values are unused.

**Recommendation:** preserve the comparability tests independently of result liveness. Specify `(p X, p Y)` as one joint match and `(p X), (p Y)` as two independent observations. The latter already gives the full product. Add a regression test that a single universally true premise preserves the result here.

### 3. A reaction can be dated back to the snapshot it consulted

```turn
#acc seen : t
p X / seen X
not seen a, ^p a
seen a, +found a
p a, +ordinary a
```

The run produces `p a @ bot..top` and `ordinary a`, but no `found a`. The snapshot at `bot` has already settled without `p`. The caret fast path tests whether the compiler still has the literal `bot` as its left endpoint, not whether this is an unconditional assertion. An acc read leaves that endpoint unchanged. Even `^p a` followed in separate rules by `p X, ^via X` and `(p X), ^peek X` gives `via` a fresh start but dates `peek` to `bot`.

**Recommendation:** separate initial data from reactions explicitly. Reserve exact initial carets for seeds, or specify a distinct initialization phase. Keep snapshots immutable; recomputing this example after inserting `p` would invalidate the negative premise. See `expand.ts:decomposeAccRead` and `decomposeEmit`.

## Syntax and diagnostics

- **Keep the short markers, but make their effects inspectable.** The combination of offside rules, commas, parentheses and `;` carries more meaning than indentation suggests. Show rule boundaries and the current window in the editor, particularly where a group restores an earlier window. Explain `~>` before the more general `;`.
- **Distinguish omitted arguments from a different predicate.** Dot paths thread arguments before arity padding. `card:name` gets two slots by default, and `card:name C` can be a handy existence check. But `^edge a b` followed by `edge X, +found X` silently yields no `found`: zero colons imply a minimum of one argument, not the observed two. Warn when a stored read has no producer of its expanded arity but another arity exists. Suggest `edge X _`, not a blanket ban on overloading. See `parse.ts:saturateArity`.
- **Make freshness visible.** An unbound variable in an emit creates an identity; a typo in a name can therefore create an object instead of referring to one. Highlight first introductions differently from references, including implicit slots. A blanket singleton warning would be noisy for intentional creation.
- **Give `=` a clear binding contract.** `= X (s Y), = Y z, +out X` throws `unify: cannot bind atom with free variable Y`. This is not unrestricted, order-independent unification. Explain the groundness requirement at the first equality and suggest binding `Y` first. Merely recording variables as seen is not proof they have values (`expand.ts:decomposeBody`, `unify.ts:bindable`).
- **Show what kind of read a name denotes.** A stored match narrows time, an acc match samples a point, and a JS relation enumerates without moving time. Identical call syntax makes refactoring easy but hides these differences. Show the declaration and temporal behavior on hover. For aggregates, also show the result representation: `@count` produces a Peano term whereas `@sum` uses numeric symbols. An absent key is not a zero row.
- **Explain exceptions as interception.** `{p X => ...}` changes what other rules can observe, rather than catching an error in the following text. Show the intercepted producer, applicable context and replacement together in provenance. This matters especially when a tuple disappears through empty suppression.

The highest-value improvement is to make small edits predictable: adding a universally true guard should not remove answers, a reaction should not appear in the past of its own observation, and a continuation should not manufacture time after its deadline. I'd settle those contracts before adding more syntax.
