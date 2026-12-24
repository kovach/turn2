# Turn v2: impact of removing peek and requiring fresh starts

Review of `37cf607`. I would remove restoration of the old window after an ordinary group, keep a strictly fresh `^`, and treat exception resolution and choice registration as distinct from producing world tuples. The full Spirit Island game is already close to this model. The hardest loss is **allowing an extension to affect a decision by observing a later consequence of that decision**.

## What I tested

In a temporary copy of `ts/src/v2`, I varied `expand.ts` without changing the repository evaluator or examples. The main trial:

1. For non-sequence source `Sub`, return the inner final `XL,XR` rather than restoring the enclosing pair. This simulates keeping grouping but losing peek, not rejecting files syntactically. It includes groups reached via dot notation. Keep `(...);` and line-local `;` as explicit sequencing, and do not change term parentheses, `!(...)`, or `#acc` syntax.
2. Make every user `^` start strictly inside the window, including at `bot`, except harness `^ is` inputs. Keep generated exception machinery unchanged for this trial.
3. Test `XL < XR` before asserting order edges for a new interval. This is independent of removing peek. Leave default lattice mode off unless noted.

I also varied the changes individually, separately intersected the generated watcher groups, separately made all generated exact carets fresh, and tried replacing source carets by `+` as a stress test. The latter is **not** a semantics-preserving way to eliminate caret. Nothing here assumes that every `;` group could simply be deleted.

I counted parsed `Sub`, `Atom` and `Exception` nodes, not punctuation. For fragments I supplied their base declarations. I compared status, sorted bags of non-internal, non-acc tuple payloads and pending options, normalizing opaque IDs in shallow output. I also checked the explicit predecessor graph for cycles. This catches missing effects, counts and many wrong choices, but not all changes to object identities, compound values, order or snapshots. Equal output is not a proof of equivalence. These are scenario runs, not an exhaustive test of every branch, nor a run of the whole TypeScript test suite.

| Source set | Ordinary groups | Sequence groups | Source carets | Exception sites |
|---|---:|---:|---:|---:|
| `si/game/si-game.t` | 0 | 0 | 5 | 2 |
| 37 `si/spirit-*.t` fragments, excluding their bases | 22 in 11 files | 0 | 85 | 35 |
| All SI `.t` files including the above, probes and FAQ fixtures | 22 | 3 | 139 | 46 |
| 23 top-level `ts/data/v2/*.t` | 125 in 17 files | 77 | 100 | 10 |

The 3 SI sequence groups are all in `si/probe.t`. Of the 125 smaller-example groups, 21 have no outer continuation that can observe the restored window, 20 end a sequence body and can affect where `;` resumes, and 84 have a remaining suffix. These are syntax counts, not 125 bugs. Only four source carets in these sets take the initial exact fast path: the edges in `acc-demo.t:22–25`.

## Spirit Island

**Keep the full game separate from the early `ts/data/v2/spirit-island.t` prototype.** In `si/game/si-game.t` the five carets are `deals`, `tallied`, two `exploring` sites and `turn-ended` (324, 333, 380–381, 755). All are already fresh. The two exceptions are Disease and Avoid the Dahan (364, 391). I replayed the first available option of the first component, RNG fixed at zero, from scratch at every answer, with 20,000 iterations / 50,000 tuples. Both runs ended `done` after 23 answers with matching observed traces. This says nothing about an exception rewrite, which was deliberately held fixed.

For example, the damage calculation is a good model for the new semantics. Each `^deals` starts inside `tally` and lasts to its end. `~>tally` lets the parent take an inclusive snapshot there. Sibling contributions need not be ordered, and none should survive into the next attack. Replacing them with `+` risks counting old damage; ordinary `~` would end too soon. Similarly `exploring` is used to limit the availability of exploration data. This is the main reason to keep `^`.

**Headless scenarios.** I ran `core.t` with each spirit separately (Green and Hearth use their alternate cores, Heat and Teeth add `bx-damage.t`, Vengeance adds `ext-disease.t`). Also ran base, base-seq, core, the extension examples, both Action scenarios, and three FAQ programs. Used program RNG seed 7, 1,000 iterations / 12,000 tuples. Of 37 spirit runs, 35 completed on baseline; Volcano and Wildfire hit the cap. Among the 35, six became late-constraint errors, two completed with changed results, and 27 showed no difference on this seed. Both capped runs became late-constraint errors. The other SI combinations showed no new difference under the main change; `ext-badlands` and `scenario-actions-twice` also hit baseline gas. FAQ comparisons are against baseline, not an independent validation of every expected result.

### All 22 source peek sites

| Spirit file and lines | Dependence and result |
|---|---|
| Breath 128, Keeper 38/49, Lure 18, Ocean 16, Serpent 28, Shroud 124, Volcano 56, Wildfire 95 | Nine sites in eight files add `!` by reading a later episode carrying a choice handle. Narrowing advances past `?`. All eight programs report `late-constraint-error`. The first error can mask later ones. |
| Green 31/39 | The answer to `choke-ask` is meant to affect a sibling Ravage or Build, not just the inside of the ask episode. Seed 7 misses this. With seed 1 the old run has `choke l2`; the new run builds in `l2` instead. Seeds 3 and 6 also lose `choke l2`. In a separate stress test with RNG fixed at zero (always take the first alternative), baseline Green finishes but the variant exhausts its budget of 3,000 iterations / 30,000 tuples. This does not establish a cycle. |
| Vengeance 43 | The optional override of Disease stops working: `plague-build l1` becomes `remove-one l1 disease` on seed 7. |
| Trickster 42/44/46, 66/68/72 | An inner action is recorded in the power, then consulted in its phase before `>use-power`. Narrowing to the inner action or its view leaves no room after the outer power. Seed 7 loses `flair trickster l1` and the payment. |
| Wildfire 39/43/47/51 | Movement is observed from a containing phase. Narrowing changes the extent of the following effects. Not isolated dynamically because of the choice error at 95. |

### How much needs redesign?

**Choice filters:** `si/core.t:250–255` asks first and then creates `~presence-choice S L`. Ocean observes that child to constrain the earlier question. For a tested repair, I gave the base choice a negative filter and let Ocean contribute denials:

```turn
-- Base: declare one hook and change the existing constraint.
#acc denied : spirit land
-- inside add-presence, immediately after ?[rng] L:
  !(presence-dest S L, not denied S L)

-- Ocean: replace the peek rule; retain its coastal and destination rules.
spirit:special S ocean-in-play, presence-dest S L, not coastal L / denied S L
```

This is a patch sketch, not a standalone rule block. The seed-7 run finished with the same 223 visible rows by the comparison above. It requires the base author to anticipate a hook. To preserve open extension without that hook, expose the choice and its metadata at registration, before alternatives are finalized, not via a later episode. Treat this as a query about a pending decision, not an ordinary emitted interval. A joint constraint on several decisions may need more than a per-destination blacklist.

**After-effects:** give the power an occurrence ID, record the effect against that ID inside the action, then read the record after the power. Or introduce an explicit resolution step within the power and read accumulated effects at its end. Avoid keying a persistent marker only by spirit and power: replaying the same power would pick up old effects.

**Optional prevention:** Green and Vengeance need the decision completed before committing the affected proposal. Moving a condition into the proposal's child changes what can be prevented. Separate proposing, deciding and committing, or arrange the question in an earlier preparation step.

## Smaller programs

First-option runs used up to six answers unless noted. In particular `done` may mean the game got stuck, not that it reached the intended ending.

| Example | Observed effect or migration |
|---|---|
| `ttt.t:35,60` | Opening nine choices unchanged. The supplied five-move row win now offers four more cells, even though `has-won o` eventually exists. The nine-move draw still finishes. `;` resumes at the end of `turn-done`, not necessarily the end of `turn`. The winner can be established on a different branch. |
| `ttt-display.t:82–83` | Twelve board layout rows disappear even though the nine choices remain. |
| `wolf-sheep.t:16–43` | The setup joins sibling cell facts to make adjacency and moves. Three opening options become none; `done` with 243 visible rows instead of 503. Enabling `--lattice` with the change restores the opening counts and the missing tic-tac-toe layout. Not a general fix for late decisions or `;`. A post-setup `#acc` view is another option. |
| `dominion.t:99–109` | `(it D Card)` brings a handle back to the earlier `choose-card` ask. Immediate late constraint, as for Ocean. |
| `colors.t:4` | Stops after one answer rather than three. Actor and completion are independent. Put the actor on the turn and establish completion before testing for another turn. |
| `choice-test.t:37` | The next menu has three options instead of four after one answer. `(done)` no longer leaves the turn's deadline intact. |
| `hex.t:100,114` and card rules | Changes by answer two; baseline finishes after five, variant still asks after six. Review turn completion, spent cards and wounds together. |
| `spirit-island.t` | Still finishes after two answers, but loses rows including `play-power`. This is not `si/game/si-game.t`. |
| `pins.t`, `caret-pins.t` | First-option Pins finishes after five answers with the same observed results. The actor ends at the turn boundary, so narrowing here is much less damaging. Making all carets persistent instead sends the RNG variant into gas under the fixed-zero run. |
| `acc-demo.t` | Four rule-initial `^edge` facts moved off `bot` become unrelated to the game. `report-distance` and `report-path` vanish. Replacing each with `setup, +edge …` restores both. |
| `dessert`, `dungeon`, `minidom`, `hp-demo`, `test`, `exceptions`, remaining `caret-*` probes | No new difference observed in the sampled runs with internals held fixed. Some terminate early or exercise little. `caret-closure-caret` already exhausts gas; unbounded forward derivation is not the same as a cyclic time order. |

A tested no-peek repair for `ttt.t`: change `~turn-done` to `^turn-done` and use `(turn, actor P, turn-done);`. **This alone still failed.** Replace the win episode chain with a point computation:

```turn
#acc winner : player
filled A M, adj A B D, filled B M, adj B C D, filled C M / winner M
game, >turn, winner M, +has-won M
```

Keep `not winner _` on turn advancement. The supplied row-win and draw replays now both finish with the right winner facts. This changes the `won` episode interface; it is not a drop-in migration for consumers of that episode. `ts/data/v3/ttt-v3.t` is also a useful existing example of the actor-as-argument and point-view style, readable by v2.

## Generated exceptions: promptness is necessary under the current rewrite

`ts/src/v2/expand.ts:174–257` uses **three exact emissions** and **up to two peeks** per exception:

1. Broadcast the prefix context on its exact window, without moving the host's continuation.
2. Match the primed proposal, peek that context and emit a flag on the proposal's exact interval.
3. For non-empty replacements, match the flag and peek the context again to recover bindings. Execute the replacement on the proposal's window.
4. The default checks for a flag alive at the proposal's **start** (`scheduler.ts:answerExnWait`) and republishes the original endpoints exactly when clear.

Making all those exact emissions fresh changed 25 of the 54 headless SI comparisons, including 15 spirit experiments (counts include capped runs). For instance Disease permits `build l1` rather than removing the token. `ts/data/v2/exceptions.t` leaks `p a`. A minimal example:

```turn
~a
a, ^p x
a, {p x => ^r x}
```

Baseline produces `r x` only of the two; naive fresh internals produce **both**. A flag starting after the instant tested cannot suppress the default. Delaying context can also make it incomparable with the proposal, and delaying a default changes the interval that later rules observe.

Intersecting just the two internal peeks showed no difference on the seed-7 SI sweep. That is **not** evidence it is sound:

```turn
~a, +p x, ~ctx
ctx, {p x => +r x}
```

Here the context starts strictly after the proposed fact. Baseline suppresses `p x` and produces `r x` even with fresh user carets and no user peeks. Narrowing just the generated groups produces both. Under a causal start-time interpretation I would expect `p x` alone: observing a still-live fact should not authorize preventing its earlier creation. If the desired effect is a temporary change to what readers see, model that separately from prevention.

**Recommendation:** make a proposal distinct from a committed occurrence. Resolve interceptors whose contexts already hold at the proposed start, and bind replacement variables in that decision. The default commits the original proposal once, not a newly caused copy. A replacement action gets a fresh start. Context, flag, and decision can be evaluator metadata rather than world assertions. This requires a rule for dependencies between decisions at the same moment (e.g. stratify or reject self-dependent interception); strict moment edges alone do not order such decisions. Preserve replacement precedence and test chained exceptions, context bindings and repeated identical proposals separately.

## Acyclicity is a separate requirement

```turn
~a
a, (+p); +q
```

This contains **no peek and no caret**. `+p` advances the left edge but retains the enclosing deadline. Closing the sequence sets the continuation to `[end(a),end(a)]`. Current v2 reports `done` and the predecessor graph really contains a cycle through `start(q)`. A strict width test before allocating interior moments leaves `a` and `p` but not `q`.

- Require `L < R` **before adding any edges** for a fresh start, including after `;`. Check both upper and lower bounds. A point may still support a snapshot; decide explicitly whether it can host a question. If unchanged deadlines are common, diagnose an impossible continuation rather than silently losing the suffix.
- Ordinary reads should intersect; `>` and `;` are explicit transfers of control, not ordinary reads. If every query must refine its parent even across `;`, that is a stronger change than tested here. `hp-demo.t` is a good example of grouping worth preserving without peek.
- Keep order construction and causality separate. Acyclic edges alone allow a later observation to justify an earlier effect via peek or an exception. Conversely, fresh names alone cannot create room inside a point. Check insertion invariants and test graph acyclicity independently of `status: done`. `store.ts` defaults to the old order strategy, not the eager cycle check.
- Treat `?`, `!`, installed `is`, `#acc` samples and generated internals explicitly. They currently use existing moments. Requiring **every stored row**, including administrative records, to start later is not the user-caret change measured here. It would require a separate design for input replay and for sampling and resolving decisions.

I would first enforce width and order checks, then remove the initial-caret exception (move static facts into setup), then migrate the choice-extension idiom and completion checks before disabling user peek. Change the exception protocol separately so that loss of an interceptor cannot masquerade as a successful game.
