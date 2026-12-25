# Choice intervals: resolve at the right edge

Design sketch for Turn v2. Named intervals are now implemented; see `turn-tutorial.md` and `ts/data/v2/choice-intervals.t`. The key change is to distinguish the time a question becomes public from the time its answer becomes available. The current scheduler blocks at the former. Instead let the program run inside the question and block at the latter.

## Ocean as the test case

In `si/core.t` the base game asks for a land and then emits `~presence-choice S L`. Ocean peeks at that episode to register `!(coastal L)` back at the ask. Instead, give the question a fresh interval strictly inside `add-presence`. Publish `presence-choice` during that interval. Then the extension can simply say:

```turn
presence-choice S L, spirit:special S ocean-in-play, !(coastal L)
```

The match narrows the window normally. It need not start when the question opens or survive until it closes. The base author need not supply a special denial predicate.

## Three distinct times

1. **Open.** Create a handle and a deadline `d` with room after it in the enclosing episode. The pending question is matchable. No answer exists yet.
2. **Contribute.** A `!` records an obligation from a window contained in the question, starting strictly before `d`. Capture the rule's bound parameters now. Retain the obligation even if that window ends before `d`. Containment is evidence of eligibility, not an order edge to assert in order to make a late contribution fit.
3. **Close.** Once predecessors have settled, evaluate the collected predicates against the pre-answer snapshot at `d`. Offer, roll, or replay from that same option set. Publish `is` at `d`; ordinary effects follow it. A dead question closes without a value. An answer cannot contribute to its own menu.

For example, a short-lived modifier can register `!(coastal L)` and disappear. The restriction remains, but *which lands are coastal* is read at close. To freeze a parameter earlier, bind it in the registering rule. Do not implement collection as a query for constraints alive at `d`.

## Getting out of the question

The current `presence-choice S L, is L X, ...` needs attention. If `presence-choice` is wholly inside the question, joining it to the answer cannot provide a positive-width continuation. Even sequencing past a short-lived contribution only reaches the end of that contribution, not necessarily `d`.

One possible surface design: make the named episode itself the question, with its handle in the payload. Then `>presence-choice S L, is L X, ...` resumes after the actual deadline in the enclosing window. Alternatively keep a longer-lived descriptor and expose pending status separately. Avoid implicitly restoring the parent window on an `is` match. A top-level question also needs a fresh deadline, not `top`.

## Nested vs joint choices

A proper child closes before its parent. Its answer can register a restriction on the still-open parent. For instance, choose a terrain first, then constrain the parent's land to that terrain. The terrain menu need not know the final land menu. If a later rule eliminates the last matching land, the parent is dead; no retroactive change to the terrain roll.

If every offered terrain must admit a legal land, make terrain and land slots of one decision with a shared deadline and solve the joint relation. A predicate involving two unanswered slots with different deadlines otherwise needs a policy: reject it initially, rather than silently projecting an incomplete parent menu onto a child. Checking an already answered child value in a parent constraint is fine.

## First tests

- A modifier starts after open and ends before close; it still narrows the menu. A contribution triggered by the answer cannot do so.
- An option disappears between registration and close; neither live selection nor replay can choose it.
- A child answer narrows its parent; a sibling with an unrelated deadline is unaffected.
- Ocean works without peek; after the answer, placement still happens inside `add-presence`. A second placement gets a distinct question.
