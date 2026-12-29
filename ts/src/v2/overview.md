Summaries of each `.ts` file under `ts/src/v2/`, roughly following the compilation pipeline: **parse → expand → fixpoint eval (store) → render**. The first four files (`term.ts`, `hashcons.ts`, `unify.ts`, `aggregators.ts`) are the core term layer, duplicated from v1 so v2 is free-standing (see `plans/v1-cleanup.md`); the deprecated v1 originals live under `ts/src/v1/`.

# term.ts

The core term layer: the `Term`/`Atom` data types shared by every phase, source `Span`s, the `NodeId` token key space, and the substitution `Trail` (two parallel mutable arrays; bind = push, backtrack = truncate). Duplicated from the v1 `types.ts`, minus the v1-only `Tree`/`Constraint`/`TurnExpr` IRs.

**Key terms:**
- `Term` — the term algebra: `Symbol` | `Variable` | `Atom` | `Id` | `Wildcard` | `Ref`
- `Atom` / `Span` — a term list; a source position: 1-indexed line plus 0-indexed `startCol`/`endCol` covering one atom's text (marker included)
- `spanKey` — `"line:startCol-endCol"` DOM key for `data-source-span` linking; `undefined` for a column-less span
- `NodeId` — integer key space for hashconsed terms (disjoint ranges per tag)
- `Trail` — substitution trail: `newTrail`/`trailPush`/`trailLength`/`trailUnwind`/`trailLookup`
- constructors — `sym`, `vari`, `ref`, `atom`, `idTerm`, `isId`
- string literals — a Symbol whose name is the literal's source text, quotes included (`"a b"`; escapes `\"` `\\`, so the spelling is canonical): `isStringName`, `stringValue` (the value, or null), `quoteString`, `str` (plans/v2-strings-icon-css.md)

# hashcons.ts

The hashcons engine (duplicated from v1): a trie keyed by `NodeId` tokens interns `Atom`/`Id` bodies to integer-`Ref` terms, with disjoint sub-tries per tag so structurally identical `Atom` and `Id` bodies never collide. `store.ts` owns one `HashconsState` per `Store`.

**Key terms:**
- `HashconsState` / `createHashcons` — the trie + ref/sym/var id tables; factory reserves the `*atom*`/`*id*` sentinel tag tokens
- `hashconsTerm` / `hashconsAtom` — intern a term (bottom-up) to a `Ref`; map an atom's terms
- `tokenOfId` — `Term` → integer token (Ref +N, Wildcard 0, Symbol odd-negative, Variable even-negative)
- `refTagOf` — whether a Ref's stored body was an `Atom` or an `Id`
- `expandTerm` — inverse: unfold a `Ref` back to a structural term

# unify.ts

Trail-based term unification and substitution (the v1 `unify.ts` trimmed to its term layer — the TurnExpr/RefStore-driven `unifyConstraints`/`unifyTree` machinery stays in v1). Primitives never unwind the trail on failure; choice-point callers mark/unwind. Variables are never bound to raw atoms: bindings are substituted, groundness-checked, and hashconsed to `Ref`s first.

**Key terms:**
- `resolveVar` — chase variable bindings to the first non-Variable term (no descent into atoms)
- `substTerm` / `substAtom` — full recursive substitution for materializing concrete terms
- `unifyTerms` / `unifyAtoms` — structural unification over the trail; `Atom` vs `Id` never unify; `Ref`s unify by token or by stored body against a structural term
- `unifyStats` / `resetUnifyStats` — cheap call counter used by perf experiments

# aggregators.ts

The aggregator registry (duplicated from v1): named fold definitions. With `#agg`/`#reactive` and bracket aggregation removed (plans/v2-caret-fresh-left.md §5.4), its remaining users are acc-ops.ts (the `count` fold behind `@count`) and the parser. Each aggregator is a `zero` term plus a binary `fold`, with a commutativity flag.

**Key terms:**
- `Aggregator` — `{ zero, fold, commutative }`
- `aggregators` / `getAggregator` — the registry (`count`, `sum`, `last`, `bool`) and its throwing lookup

# types.ts

Defines the v2 intermediate representation (IR): the `RuleAtom` algebra spanning both pre-expand (parser output) and post-expand (evaluator input) phases, the `Rule`/`Program` containers, stored `Tuple`s, and the result types for a fixpoint run including blocked-choice reporting. It documents the compilation pipeline (parse → expand → fixpoint eval → Store) and how source markers desugar into explicit anchor IR.

**Key terms:**
- `RuleAtom` — the core tagged-union IR node: pre-expand (`Atom`, `Sub`, `Exception`), both-phase (`Equal`), post-expand (`Match`, `Emit`, `Le`, `AssertLt`, `JsIterate`), and the acc-rule-only `AccMatch` / `AccContribute` (a read of a local acc row while a moment's rows are being computed; the head of an acc rule as one contribution — plans/v2-acc-relations.md)
- `Expr` — the rhs of an `Equal`: a plain `Term` (unified structurally) or, post-expand only, a computed `Max` / `Min` (join / meet in the free lattice) or `JsCall` (a user `#js` function) whose result unifies with the lhs. `isTermExpr` / `exprTerms` / `mapExpr` are the walking helpers
- `Atom.after` — set by `>p` / `~>p`; the rule continues after `p` ends (see expand.ts)
- `Atom.negated` / `SubConstrain.negated` / `Match.negated` / `AccMatch.negated` — a `not r t̄` read of an `#acc` relation: succeeds, binding nothing, iff no row matches at the read's moment (plans/v2-caret-fresh-left.md §3)
- `Atom.exact` / `Atom.exnCheck` — compiler-internal flags set only by `applyExceptions`: an `anchor` emit that lands exactly on the running anchor (no fresh left end), and the default rule's handler-answered "no flag alive at the anchor's start" check (plans/v2-caret-fresh-left.md §5.2)
- `Marker` — pre-expand source marker (`match`/`episode`/`fact`/`anchor`/`ask`/`constrain`) driving desugaring
- `MatchConstraint` — semi-naive eval tag (`"any" | "delta" | "old"`) on `Match` atoms
- `Rule` / `Program` — named rule (body + delta fields) and the top-level container (`rules`, `jsDefs`, `jsAccs`, `jsRels`, `accDecls`, `accRules`, `provLinks?`)
- `AccColumn` / `AccDecl` / `AccRule` — one column of an `#acc` declaration (a key column with a documentary type, or the single agg column naming a registry op); the declaration (`columns`, `aggIndex` — null for a boolean relation); an acc rule `body / head` (pre-expand body of matches and `=`, head atom with the agg column already unwrapped to the bare contribution term). See acc-ops.ts / acc.ts
- `Tuple` — stored datum: `atom` plus interval endpoints `l`/`r`
- `JsDef` / `JsRelDef` — user-defined `#js` function; one `#js-def` js-relation clause (mode-marked params + generator body, plans/v2-js-relations.md). `RuleAtom` gains the post-expand `JsIterate` variant: a js-relation match lowered to a generator enumeration (arg terms only — no head, no trailing id slot, no anchor effect), with `defIndex` naming the clause picked by `resolveJsModes`
- `FixpointStatus` — run outcome (`done`/`gas`/`active-choices`/`empty-fringe-error`)
- `Actor` / `ACTOR_PRIORITY` / `maxActor` / `isActor` — the finite choice-actor set (`you` > `rng`, plans/v2-choice-actors.md); `you` is the human default, `rng` resolves uniformly at random in the scheduler
- `ComponentOptions` / `BlockedChoose` — per-component choice enumeration (with a per-active-term `actors` array); a blocked choose row (with its ask atom's `actor`)

# parse.ts

The v2 parser for the flat-syntax language, in three stages: `lex` reads the characters once into positioned tokens, `tokenize` (the structural pass) groups them into atoms, sub-rules, commands, exception blocks and rule boundaries, and `parseProgram` turns that stream into a `Program` (rules + acc declarations), without applying hashconsing. Only `lex` reads source text. Rule boundaries follow the offside rule: a line whose first character is at column 0 starts a new definition, indented lines continue the enclosing one, and blank lines carry no meaning (inside an open `(`-group the boundary is ignored, so a multi-line sub may return to column 0). It handles markers, `=` equality, `#def`/`#acc` commands, `not` reads, parenthesized/sequence sub-rules, dot-notation desugaring, `!(...)` compound constrain blocks, and acc rules `body / head`. The removed aggregation forms — `#agg`, `#reactive`, `-> weight`, bracket aggregation `[ … ]` and `#macro` — are still recognized, only to report a migration error (`REMOVED_AGG`) pointing at `#acc`.

**Key terms:**
- `parse` — top-level entry (tokenize → `parseProgram`); returns a `Program` or a `ParseError` (`{ line, message }`)
- `lex` / `Lex` — one pass over each line (lazily, so the first error in the file is the one reported): a `word` (a maximal run of characters that are not whitespace, punctuation or `"`), a `str` (a string literal's source text, quotes and escapes included — the name of its Symbol), or one `punct` of `( ) , ; . { } [ ]`, each with its line and columns; a `--` outside a string ends the line. Errors: an unterminated string, a bad escape (only `\"` and `\\`). A `#js` / `#js-def` line is the one thing read raw (`lexJs`: its body is JavaScript, possibly over lines to a column-0 `}`). Whitespace survives only as adjacency (`adjacent`: one token ends where the next starts), which is how markers, `=`, a standalone `/`, `>`, `);` and the `?[actor]` group are recognized
- `tokenize` / `scanTokens` / `Token` — the structural pass over lexed lines; payloads are token runs, so an exception block's right-hand side is scanned in place (`scanTokens` on its tokens) and keeps true source columns. `termWords` turns a run into `parseTerms`' words: parens alone, adjacent tokens glued (the term syntax splits only on whitespace and parens, so `a.b` inside a compound is one Symbol); a string glued to anything is an error
- marker chars — `-~+^!?` map to a `Marker`
- `>p` / `~>p` ("after") — a `>` right after the marker (or as the first char of an unmarked atom) sets `Atom.after`. Only a plain match or an episode may carry it; a fact, `^`, `?`, `!`, an exception LHS, and acc rule bodies and heads are rejected. `;` sequencing is unchanged
- dot-notation desugaring — threads fresh anchor vars across atoms/subs. A lone variable on the left of a dot (`A.p X`, a bare `match` atom whose only term is a Variable — `loneVariable`) is the value to thread rather than an atom to match: the placeholder atom is dropped and `A` takes the place of the fresh var, so the right side reads `p A X` under any marker (plans/v2-dot-notation.md, addendum)
- arity saturation — `saturateArity` pads each Symbol-headed atom with trailing wildcards up to its lexical arity (`:`-count + 1), run after dot-desugaring; over-arity atoms are left as-is (plans/v2-arity-auto-wildcard.md)
- `parseChoiceGroup` — `?[actor](~name … A, other … B : predicate A B)` stores full `choiceNames`, the projected handle variables, `coResolve` (`^` rather than default `~`) and optional `subAtoms`. Empty names means a contribution only. See `data/v2/choice-intervals.t`.
- ask atoms `?[actor] V1 .. Vn` — an optional `[actor]` group glued directly after the `?` marker (tokenizer consumes it into the atom text; a spaced `[` is the removed bracket aggregation, a migration error) selects the resolving actor (`you` default, `rng` random — plans/v2-choice-actors.md); the ask shape is validated to one-or-more distinct Variables (no symbols/compounds/`_`/duplicates)
- `!(...)` constrain blocks — parsed into compound `subAtoms`
- `not r t̄` — `splitNot` strips a leading reserved `not` from a plain atom (or a `!(...)` sub-atom) and sets `negated`; `not` with a marker, or `not` not followed by a relation name, is an error, so the word never names a relation. That the relation is an `#acc` one, and that the read is range-restricted, is checked in expand.ts
- removed aggregation (`REMOVED_AGG`) — `#agg`/`#reactive` commands, a top-level `->` in any atom, `!(...)` sub-atom, `=` or exception LHS, an `aggcomp` (`[ … ]`) token and a `macroDef` (`#macro … :=`) token each fail with one migration message; the tokenizer still produces the last two so the error can name them
- `{p t1..tn => e}` exception blocks — tokenized on `{`/`}`, split on top-level `=>`; LHS a single unmarked Symbol-headed atom, RHS a body fragment (no nested exception, no dot adjacency; may be empty = bare suppression); becomes a pre-expand `Exception` atom (plans/v2-exceptions.md)
- `#def` commands — rule naming
- `#acc name : col…` and `body / head` rules (plans/v2-acc-relations.md) — `parseAccDeclText` reads the columns (a Symbol is a key column's type; a bare `@op` or `js@name` or a group `(@op base)` / `(js@name base)` is the one allowed agg column, validated against the acc-ops.ts registry; the `:` must be a standalone token). A standalone `/` (whitespace on both sides — `do/rest` stays a Symbol) tokenizes to a `slash` token, which `parseBodyItems` stops at (an error inside a group or an exception block); `parseProgram` then parses the head as a second body and `buildAccRule` assembles the `AccRule` — body restricted to matches and `=` after dot-desugaring, head exactly one unmarked, un-negated atom. `validateAccRule` runs after the loop (declaration order is free): head declared and of the declared arity, the agg column unwrapped from `(@op T)` / `()` to the contribution (checked against the op's `arity`). `#acc` names are disjoint from js and js-def names; auto-naming shares one counter with ordinary rules
- `#js-def name ±p1 .. ±pn { body }` — one js-relation clause (plans/v2-js-relations.md): unparenthesized signature with `+` (bound) / `-` (enumerated) mode marks, generator body collected with the `#js` one-liner/multi-line rules. Clauses accumulate per name in `Program.jsRels` (declaration order = selection priority); parse enforces same arity across a name's clauses, distinct mode vectors, and that js-relation names are disjoint from `#js` functions and `#acc` declarations — a js relation claims its name exclusively, since match sites never read the store

# expand.ts

The expansion pipeline that lowers parsed pre-expand rules into the flat post-expand IR: it runs anchor decomposition (`decomposeRule` + `pruneChains`), universal rule-splitting on every `Emit`, dead-slice filtering, and semi-naive delta-variant generation. The core anchor-decomposition pass threads SSA running-anchor variables and a `*chain` fingerprint, lowering each marker (match/episode/fact/anchor/ask/constrain) into the right combination of `Match`/`Emit`/`Le`/`AssertLt`/`Equal` (with `max`/`min` rhs for the window step). `max`/`min` appear only at matches (the anchor intersection with a stored tuple's endpoints); emit and sequence-sub anchor updates are statically determined by the running-anchor invariant and emit no atoms.

**Key terms:**
- Ordinary groups (`Sub`, including dot notation) pass both final endpoints to the following atom, just like an ungrouped body. There is no internal or surface peek.
- sequence close (`;`) — `decomposeBody` checks `inner.XR < XR` before resuming at `inner.XR`. If the deadlines coincide, the continuation fails without undoing earlier emissions.
- point windows fail — `decomposeMatch`'s overlap checks are strict (`Le.strict`): `XL < r`, `l < XR` and `l < r`, so a match whose intersection `[max(XL, l), min(XR, r)]` would be a single moment fails like a unification failure (it used to pass, and a `~` emitted into the point needed `XL < l' < r' < XR` with `XL = XR`, a cycle in the moment order)
- after atoms (`Atom.after`) — `decomposeMatch` lowers `>p` to the match plus a strict `Le r_p < XR` and `XL' = max(XL, r_p)`, with `XR` unchanged (the anchor meets `[r_p, top]`, so `p` need not overlap it). `decomposeEmit` gives `~>p` the anchor `(r_p, XR)` instead of `(l_p, r_p)`
- `expand` — top-level pipeline: exceptions → decompose → prune → split → filter → js-mode-resolve → delta-variants
- `expandStages` — same pipeline returning each named intermediate rule-list (`decomposed`/`split`/`filtered`/`resolved`/`variants`); `expand` is its `variants`. Used by the `v2-cli.ts` `--stage` dumps
- `decomposeJsRel` — js relations (plans/v2-js-relations.md): a plain match atom whose head names a `#js-def` relation pushes a `JsIterate` (args enter the chain as essential, like a match's user vars) and leaves the running anchor untouched — js relations are timeless, so no `Le`/`Max`/`Min` and no `_l_/_r_` slots. Every other appearance of a js-relation name throws: non-match markers and `not` here, exception LHS in `applyExceptions` — those all read tuples through paths a js relation never populates. Exception: a `!(...)` sub-atom naming a js relation is legal (plans/v2-js-rel-in-constrain.md) — `buildConstrainRowAtom` validates it (arity checked eagerly) and wraps it `*c-js` instead of `*c-plain`, so constraint-query enumerates the generator instead of reading the store. The `resolved` stage then runs `resolveJsModes` (js-rel.ts) on the post-split bodies, before delta variants (which only re-tag Match constraints)
- `applyExceptions` — source-to-source elimination of `{p t1..tn => e}` `Exception` atoms before any other pass: renames emitting `p` occurrences to a fresh `_<p>_prime<k>` across the working set, has the host rule broadcast its context via an internal *exact* `_<p>_ctx<k>` anchor emit (`Atom.exact`: lands on the running anchor itself, not a fresh left end; exceptions never gate `;` progression; LHS vars are exception-local, with prefix-bound ones re-unified via the ctx payload), and generates `<rule>_watch<j>` / `<rule>_exn<j>` / `<rule>_default<j>` rules around a flag relation `_<p>_exn<k>` (the `_exn` rule is skipped for an empty RHS — bare suppression). The watcher binds the primed tuple's universal ID (`proposalId`), tests `ctx.l < prime.l < ctx.r` (`atStart`) without changing scope, and emits an exact flag carrying that ID and the context bindings. The replacement joins the proposal and flag by ID; the default checks for any flag with that ID, ignoring its payload, and re-emits exactly on the proposal interval. Flags are plain tuples answered by a handler, not `#acc` rows: a chained exception's default re-emits at an already-settled moment, where acc rows are frozen (plans/v2-caret-fresh-left.md §5.2; earlier: plans/v2-exceptions.md, plans/v2-exception-watchers.md, plans/v2-exception-tuple-keyed-flags.md). Also invoked directly by `runFixpoint`. Sets `Program.provLinks`: one `{head, prime, arity}` record per default rule, derived from the *final* default-rule bodies (a later exception on the same relation renames an earlier default's emit head), consumed by `resolveExceptionProvenance` in fixpoint.ts (plans/v2-exception-default-provenance.md)
- `decomposeExnCheck` — lowers an exception default's `exnCheck` atom to a producer `Emit (_exn-wait (flag pat) idTpl)` at the running anchor and a consumer `Match (_exn-clear (flag pat) idTpl)` sharing the per-firing id (the one exception to the paired-Match construction); the exception-check handler (scheduler.ts) answers the wait row after inner-loop quiescence, so the anchor is unchanged
- `decomposeAccRead` — a plain match of an `#acc` relation in an ordinary rule lowers to `Match [name, pat…, _]` at `(XL, XL)` with the anchor unchanged (plans/v2-acc-relations.md §4.3): it samples the relation at the anchor's start, demands the rows there (eval.ts records the moment in `store.accDemand`), and is blocked until the acc handler has computed them. A `not r t̄` read (only on `#acc` relations; every variable already bound, else a compile error) lowers to a positive `Match [_acc-at, name, _]` at `(XL, XL)` — the marker the acc handler writes with `name`'s rows at a moment; reading it demands `name` at `XL`, blocks until its rows there are computed, and wakes the rule then, since an absent row produces no delta — followed by a negated `Match [name, pat…, _]` (`Match.negated`, never a delta position). Any other appearance of an acc relation throws — a non-match marker here, an exception LHS in `applyExceptions`
- `decomposeAccRule` — exported for acc.ts: lowers an `AccRule` to a flat body evaluated at one moment (plans/v2-acc-relations.md §4.1). The anchor is the Variable `_acc_m` (`ACC_MOMENT_VAR`, eval.ts); a stored-relation match becomes `Match [head, pat…, _id_k] at (_l_k, _r_k)` plus `Le _l_k _acc_m` / `Le _acc_m _r_k` (point containment, no Max/Min — the anchor never moves; the trailing `_id_k` binds the tuple's id for the firing identity); a read of another acc relation becomes `AccMatch` with a fresh moment Variable `_am_k`, and `not r t̄` a negated `AccMatch` (range-restricted; stratification is checked in acc.ts); js relations and `=` as usual. The head becomes one `AccContribute` (`accHeadTerm` enforces range restriction — every head Variable bound by the body, no `_` — and lowers `@js(...)`; an arity-0 op's column is the unit atom). No split, pruning or delta variants
- `decomposeRule` — anchor-decomposition pass; threads SSA anchor vars and a `*chain` fingerprint, lowering each `Marker` to post-expand atoms. `^p` (`decomposeEmit`, anchor case) mints a fresh left end like `+` — `XL < l < XR`, emitted on `[l, XR]`, the rule continues on `[l, XR]` — so a `^` reacting to state at `XL` starts strictly after it (plans/v2-caret-fresh-left.md §2); this includes the initial `(bot, top)` window. Internal `exact` emits preserve exception endpoints and alias a named decision under each of its public names. Source emits of `is` are rejected; replay and rng choices are installed by the scheduler. The ask case emits `_choose chooseId (atom) actor` (actor Symbol from the ask atom, default `you`) and statically rejects asking an already-bound variable (`state.seen` is the bound-so-far set) — an ask introduces only fresh choice variables (plans/v2-choice-actors.md). Named asks allocate a fresh episode (`~`) or inherit the current deadline (`^`), append `*close` before the `_choose` id slot, and continue in that interval. Legacy `?` and `!` rows are emitted at the running anchor `(XL, XR)` — no fresh moment, anchor unchanged (plans/v2-choice-components-by-moment.md) — so a choice is asked at the moment its rule has reached and a `!` next to its `?` sits at that same moment. An `#acc` relation inside `!(...)` is an ordinary `*c-plain` sub-atom (arity checked); `not r t̄` there becomes a `*c-not` sub-atom (acc relations only; its variables bound by the rule or by a positive sub-atom of the block)
- `splitRule` — slices a rule at every `Emit` into producer/consumer halves
- delta-variants — semi-naive cloning; tags one (non-negated) `Match` as `delta` and sets `deltaHead`/`deltaSafeSkip`
- fresh Id templates — per-firing fingerprint templates `*id`/`*var`/`*choose`/`*mom`
- reserved symbols — `*chain`, `*conj`, `*c-plain`/`*c-js`/`*c-not`, `_constrain`, `_dead-choice`, `_acc-at`, `_exn-wait`/`_exn-clear`/`_exn-held` (consumed downstream by scheduler/constraint-query/acc)

# expand-liveness.ts

A backward-pass chain-liveness optimization run between `decomposeRule` and `splitRule`: it prunes non-essential, dead chain Variables out of `(*chain ...)` fingerprint templates and removes dead `max`/`min` anchor-SSA definitions. Pruning preserves correctness because producer/consumer split halves share the same (smaller) `idTpl` objects, so structural unification still recovers the surviving chain vars; essential identity-bearing vars are always kept to avoid dedup collisions.

**Key terms:**
- `pruneChains` — backward liveness pass; drops dead chain Variables from `*chain` templates and dead `max`/`min` anchor defs
- `live` / `essential` — downstream-referenced names vs. identity-bearing names that must be retained

# eval.ts

The single-rule evaluator is a CPS backtracking interpreter over the flat post-expand IR. `AssertLt` inserts a fresh moment strictly within its supplied bounds (empty windows fail the firing); `Equal` computes joins, meets and JS calls before unification.

**Key terms:**
- `evaluateRule` — public entry; runs the CPS backtracking interpreter, mutating the `Store`. Takes an optional `AccEvalCtx` for lowered acc rules; its `tupleBound` (a moment's watermark, acc.ts) makes every stored-tuple `Match` stop at that tuple index (candidate buckets are in insertion order)
- `matchCandidates` / `accRowCandidates` / `argPlan` — which candidates a `Match` / `AccMatch` scans. Each atom's *plan* is fixed on its first evaluation: the argument positions ground there (plus 0 for a `Match` whose left endpoint is). Body order is fixed, so the bound pattern is the same every time; an evaluation that finds a planned position unground just scans. A `Match` with a plan beyond the left endpoint alone probes the store's argument index (store.ts `argIndexFor`), else the (head, left end) / head bucket; an `AccMatch` probes an index over its rows array, cached per array (rows arrays are replaced each round, never mutated; arrays under 8 rows are scanned). Only which candidates are visited changes, never their order or the result
- `AccEvalCtx` / `AccRow` / `ACC_MOMENT_VAR` — what an acc rule needs from acc.ts (plans/v2-acc-relations.md §5.3): `rows(relation)` (the local rows of the relations it reads: key/value terms plus the row's moment) and `contribute(relation, terms, moment, firing)`. `evalAccMatch` unifies the pattern against `[relation, ...row.terms]` and the moment Variable against the row's moment as a backtracking choice point; `evalAccContribute` substitutes the head terms, takes the lub of the matched tuples' lefts and matched acc rows' moments (`bot` for none), joins the matched tuple ids into the firing identity, and calls `contribute`. Both throw outside an acc rule
- `evalSeq` — dispatches on atom tag and chains continuations over a binding trail (unwound on backtrack)
- `evalJsIterate` — enumerate a `#js-def` relation (plans/v2-js-relations.md): decode the resolved clause's `+`-position args, run its generator, unify each yielded array against the `-`-position arg terms as a backtracking choice point (a bound `-` arg filters). Steps the iterator manually so continuation errors (GasError) propagate unwrapped while user-body errors surface with the relation name; `JS_REL_YIELD_CAP` guards runaway generators
- acc demand and consulted-moment recording — a `Match` whose head is in `store.accRelations`, or is `_acc-at r` (`ACC_AT_HEAD`, a `not r` read's marker), demands that relation at its (bound) left endpoint (`demandAcc`: `store.accDemand`, served by acc.ts) before scanning candidates, so a read that matches nothing — or finds no rows yet — still asks for them. An acc-relation read also records the moment in `store.accConsulted` (display-only, acc-view.ts). Acc rules read through `AccMatch` and never land here
- semi-naive gen filter — a `Match`'s `delta`/`old` `MatchConstraint` filters candidates by generation
- negated reads — a `Match` with `negated` (expand.ts `decomposeAccRead`) succeeds once, binding nothing, iff no stored row unifies at its endpoints; an `AccMatch` with `negated` does the same over the local rows of a strictly lower acc stratum

# js-values.ts

The single Term ↔ JS value boundary for user-defined `#js` functions (see `plans/v2-user-js-functions.md`): `decodeTerm` lowers a ground Term to a plain JS value for a `JsCall` argument, and `encodeTerm` lifts the return value back to a raw (un-hashconsed) Term. Compounds map to arrays, symbols to strings, numeric symbols to numbers, and booleans encode to the symbols `1`/`0`.

**Key terms:**
- `decodeTerm` / `encodeTerm` — ground `Term` → JS value (expanding `Ref`s) and JS value → raw `Term`
- term↔value mapping — compound ⇄ array, non-numeric Symbol ⇄ string, numeric Symbol → number, boolean → Symbol (encode-only); a string literal decodes to its value, and a JS string encodes as a plain Symbol only when it reads back as one (`isBareSymbol`), else as a string literal

# js-rel.ts

js relations (`#js-def`, plans/v2-js-relations.md): mode selection and clause compilation. A js relation is a set of generator clauses over one name/arity, each with a mode vector (`+` = bound at call, a JS parameter; `-` = enumerated, yielded). Modes are ordered `- < +` pointwise; `resolveJsModes` — run in `expandStages` between `filtered` and the delta variants, on the post-split flat bodies — does a left-to-right binding analysis per rule and stamps each `JsIterate` with the earliest declared clause ≤ the call site's modes (a `-` clause position serves a bound argument by yield-then-filter; no clause → compile error naming the rule and modes). Post-split is what makes cross-slice bindings visible: a consumer slice's leading Match unifies the stored row's trailing idTpl, so recovered chain variables count as bound.

**Key terms:**
- `resolveJsModes` — per-rule left-to-right binding analysis (Match/Emit bind everything they mention; Equal binds one side when the other is fully bound, and always binds the lhs of a computed max/min/@js rhs) + earliest-clause selection; sets `JsIterate.defIndex`
- `compileJsRels` / `CompiledJsRel` — compile each clause's body once via the generator-function constructor with the `+` params as JS parameters; consumed by `evalJsIterate`
- `JS_REL_YIELD_CAP` — per-call yield limit (no tuple is emitted between yields, so gas can't interrupt an infinite generator)

# builtins.ts

Built-in relations every program gets without a declaration. Today: the numeric comparisons `lt` / `gt` / `le` / `ge`, defined as js relations with one `+A +B` clause each, so they inherit js-relation semantics wholesale — timeless (no anchor effect), both arguments must be bound at the call site (`resolveJsModes` reports an unbound one as the usual mode error), legal as a `!(...)` option filter, and rejected as an emit head, a `not` read, or an exception LHS. The atom succeeds, yielding once and binding nothing, iff the comparison holds on the two decoded JS numbers; a non-numeric argument (a name, a compound, a Peano nat) is a runtime error naming the relation. `parseProgram` seeds `Program.jsRels` from `builtinJsRels()` and rejects any user declaration of the same name (`#js-def`, `#js`, `#acc`) with a "built-in relation" error at the declaration's line; `renderProgram` (print-ir.ts) skips the seeded clauses via `JsRelDef.builtin`.

**Key terms:**
- `builtinJsRels` — a fresh `Map<string, JsRelDef[]>` of the seeded clauses per parse (user clauses are pushed into these arrays, so they must not be shared)
- `isBuiltinRel` — membership test used by the parser's reserved-name checks

# free-lattice.ts

`FreeLattice` represents time as a DAG. Fresh moments are clamped generators `L ∨ (u ∧ R)`. `combine` interns joins and meets by semantic equality. `le` uses memoized Whitman recursion with shortcuts for fresh bounds. See `discussions/implicit-moments.md` and `notes/free-lattice-cost.md`.

# store.ts

The v2 store holds hashconsed tuples, indexes, symbolic timestamps, pending reads and inspection state.

**Key terms:**
- `Store` / `createStore` — central state (hashcons table, tuples, head index, moment partial-order, gas, semi-naive generations, stats); factory seeds `bot`/`top`
- `intern` / `tokenOf` — hashcons wrappers; token = integer `Ref` id
- `addTuple` — interns and inserts a tuple with dedup, gas check, head bucketing, generation tracking
- `insertFreeMoment` — introduce a primitive in a complete window. `addOrder` only adapts paired bounds from the v3 display bridge.
- `latticeMax` / `latticeMin` / `leastUpperBound` — joins, meets and finite joins (including the empty join `bot`). Compound timestamps stay implicit until needed as endpoints, insertion bounds or reads.
- `ensureDisplayGraph` — project the visible order into `orderFwd` / `orderBwd` lazily for timeline and inspector views. Evaluation never traverses these edges.
- `settled` — frozen aggregate snapshots, including pending decisions.
- `resolved` — completed moments, a down-set at quiet return.
- `argIndex` / `argIndexFor` / `argKey` / `groundStored` — argument indexes: per head and set of term positions (1 = first argument; 0 stands for the left endpoint, the head being fixed per index), the head's tuple indices bucketed by the tokens at those positions, in insertion order (so a watermark bound still ends a scan). Built from the head bucket on first request, then maintained by `addTuple`. A tuple whose argument at an indexed position is not ground would unify with any probe, so it makes the index unusable and lookups fall back (stored tuples are ground in practice). `useArgIndex` (`createStore({ argIndex })`, default on; `runFixpoint` `argIndex: false` turns it off for A/B checks)
- `accRelations` / `accConsulted` — `#acc` display bookkeeping (plans/v2-acc-timeline-display.md): the declared acc relations with a static `readByRules` flag (set by `runFixpoint`: some expanded ordinary rule has a `Match` on the head), and per relation the moment tokens at which an ordinary rule's point read was attempted, matched or not (recorded by `evalMatch`). `accConsulted` is never consulted by evaluation; a non-empty `accRelations` switches on demand recording in `evalMatch`
- `accDemand` / `accPending` / `accComputed` / `accWatermark` / `demandAcc` — demand-driven `#acc` evaluation (acc.ts), per relation: per moment, the relations asked for there (an ordinary acc read, a `not r` read's `_acc-at r` read, a `_choose` row's decision point for the relations a `!(...)` reads, or a rule-initial read's `bot`, statically); the moments with a demanded relation not yet computed; per moment, the relations computed (demanded ones plus what their acc rules read); and per settled moment the watermark `tuples.length` at its settle. Rows at `m` are a pure function of the tuples below the watermark — the store is append-only and, by the creation-time invariant, whether an old tuple is alive at `m` never changes — so computing them later gives the settle-time snapshot. `demandAcc(store, tok, relation)` adds a relation at a moment (the moment is pending unless the relation is already computed there)
- `lessThan` / `lessEq` / `intervalContains` — order and containment over canonical timestamps.
- `candidatesByHead` — head-symbol-indexed tuple lookup (the match index)
- `GasError` — tuple-budget exhaustion sentinel.

# work-frontier.ts

Schedule computations, not all logical moments. See `plans/v2-work-driven-scheduler.md`.

- `runWorkRound` — after each monotone drain reconstruct pending reads (including negative markers and choice demand), exception waits and unanswered choices. Find minimal canonical times, with a fast path for siblings in the same window. Prefer shallower lower-bound chains among incomparable productive jobs to reduce changes to option ordering; this is a tie policy, not a proof of identical seeded behavior for arbitrary programs. Serve late reads from frozen snapshots, answer exceptions before taking new snapshots, and drain after any new rows. Empty folds retire even when no row is published. A blocked deadline stays pending. The outer loop still handles components, replay and RNG.
- `finishWork` — at a quiet return infer inspection state for inert timestamps outside the pending cones. Never replace a frozen pre-answer watermark. Gas-limited stores use the last quiet cut, never the unfinished sweep. `store.work` holds counters and insertion bounds; `ensureDisplayGraph` reconstructs the projected graph on first timeline/acc view rather than during evaluation. `accAt` alone needs no graph.
- `src/scratch/replay-bench.ts` — from `ts/`, `PROFILE=1 node --import tsx src/scratch/replay-bench.ts` runs seeded game prefixes, aggregate probes and microbenchmarks.

# acc-ops.ts

The `#acc` op registry (plans/v2-acc-relations.md §2.2, §5.5). Every aggregation op is a commutative monoid `(M, ⊕, e)` with two maps — η (`inject`: one contribution → monoid element, extended by folding over a *bag* of contributions) and ρ (`readout`: monoid element → zero or more value terms, the one coercion from "a value per key" to "rows of a relation"):

| stage | `@sum` | `@count` | `@min` / `@min-int` | `@last` | `@arg-min` | boolean |
|---|---|---|---|---|---|---|
| η inject | a | 1 | a | {(t, a)} | {(a, n)} | true |
| ⊕ combine | + | + | min | ∪, keep temporal maxima | ∪, keep minimal n | ∨ |
| e identity | 0 | 0 | ∞ | ∅ | ∅ | false |
| ρ readout | {s} | {n} | {v}; ∞ ↦ ∅ | distinct values | the set | true ↦ {()}; false ↦ ∅ |
| idempotent | no | no | yes | yes | yes | yes |

**Why `@last` is a monoid.** Order timestamp–value pairs by strict time alone:
`(t,v) ≺ (u,w)` iff `t < u`. Let `max(S)` discard strictly dominated pairs.
The carrier consists of finite sets `A` with `max(A) = A` (antichains).
Injection forms a singleton, `A ⊕ B = max(A ∪ B)`, and `∅` is the identity.
This is commutative and idempotent. Every discarded pair lies below a retained
maximum by finiteness, so by transitivity `max(max(A) ∪ B) = max(A ∪ B)`;
both associations thus give `max(A ∪ B ∪ C)`. Ties at one moment and
incomparable moments survive. Only ρ projects to `{v | (t,v) ∈ A}`. Neither
projection nor retimestamping that output with the group join is part of ⊕;
taking `@last` again after regrouping need not equal one flat `@last`.

**User operators.** `#js-acc name { ... }` declares a JS factory. `compileAcc`
compiles its source once (`compileJsAcc`); `foldRelation` instantiates it for
one key and round. The JS carrier is private to that fold. `inject(value,
moment, exact)` gets decoded data plus opaque, group-local handles. `before`
compares moment handles strictly; returning an exact handle from `readout`
forwards a term without JS coercion. Otherwise the usual JS term codec applies.
The adapter deduplicates readout by term token. Factory declarations may follow
uses; JS names are checked for collisions. See `data/v2/js-acc.t` and
`src/tests/v2_js_acc.test.ts`.

Single- vs multi-valued is a property of ρ, not of the op; identities without a term read out as ∅; a keyless relation's zero row is `ρ(e)`; idempotence gives a semilattice, but recursive rules must also be monotone for least-fixpoint reasoning. One term representation per op: `@min-int` reads safe integer Symbols and normalizes their spelling, `@sum` reads numeric Symbols (the `sum` aggregator), `@count`/`@min`/`@arg-min` are Peano (`z` / `(s X)`, via `natValue`); η rejects the other spelling. **Adding a native op**: (1) fill in a column of the table — if ⊕ is not commutative and associative it is a relation computed by an acc rule, not an op; pick one term representation; (2) add the entry to `ACC_OPS` — `AccOp` widens automatically and parse.ts/expand.ts read `arity` and `column`, so no parser change; `inject` throws on out-of-domain terms naming the term, `combine` keeps a canonical representative if the carrier admits several spellings, `readout` must not depend on combination order, `idempotent` must be truthful; (3) add samples to the law harness in `v2_acc.test.ts` (an entry without samples fails it); (4) add the op to the tutorial.

**Key terms:**
- `AccOpDef<M>` — `{ name, arity (0 | 1: does η take the head term?), column (rows carry a value column; false only for boolean), inject, identity, combine, readout, idempotent, internal? }`
- `ACC_OPS` / `AccOp` / `accOp` — the registry (`sum`, `count`, `min`, `min-int`, `last`, `arg-min`, and the internal `bool` that a declaration without an agg column uses), its key type, and the lookup (internal entries hidden unless asked for)
- `natValue` / `UNIT` — Peano reader (null for anything else, numeric Symbols included); the unit atom `()` an arity-0 head writes and boolean's ρ yields

# acc.ts

`#acc` relations: a snapshot per settled moment, computed where something reads it (plans/v2-acc-relations.md; timing from plans/v2-choice-components-by-moment.md). An acc relation's rows are a function of the state alive at a moment: `body / head` rules derive contributions from the stored tuples alive at `m` (interval contains `[m, m]`) and from other acc relations' rows at `m`, the declared op folds them per key (`ρ(⊕ᵢ η(cᵢ))`, generic over the acc-ops.ts registry — no op-specific code here), and the result is written as point rows `name k… v <id>` at `[m, m]` with a deterministic `(*acc name k… v m)` id. Ordinary rules read them with a point match at their anchor's left endpoint (expand.ts `decomposeAccRead`). Evaluation stratifies the acc relations over their read dependencies (edge r → s when a rule with head s has an `AccMatch` on r; Tarjan's SCCs in dependency order), evaluates each stratum's lowered rules with `evaluateRule` under an `AccEvalCtx` (the body prefixed with `Equal _acc_m m`), and iterates a recursive stratum to a fixpoint with accumulating contributions — deduplicated by (key tokens, value token, moment token, firing identity), so two `hit x 3` facts both reach `@sum` while idempotent ops are unaffected. Convergence compares both terms and moments (even a losing contribution can change a downstream `@last`). With idempotent ops and monotone recursive rules this yields a least fixpoint. The engine does not check monotonicity; `ACC_ROUND_CAP` turns divergence into an error naming the stratum and moment. A keyless relation folds its single group even when empty (the zero row); a keyed relation has no row for absent keys. Derived rows carry the join of all contribution moments for the key, including losing candidates accumulated over recursive rounds. `@last` uses individual input moments to select maxima, then returns distinct values with that same group moment. Grouping before a second `@last` can therefore differ from taking global maxima directly.

**Timing.** After exception checks and monotone quiescence, freeze a tuple watermark before resolving a decision. A subsequent read at that point still uses the pre-answer snapshot.

**Demand.** Ordinary reads, negative markers and choice queries request relations. `accClosure` includes transitive dependencies. Unread relations are not evaluated for their side effects or errors. `accAt` can inspect them afterwards without writing tuples.

**Key terms:**
- `compileAcc` — lower every acc rule (`decomposeAccRule`), resolve js modes, build the dependency graph and strata (`CompiledAcc`: `decls`, `strata` of `{ relations, rules, recursive }`). Stratified negation: a negated `AccMatch` (`not r` in a rule for `h`) must read a relation outside `h`'s SCC, else a compile error
- `computeAccAt` — the rows of every acc relation at a point `m` (`Map<relation, AccRow[]>`), stratum by stratum; an optional `bound` (the watermark) limits the stored tuples read to indices below it
- `accHandler` — `scanChoices` registers demand at decision points; `serve` computes outstanding reads from frozen watermarks and writes rows and negative-read markers.
- `accClosure` — relations plus every acc relation they read, transitively (`CompiledAcc.reads`)
- `accRowsAt` — inspection and displays: relations' rows at a settled moment from its watermark, nothing written (`FixpointResult.accAt`, memoized per moment and relation set). Optional `only` limits the work to those relations and their `accClosure`.
- `ACC_ROUND_CAP` — rounds a recursive stratum may take at one moment before the run fails

# acc-view.ts

Display-side views of `#acc` rows (plans/v2-acc-timeline-display.md). Timelines show computed point rows; the inspector can also request unread relations.

`accRuns` merges each distinct row content (the row's user terms; the trailing id names the moment and is left out) into bars. It computes the Hasse covers of the asserted moment order (`bot` included, `top` covering every moment without a successor, non-cover asserted edges dropped via `lessThan`), and per content covers the moments it holds at greedily with chains along a linear extension: a moment extends a chain whose last moment it covers, otherwise it starts a new one. A chain's bar runs from its first moment — or from the fork moment, when it branches off another bar of the same content — to where it stops: `top` itself when the chain reaches it (held to the end of a finished run; closed), otherwise the successor at which the content merges into another bar, else the first resolved successor (the value ended there; a closed edge), else the first unresolved successor (`open`: not "ended" but "not computed past here", e.g. blocked behind a choice). On a linear timeline that is one bar per stretch a value holds; on a branching one, a bar per branch. A bar over-approximates in one way: it runs through every column between its endpoints, including side-branch moments where the content does not hold — the ambiguity any episode bar has against incomparable moments.

**Key terms:**
- `accRuns` / `AccRun` — the merged bars: relation, `tupleIndex` of the row at the first moment, `lTok`/`rTok`, `open`, the `moments` held at, and `consulted` (the subset where `store.accConsulted` records a read)
- `accRelationVisible` — a per-relation override wins; otherwise a relation shows iff some ordinary rule reads it (pure intermediates start hidden)
- `isAccRow` — a point tuple of a declared acc relation
- `accSnapshot` / `AccSnapshot` — the moment inspector's data: every relation's rows at one moment, each `new` when some immediate (resolved) predecessor lacks it, plus the `gone` rows a predecessor has and this moment lacks, the `consulted` flag, and whether the moment is resolved. Each relation's `source` says where its rows come from: `run` (computed by the run here, `store.accComputed`), `inspect` (filled in by the optional `inspect` function — the fixpoint result's `accAt` — at the moment and at the predecessors diffed against; `tupleIndex` -1), or `none` (demand mode, nothing read it here). A predecessor whose rows are unknown is left out of the diff. Ignores timeline visibility

# choice-input.ts

`captureChoices(store, activeTerms, values)` produces a JSON-safe list of `ChoiceInput` bindings. Each key describes a ground term by its shared structure (not store-local tokens or Turn source). Pass the accumulated list as `runFixpoint(program, gas, tupleGas, { choices })`. `replayChoices` matches answers against the settled component’s legal options, including partial answers. Only offered values enter the store. A stale value for a live choice is an error; unmatched handles do not create facts.

The editor groups a user click with subsequent rolls. Undo removes that group; reset starts over. History is stored separately per tab and program, not sent to the source file. Running edited text clears it. From `ts/`, `node --import tsx src/replay-choices.ts data/v2/ttt.t '(cell z z)' > answers.json` captures a move; `npm run v2 -- --choices answers.json data/v2/ttt.t` replays it.

# fixpoint.ts

The evaluation driver alternates semi-naive rule sweeps to quiescence with `runWorkRound`. New tuples restart the inner loop. At a blocked frontier, compute choice components, handle dead choices, replay answers and roll RNG components. No pending work means completion, subject to final constraint placement checks.

**Key terms:**
- `startSession(program, gas, tupleGas, options)` — live v2 execution (`plans/v2-resumption.md`). `answer(revision, inputs)` checks the offered user slots of one component before installing the next delta. Iterations, tuple budget, RNG, once-only rules and aggregate cursor span pauses. On a runtime throw after writes discard the session. Rejected selections leave it usable.
- `V2Session.view()` — cached inspection snapshot for this revision. `inspectionCopy` copies store data and restores the lattice prototype; `copyHashcons` copies the numeric trie directly. Argument indexes rebuild lazily. Only the detached store receives `finishWork`, provenance fixups and inspection queries. Program metadata (`rules`) is shared and must be treated as immutable. As with replay, JS extensions should be deterministic and side-effect free.
- `ChoiceGroup` — ordered history starts with startup rolls, then one group per click and its following rolls. `options.history` restores recorded rolls without new external draws; seeded streams advance once per restored RNG component. `rngCommits` reports new rolls only. A caller managing its own external random stream must restore its state separately. Use `src/scratch/session-bench.ts` to time computation and inspection separately.
- `runFixpoint` — expand the program, compile JS and aggregates, seed initial aggregate demand, run the loop and return `{store, iterations, status, rules, accAt}`. Gas exhaustion returns a partial store.
- `resolveExceptionProvenance` — post-fixpoint `tupleSource` fixup on every return path (including `gas`): an exception default rule re-emits a matched `_<p>_prime<k>` tuple with identical args and endpoints (only head + trailing id slot differ) but its Emit's static span is the exception's line; this pass re-attributes each tuple of a `Program.provLinks` head to the span of its structurally matching prime tuple, following links transitively for chained exceptions, keeping the tuple's own span when no match exists (emits that escaped renaming: off-arity). So `tupleSource` is not always the firing Emit's span (plans/v2-exception-default-provenance.md)
- delta-safe skip — skips rules with empty deltas via `deltaSafeSkip`/`deltaHead`/`prevHeads`
- run-once rules — `runFixpoint` marks a rule whose body reads nothing from the store (`readsNothing`: no match of any kind, no `≤` or `max`/`min` — those consult the growing moment order — only term / js `=`, emits, order assertions, js relations) `Rule.runOnce`; `innerLoop` evaluates each such rule once per run (`ranOnce`) instead of every sweep.

# scheduler.ts

Decision and exception operations used by `work-frontier.ts` and `fixpoint.ts`.

**Choice inputs.** `choiceMoment` selects the `_choose` row's right endpoint for named decisions and its left for legacy point asks. Blocking, acc demand, option enumeration and `is` all use this same point. `is T V` runs from that point to `top`; use `>name … T` to read it after a named decision.

**Key terms:**
- `installIs` — commit an offered binding from a replay or a new rng roll, using the component’s resolution moment as the start.
- `pendingExnWaits` / `answerExnWait` — answers each `_exn-wait (flag pat) id` row (expand.ts `decomposeExnCheck`) once, with `_exn-clear` when no `flag pat` tuple is alive at the row's left end and `_exn-held` otherwise.
- `collectBlockedChooses` — `_choose` rows with unresolved active terms (reading the actor column at terms[3], defaulting `you`)
- `markDeadChoice` / `resolvedChoiceTokens` / `_dead-choice` — dead-choice resolution: the fixpoint loop marks each active term of a zero-option component with a `_dead-choice <term>` row at `(bot, top)`; `resolvedChoiceTokens` treats those markers as resolutions alongside `is` rows (constraint-query's `gatherChoiceContext` reads them the same way, with no substitution value — a constrain pattern still mentioning a dead term can never match, so entangled survivors die on a later round)
- `resolveRngChoice` / `RngCommit` — auto-resolve one all-`rng` component (plans/v2-choice-actors.md): pick one option tuple uniformly at random (uniform over joint assignments) and commit every active term with `installIs` (an `is <term> <value>` row from the ask moment, with a `(*answer <term>)` trailing id); returns null on zero options
- `programSeededRandom` / `mulberry32` — program-provided rng seed: the user relation `rng-seed` with one numeric argument (`+ rng-seed 42`, asserted once at startup) yields a deterministic mulberry32 stream; distinct values or a non-numeric argument are errors, duplicates of one value are fine

# constraint-query.ts

At a blocked frontier, group unresolved slots by resolution moment. A constraint row is ready when its unresolved terms all resolve there. Connected components of these terms over ready rows are queried jointly at the settled pre-answer snapshot. Earlier decisions supply bound parameters. A named group can introduce several slots at once, or a later `^` group can add slots with the same deadline.

**Placement.** Check the actual `_constrain` registration interval against each named slot's window. The registration may end earlier; it need not remain alive at resolution. It must start before close. A legacy point slot instead requires matching its ask moment. Slots that already closed can supply parameters. No remaining target is `late`; incompatible windows or deadlines are `entangled`. No placement check creates order edges.

**Key terms:**
- `computeComponents` — main export; returns `ComponentOptions` per component (including per-active-term `actors`, from each term's owning choose row via `actorByTok`), or `empty-fringe-error` (`deferredOnly` when the term's only rows also mention a later ask), or `late-constraint-error`
- `checkConstrainPlacement` / `ConstraintPlacementError` — the placement check over every `_constrain` row, for the end of a run
- `gatherDecisions` — choice term token → opening and decision point, from every `_choose` row
- `ConstrainRow` — a parsed `_constrain (*conj …)` row (sub-atom `kind` plain/js/not): `touched` unresolved active tokens, `mentions` (every choice term, from the atom before substitution), and its decision point
- `RawComponent.moment` — the component's moment: its members' common resolution point
- `runComponent` — backtracking conjunctive query producing deduped option tuples; the component's sub-atoms are flattened into one list with `*c-js` subs scheduled after the store-backed ones and `*c-not` subs last (a component is semantically one conjunction, so order only affects mode availability and boundness — js-last maximizes boundness and makes behavior independent of store discovery order). A plain sub-atom on an `#acc` relation is an ordinary stored-tuple match (the point row at `[m, m]`) and records `m` in `store.accConsulted`; a `*c-not` sub-atom (`not r t̄`, `#acc` only) succeeds, binding nothing, iff no row alive at `m` matches
- `runJsSub` — a `#js-def` relation inside `!(...)` (plans/v2-js-rel-in-constrain.md): mirrors `evalJsIterate` under the constraint-query substitution model — clause selection is *dynamic* (a position is `+` iff its pattern term is ground under the current substitution, per `containsSlot`; earliest declared clause ≤ the call's modes wins, as in `resolveJsModes`), `+` args are decoded for the generator, yielded rows are interned and matched against `-`-position patterns; timeless, so the component moment doesn't gate it; reuses `JS_REL_YIELD_CAP`
- active vs. existential terms — `*choose`/`*id` choice slots vs. `*var` existentials; `is` rows bind resolved values
- empty-fringe error — a seed term with no ready row (an unconstrained `?`, or one constrained only jointly with a later ask)

# stats.ts

Diagnostic counters for v2 fixpoint runs: per-rule, per-head, and per-iteration statistics plus a text report formatter. Counters are cheap unconditional integer adds; only wall-clock timing is gated by `enabled`.

**Key terms:**
- `StatsTracker` — per-rule / per-head / per-iteration counters; timing gated by `enabled`
- `createTracker` / `attachRules` / `getOrCreateHead` — construction and accessors (called from store/eval/fixpoint)
- `formatReport` — assembles the text report (top rules, top heads, per-iteration table, candidate funnel)
- `SiteStats` / `siteFor` / `formatJoinReport` — per join site, collected only when `enabled` (`runFixpoint` `stats: true`; `v2-cli --join-stats` prints the report to stderr): for every body position of every evaluated rule, acc rules included (keyed by atom object, since acc rules run with `ruleIdx` -1), the `entries` reaching it; for `Match` / `AccMatch`, the candidates `scanned` → `passedGen` → `passedEnds` → `passedUnify`, the bound-argument mask at each scan and whether the left endpoint was ground. `siteSurvivors` reads the next generating atom's `entries` (or the rule's `completions`), so the report splits waste into what an argument index avoids (`scanned − passedUnify`) and what only an interval index would (`passedUnify − survivors`)
- `CostProfile` / `costEnter` / `costExit` / `formatCostReport` — self time per source rule, collected only when `store.stats.cost` is set (`runFixpoint` `profile: true`; `v2-cli --rule-profile` prints the report to stderr, each rule labelled with its source line). Frames record self time excluding child calls.

# print.ts

The surface-syntax printer for hashconsed v2 terms, producing text that `parse` can re-accept. It enforces an id-opacity invariant (ids render as opaque `*<id>` handles, never unfolded) and offers both shallow and full renderers plus two share-aware DAG dumpers that emit each `Ref` body exactly once to avoid exponential blowup.

**Key terms:**
- `renderTerm` / `renderAtom` — full surface render (re-parseable); stops at Id-backed `Ref`s
- `renderTermShallow` / `renderAtomShallow` — render that stops at any `Ref` boundary (`*<id>`); used by render-output/timeline
- `atomFingerprint` — 64-bit structural hash of a stored atom *including* its trailing id slot: identity for a tuple across re-evaluations, where hashcons tokens (allocation counters) shift. Hashes names and structure only, memoized per `Ref` on a per-`Store` `WeakMap`, so it costs one visit per distinct ref — the id bodies are DAGs whose expansion is exponential in derivation depth (a ttt atom expands to ~9.5M nodes) and must never be materialized. Used for the timeline's collapse keys
- id-opacity invariant — `Id`s always render as opaque `*<id>` handles, never unfolded
- `tokensEq` — token-level term equality via hashcons tokens
- `compressRefs` — share-aware DAG dump: each `Ref` body emitted once as `= V<i> (…)`
- `renderDebugDump` — flat hashcons + db dump (preferred ad-hoc debugging tool)
- `tupleBindings` — per-tuple binding environment decoded with no evaluator support (plans/v2-live-values-in-editor.md): zips the stored tuple's trailing `(*id rule lexPos (*chain …))` slot against the expanded rule's `Emit` template with the same `(head, rule, lexPos)`, keeping chain positions whose template term is a user `Variable` (names not `_`-prefixed). Returns `{ ruleName, bindings: [{name, term}] }` in first-occurrence order, or `undefined` for tuples without a decodable id slot; values are stored terms (render with `renderTermShallow` for `*id`)

# print-ir.ts

A DOM-free, Store-free debug renderer for the raw (un-hashconsed) IR — `Term` / `RuleAtom` / `Rule` / `Program` as produced by `parse` and the `expand` sub-stages (`print.ts` only handles hashconsed terms reached through a `Store`). Used by the `v2-cli.ts` `--stage` dumps. Output is debug-oriented (one tag-prefixed line per atom) and not guaranteed to round-trip through `parse`; it honors the same id-opacity invariant as `print.ts` (`Id`/`Ref` render as opaque handles).

**Key terms:**
- `renderTermRaw` — raw `Term` render; `Id` literals and stray `Ref`s stay opaque
- `renderRuleAtom` — one line per atom tag, showing `Match` semi-naive constraint (and `not` on a negated `Match`/`AccMatch`/sub-atom) and `Atom` marker with its flags (`,after`, `,exact`, `,not`, `,check`)
- `renderRule` / `renderProgram` — `#def`/`#js`/`#js-def` headers plus indented atom lines; `RenderOptions.lines` prefixes each atom with its source line (`Lnn`); `RenderOptions.pretty` renders rules through `prettyRule` (pretty-ir.ts)

# pretty-ir.ts

A readable alternative to `print-ir.ts` for post-expand rules (`v2-cli --pretty`). Purely presentational, not round-trippable: user variables print bare, compiler-fresh `_p_n` variables print as `pₙ` (the paired `xl`/`xr` anchor family renumbered densely), `bot`/`top` as `⊥`/`⊤`, and atom keywords are dropped (`a ≤ b`, `+ a < b`, `+ atom @ [l, r]`, `Δ atom @ [l, r]`, `x = max(a, b)`). Compiler-variable copies and identity window steps (`xl = max(⊥, x)`) are folded into their uses — only definitions fold, never checks — after which trivially-true order checks (`⊥ ≤ x`, `x ≤ ⊤`) are dropped. Fresh-id templates render as `mom@k⟨chain⟩.l` / `id@k⟨chain⟩:slot`, and a chain repeated in a rule is hoisted into a `κₙ := ⟨...⟩` alias line before its first use. Pre-expand atoms fall back to `renderRuleAtom`.

**Key terms:**
- `prettyRule` — render one rule; honors `RenderOptions.lines`

# render-output.ts

UI glue that renders a store into a DOM host as either a syntax-highlighted tuple listing (grouped by head symbol or ordered temporally) or a horizontal timeline. Tuples are rendered as HTML spans with source-line data attributes and aligned interval columns; the timeline path delegates to `timeline.ts`.

**Key terms:**
- `renderTuples` — tuple-listing renderer (grouped by head or temporally ordered) into HTML spans with source-line attributes; each row also carries `data-tl-tuple` (its store index, the same attribute the timeline stamps) so `source-link.ts` can decode live values for a clicked row
- `renderTimelineH` — horizontal timeline view (delegates to `timeline.ts`; `momentStyle` spine|edges variant, defaulting to edges). With `accControls` (web-v2; pres embeds get the bare timeline) and a program that declares acc relations, the host also gets a strip of per-relation checkboxes above the SVG (`data-acc-toggle`, checked per `accRelationVisible`) and, when `inspectKey` resolves to a moment, the **moment inspector** below it (`renderMomentInspector` over `accSnapshot`: `+` new rows, struck `−` gone rows, a `read here` badge; `data-acc-inspector-close`). Relations the run did not compute at the moment (demand mode) read "not computed here"; when `opts.accAt` is given the header offers **compute all here** (`data-acc-inspect-all`), and with `opts.inspectAll` they are filled in through it, badged `for inspection` and italic. The host owns the state and events: web-v2 keeps `accOverrides` by relation name, `inspectKey` by `momentKey`, toggled by clicking a moment dot (`data-tl-moment`), and `inspectAll`, reset whenever the inspector moves
- `momentKey` — a moment's identity across re-evaluations (`atomFingerprint` of the moment term), like `timelineCollapseKey` for episodes
- `timelineCollapseKey` / `resolveCollapsed` — collapse identity for an episode (`atomFingerprint`: token-free, so it survives edits and choice replay) and its resolution against a store into `CollapsedInterval`s
- `temporalOrder` — orders tuples by longest-path depth via `lessThan`
- `hideInternal` / `temporal` — view options (hide `_`-prefixed internal rows; temporal vs. grouped)

# timeline.ts

Renders a v2 store as a timeline visualization (SVG or ASCII): moments are laid out along a time axis using a Hasse-reduced partial order, episode (`~`) tuples become labeled bars stacked in lanes, fact (`+`) tuples become lines + labels, and `is`/`constrain` rows are pulled into a sidebar. The layout pass is orientation-agnostic and is then mapped to pixels by a projector supporting horizontal and vertical orientations plus three lane-packing strategies. A horizontal-only `MomentStyle` "edges" variant (plans/v2-timeline-edge-moments.md) gives each moment its own column, but with two-tier spacing (plans/v2-timeline-fractional-columns.md): columns are ordered by (longest-path rank, token), and per-step gaps are floored to the full step (`minColWidth`) across a rank boundary but only to a small fractional width (`minFracWidth`) between same-rank — necessarily incomparable — moments, so comparable moments stay a step apart while incomparable ones cluster tightly. It draws each moment's dot on a canonical bar edge (dashed vertical ties to other bars sharing the moment), and replaces spine arrows with orthogonal dot-to-dot cover arrows (right/up/down only, routed around bars by fewest crossings then fewest turns), suppressing pairs a bar already shows as its own endpoints.

Episodes listed in `opts.collapsed` render collapsed: episodes contained in a collapsed interval `[l, r]`, and facts whose start moment lies in `[l, r)`, are dropped before ranking (so the interior moments vanish with them), and the interval is replaced by a single narrow `name...` bar (the collapsed episode's head symbol; width floored at `COLLAPSED_BAR_W` and never sized to what it hides) that keeps the collapsed episode's tuple index for source linking. Containment is judged against the uncollapsed reachability and includes the endpoints, so co-extensive episodes (`~a, ^b` puts two bars on one interval) collapse as a unit into one stand-in and expand together. The entry's `tupleIndex` names the owning episode: it decides the stand-in's label and click target, not what is hidden. Nested collapsed intervals are subsumed by their outermost container, and collapses over the same interval are one collapse. `web-v2.ts` toggles collapse by right-clicking a bar, keyed by `timelineCollapseKey` so it survives re-evaluation.

**Key terms:**
- `renderTimeline` — builds the SVG (Hasse arrows, moment dots, episode bars, fact stubs) + sidebar; used by render-output
- merged `#acc` bars (plans/v2-acc-timeline-display.md) — acc rows are never drawn one by one: `layoutTimeline` skips them (`isAccRow`) and adds one bar per `accRuns` entry of a visible relation (`opts.accOverrides`, `accRelationVisible`), carrying `Bar.acc` (`AccBarInfo`: relation, `open`, displayed `consulted` moments, moment count). Their endpoints and read moments join the displayed moment set (read moments strictly inside a collapsed interval do not resurrect it); a bar inside a collapsed interval folds away like an episode. They are packed apart from the episodes by `packAccBand`, in a band of lanes above them — most run to `top`, so in the containment forest they would adopt every later episode — one run of lanes per relation, first free lane within it, so a key's successive values read along one lane like a track. Moment dots anchor on episode edges before acc bars. Drawn square-cornered (`tl-bar-acc`, `data-tl-acc`), an `open` bar with a dashed later edge (a `stroke-dasharray` walking the rect outline), and a read marker (`tl-acc-read`) on the bar's outer corner at each consulted moment. Moment dots get a transparent hit disc with `data-tl-moment` (the inspector's click target) and `opts.selectedMoment` draws a ring
- `layoutTimeline` — orientation-agnostic layout: ranks moments by Hasse-reduced order, classifies tuples, packs lanes. A **point bar** (a tuple stored at `[m, m]`; `#acc` rows were the original source but are now merged, see above) has no extent, so the placers' non-strict "temporally disjoint" test alone would stack all the points at one moment, and the bars starting or ending there, on one lane; `isPointBar` / `barsTouch` make a point conflict with every bar it touches (`makePlacer.fits`, and a half-rank frontier in `placeBar`), and the width pass reserves the gap after a point's rank for its label, like a fact label
- `CollapsedInterval` / `opts.collapsed` — moment-token pair plus owning `tupleIndex`, drawn as one `name...` bar hiding everything the interval contains
- `Orientation` / `LaneMode` / `MomentStyle` — horizontal|vertical axis; compact|nested|tree bar-packing; spine|edges moment placement
- `momentAnchor` / `momentTies` / `orderPairs` — edges-variant layout outputs: canonical dot per moment, dashed ties, drawn cover pairs
- `renderTimelineAscii` — headless text rendering (no DOM/canvas)
- episode (`~`) bars / fact (`+`) lines — the two tuple classes laid out; `is`/`_constrain` rows go to a sidebar
- `data-source-span` — stamped (via `spanKey`) on bar rects/labels, fact labels, and sidebar rows from `store.tupleSource`, consumed by `source-link.ts`; every `Emit.span` carries columns, and span-less tuples (acc rows, engine-installed `is` rows) stamp nothing

# editor.ts

A self-contained code-editor wrapper around a `<textarea>` that adds a line-number gutter, smart editing keybindings (indent/dedent, auto-indent on Enter, smart Home/Delete), auto-grow, a freeze (read-only) mode, an optional symbol/variable completion overlay, a line-highlight overlay + caret helpers for source ↔ output linking, and debounced autosave to a URL query param. All edits go through `execCommand("insertText")` so native undo and input events keep working.

**Key terms:**
- `Editor` — textarea wrapper adding a line-number gutter, smart-edit keybindings, auto-grow, freeze mode, autocomplete, and autosave
- `SaveBackend` — autosave target: `none` | `url-param`
- `setFrozen` — read-only mode toggle
- smart editing — indent/dedent, auto-indent on Enter, smart Home/Delete, all via `execCommand` so native undo works
- `enableAutocomplete` — opt-in flag (on for index-v2, off for pres) for the completion overlay; logic lives in `autocomplete.ts`
- caret mirror — off-screen div replicating textarea metrics to position the completion box at the cursor
- `enableContextMenu` — opt-in flag (on for index-v2, off for pres) for the right-click code-action menu (`.editor-menu`); Shift+right-click falls through to the browser menu. Its one action today is rename (logic in `rename.ts`): it acts on the caret, which the browser has already moved to the click point on the right-button mousedown; the menu swaps to a name input showing the occurrence count and `renameError`, and Enter applies every occurrence as one `execCommand` edit spanning first..last, so a single undo reverts it
- `scheduleSave` — debounced (400ms) autosave to a URL param
- `highlightLine` / `highlightRange` / `clearHighlight` / `focusLine` / `caretLine` / `caretPos` — highlight overlay (full line, or a column range mapped col → px off a hidden monospace probe) and caret helpers used by `source-link.ts`
- `syntaxHighlight` / `setMarks` / `EditorMark` — opt-in syntax highlighting (highlight.ts): a `<pre class="editor-hl">` laid exactly over the textarea, which sits above it with transparent text so only its caret and selection show; one block row per line (rows take the gutter rows' measured height — a row's own line box can be a fraction of a pixel taller, which drifts over a long file), rewritten only when its text, incoming `#js` state or marks change; `setMarks` paints column ranges behind the text (the rule browser's use marks)
- `firstLine` / `setFirstLine` / `refresh` — gutter numbering offset (a rule-browser card shows the file's line numbers for its slice); `refresh` re-measures an auto-grown editor after it was attached (its height is 0 while detached)
- `setLineNotes` / `clearLineNotes` / `LineNote` — live-value notes (plans/v2-live-values-in-editor.md): faint `X *17` name/value pairs drawn just right of each annotated line's text in an `.editor-notes` overlay (per-row `.editor-note`, positioned off the gutter row and the tab-expanded line length × char width; clipped to the text viewport; re-laid on scroll; cleared on input since line numbers go stale)

# source-link.ts

Bidirectional source-atom ↔ output linking shared by the v2 editor page (`web-v2.ts`) and presentation-mode code blocks (`pres/render.ts`); see plans/v2-source-timeline-link.md and plans/v2-atom-span-provenance.md. One linker binds one `Editor` to N output roots whose renderers stamp `data-source-span` (a `spanKey`; db rows from `render-output.ts`, timeline bars/facts/sidebar rows from `timeline.ts`). Forward: the caret sitting inside an emitting atom highlights that atom's elements across all outputs; a caret elsewhere on the line falls back to all of the line's emitting atoms (db rows scroll into view; the timeline never auto-scrolls). Reverse: hovering a linked element shows the editor's column-range overlay and lights up same-atom siblings; clicking moves the caret into that atom. `Ctrl-.` cycles through the active atom's timeline occurrences, centering each in its scroll container in turn and wrapping around.

**Key terms:**
- `attachSourceLink` — binds an `Editor` + output roots; installs delegated hover/click handlers, caret tracking, and the `Ctrl-.` binding
- `collectPositiveSpans` — emitting-atom spans indexed by line; the caret column picks the containing span
- `collectVarLines` / `lineNotesFor` — live values (plans/v2-live-values-in-editor.md): per rule name, each variable's first-occurrence `{line, col}` (walked over the pre-expand body: subs, `!(...)` sub-atoms, exceptions); on click, the target's `data-tl-tuple` is decoded with `print.ts:tupleBindings` (store + expanded rules come from `opts.getRun`) and grouped per line into `LineNote`s for `Editor.setLineNotes` — a tuple with no decodable bindings clears the notes; `update()` also clears them
- `SourceLink` — handle: `update(rules)` after each run, `setCaretLine`, `destroy`
- `collectPositiveLines` — source lines with at least one emitting atom (assert `~`/`+`/`^`, ask `?`, constrain `!`); only these get forward highlights
- `source-highlight` / `hover-highlight` / `cycle-focus` — CSS classes applied to matched output elements (hosts style them)
- cycle state — `{ line, presses }`; press N scrolls to occurrence N mod count, reset on caret-line change or `update`

# autocomplete.ts

The DOM-free core of the editor's symbol/variable completion (`editor.ts` owns the overlay box and caret geometry; this module owns the data). Given the editor text and the partial token under the cursor, it returns ranked completions: symbols come from the whole program (lexer-derived, so they survive a parse failure), variables come from the rule containing the cursor (parse required — disabled when the program doesn't parse). See plans/v2-editor-autocomplete.md.

**Key terms:**
- `suggestionsFor` — top entry: dispatch on token class (symbol vs variable) and rank
- `completions` — ranking: exact match suppresses; strict-prefix matches first, then subsequence matches; capped at 5
- `collectProgramSymbols` — all Symbol tokens in the text (via the lexer; lenient fallback if even tokenizing fails); excludes `*`-headed internal symbols
- `collectRuleVariables` — Variables of the rule whose source span contains a given line; `null` on parse failure
- `partialTokenAt` — the token whose right end is at a text offset: the maximal run of non-separator chars to the left, with a leading marker char stripped at any column (`+item x, +fo` completes `fo`); `null` when the cursor is not at a token's right edge or only a bare marker precedes it

# rename.ts

The DOM-free core of the editor's rename code action. Works lexically on the source text (not the parse), so it still runs on a broken program and every occurrence has an exact offset. Identifiers are maximal runs of non-separator chars (`( ) , . ; [ ] { } |` and whitespace) with leading marker chars stripped (`-` only when not starting a negative number); `--` comments and string literals (`lexLine`) are skipped. Top-level definitions follow the offside rule, kept open across column-0 lines inside a multi-line `[ ... ]`.

**Key terms:**
- `renameTargetAt` — the Symbol/Variable at an offset (inside it or just past it); null on punctuation, comments, a `#def` rule name, or JS code
- `renameOccurrences` — a Symbol: every whole-token use in the file (matches, emits under any marker, `!(...)`, dot chains, exceptions, and `#acc`/`#js-def`/`#js` names); in `#js`/`#js-def` blocks only the function/relation name. A Variable: its own definition (the rule's scope)
- `renameError` — refuses an empty name, one the lexer would split, one of the other kind, or one already used in the target's scope (would merge relations / capture a variable)
- `applyRename` — splice the new name into sorted, disjoint ranges

# highlight.ts

Lexical syntax highlighting for Turn source, DOM-free: a port of the Spirit Island report's `si/report/turnhl.py`, with the same token classes, so the same `--t-<cls>` palette (styles/theme.css, light and dark) styles both. Lexical so it works while the program doesn't parse; a relation head is told apart from a value only by position (after a marker, `,`, `(`, `{`, `=>`, `/`, `.`, `;` or at line start).

**Key terms:**
- `highlightLine` / `highlightLines` — one line (with an `HlState` carrying `#js` brace depth across lines) or a whole text → `HlToken`s (`cls`, `start`, `end` columns; whitespace is uncovered)
- `HlClass` — `c` comment, `d` directive, `sl` `~ ~> >`, `sa` `+ ^`, `sq` `? ?[rng] !`, `ex` `{ } =>`, `op` `/ ; .`, `p` other punctuation, `ag` `@op`, `n` number, `str` string literal, `v` variable, `b` builtin (`lt gt le ge is`), `r` relation head, `s` other symbol, `js` a `#js` / `#js-def` body

# rule-index.ts

DOM-free core of the rule browser (plans/v2-rule-browser.md): splits the source into segments, one per top-level item of the parse, as character ranges, and indexes every use of every predicate by segment and role. Segment boundaries come from the parser (`Span.line..endLine`, recorded on rules, acc rules and `#acc` / `#js` / `#js-def` declarations), so they agree with the offside rule; lexically, indented comment-only lines right after an item belong to it, and the column-0 comment lines directly above it (no blank line between) are its doc comment.

**Key terms:**
- `buildRuleIndex` — source text + `Program` → `RuleIndex` (`segs`, `uses: pred → Use[]` in source order, `segOfLine`)
- `Segment` — `kind` (`rule` / `acc-rule` / `acc-decl` / `js` / `js-def`), `name`, `line..endLine`, `code` and optional `doc` ranges; `segmentRange` is what a card shows and edits (doc + code)
- `Role` — `assert` (`~ + ^ ~>`), `match` (plain, `>p`, acc-rule bodies), `not`, `constrain` (`!(...)` sub-atoms), `intercept` (exception LHS, `Exception.leftSpan`), `acc-head` (`AccRule.headSpan`), `declare`; every use carries a column span. A relation name used as a value is not a use
- `Query` / `parseQuery` / `runQuery` / `QueryResult` — the query bar's text → a query (for now a bare predicate: `uses`) → titled groups of segments, each with the spans to mark (`Asserted by`, `Matched by`, `Intercepted by`, `Declared by`); the view renders groups only, so new query kinds need no view change

# rule-browser.ts

The left pane's Rules view (`RuleBrowser`, plans/v2-rule-browser.md): a query bar (with completion from the indexed predicates and back/forward history) over one column of result groups, each segment shown once, immediately, as an editable `Editor` card (syntax-highlighted, file line numbers, uses marked). Editing a card splices its text into the source textarea, the single source of truth (plain `value` assignment + an `input` event, so the source's native undo history does not cover card edits; each card has its own). Each card tracks its source range: a card's own edit shifts the cards after it; an edit in the source is diffed against the last text seen (common prefix/suffix) and shifts every range. After each parse (web-v2.ts parses on edit, without running) cards re-resolve to the segment at their start.

**Key terms:**
- `update` / `markStale` — after a good parse (rebuild index, re-render) / a failed one (keep cards, dim results); `update` leaves the cards alone while one has focus, and blur re-renders
- pinning — a pinned card stays visible whatever the query: in its result group while the query picks it, else in a `Pinned` group on top. Neither focusing nor pinning moves a card: a render whose layout (group titles, segments) is unchanged updates cards in place, so a focused card is never detached
- `relationAt` — the relation/symbol under an offset (highlighter classes `r`/`s`); Ctrl/Cmd-click in a card or in the source queries it
- `openInSource` — the card header's line link: back to the Source view with the caret there
- `state` / `restore` / `onState` — the query, its history and the pins (each by its segment's text) survive a reload: web-v2.ts keeps them in localStorage per file (`v2-rules:<file>`); restored pins resolve against the next index

# display-kit.ts

Tooltips and right-click menus for the entities of a game GUI (plans/v2-display-kit.md), handed to `-- display:` modules as `api.kit`. A display declares each visible entity with the store rows it was drawn from; the kit builds, on demand, a tooltip (label, notes, each row rendered with the line of the rule that emitted it, `store.tupleSource`; `#acc` rows have none) and a menu into the code: the emitting rule of each row (the Rules view on its relation with that card pinned), "Rules using p" per relation, "Show in timeline" (the rows' `data-tl-tuple` elements highlighted), and "Choose this" for an entity that stands for a choice. Shift+right-click keeps the browser menu. The kit only reads the store; actions go through `KitHost`, which web-v2.ts implements.

**Key terms:**
- `createDisplayKit` / `KitHost` — the page's hooks: `store`, `sourceLine`, `showRules(query, pinLine?)`, `showTuples`, `commit`
- `entity(el, spec)` / `EntitySpec` — `label`, `rows` (tuple indices or `KitRow`s), optional `choice` (a `ClickIntent`) and `notes`; a spec may be a function, evaluated on hover. Native SVG `<title>` children are dropped (ours replaces them); the innermost entity owns the menu
- `rows(store, head, M?)` / `KitRow` — a display's row reader that keeps provenance: `{ idx, head, terms (no head, no id slot), l, r }`, only rows alive at `M` when given. `idx` -1 is a row computed for the display (display-rows.ts), stored nowhere: shown as `(#acc)`, left out of "Show in timeline"

# scenario.ts

Scenario tests (plans/v2-editor-tests.md). A scenario is a `.t` fragment with a `-- uses: a.t b.t` header, optional `-- choose: <value>` lines, and `-- expect: <tuple>` / `-- expect-not: <tuple>` lines. It runs on its `uses` files concatenated in order, followed by the fragment, with gas 3000 / 200000. Every scenario starts a fresh game. Each `choose` line, in order, answers the next pending choice that offers that value, rendered as the editor shows it (e.g. `(cell z (s z))`). It works like a click: the parsed program re-runs with accumulated choice inputs. A test therefore names choices by value, never by choice-term or moment ids, and survives rule edits. The final run passes when it reaches `done` (no pending choice), every `expect` line equals some tuple's rendered atom (interval dropped) at any time, and no `expect-not` line does. The module reads no files: the caller passes the `uses` texts, so the editor can pass its unsaved buffer. The engine's own scenarios live in `data/v2/tests` (`ttt.t`: a row ends the game; a full board ends it), and `v2_scenario.test.ts` runs them.

**Key terms:**
- `parseScenario` / `isScenario` / `runScenario(text, files)` → `{problems, ms}`; a problem is `missing: …`, `present: …`, `status <kind>`, `choose <v>: …`, `missing file: …`, or a parse or run error
- `choiceInputs(store, components, value)` — capture the offered value for replay; shared with `replay-choices.ts`

# test-panel.ts

The editor's Tests view (plans/v2-editor-tests.md). The server lists every `.t` in its test dirs at `GET /api/v2-tests`: `data/v2/tests` always, plus each `--v2-tests <dir>` (e.g. `../si/faq/tests`). It also adds the dirs to the end of the v2 search path. After each `run()` of file F, `web-v2.ts` calls `rerun`, which re-runs every scenario whose `uses` lists F, or F itself when F is a scenario. F's text is the editor buffer, saved or not; the other `uses` files are fetched fresh from `/data/v2/`. The batch runs in a module worker (`v2-test-worker.ts`). Results stream into the Result pane's Tests view and the header chip (`tests 2/3 ✗`). A new run terminates the old worker. The Tests button and chip show only while some scenario uses the open file.

**Key terms:**
- `TestPanel.rerun(file, buffer)` — fetch, select, run; a newer call abandons an older one (generation counter)

# display-rows.ts

The display relations as of a moment (plans/v2-strings-icon-css.md), DOM-free and shared by the default display and the choice strip (web-v2.ts `renderChoices`, which labels option values with their `icon:name` at the component's moment), so both agree. A declared `#acc` relation's rows are computed at the moment through the run's `accAt` (demand mode stores them only where a rule read them, and never at `top`); a plain relation's are the stored tuples whose interval contains it.

**Key terms:**
- `DISPLAY_RELATIONS` — `icon`, `icon:name`, `icon:css`, `at`, `left:right`, `above:below`
- `displayRows(store, M, accAt)` → `RowsAt` — a relation's rows at `M` as `KitRow`s (memoized per relation; a computed acc row has `idx` -1)
- `iconNames` / `iconStyles` — `icon:name` / `icon:css` text per icon token (last writer wins); `displayText` — a string's value, else the rendered term
- `rowsAbout` — every display row whose first column is a given term (an icon's tooltip)

# default-display.ts

The bundled fallback display module (used when a program declares no `-- display:` directive). It renders an interactive icon tree from `icon T` / `icon:name` / `icon:css` / `at X L` relations (read through display-rows.ts) filtered to the selected choice-component's moment (`ctx.selectedIdx`), arranges each container's siblings per `left:right` / `above:below` constraints (via `icon-layout.ts`), and commits choices via `DisplayApi.commit` when an icon matches a slot of the selected component. An icon fitting several slots is handed to the host via `DisplayApi.setPending` and drawn dashed while `ctx.pending` names it. The choices strip itself (one row per component: rule names, each active term's variable name and its candidate values, slot picking for a pending term) is owned by the host page `web-v2.ts` (`renderChoices`), so every display module, bundled or `-- display:`, gets the same chooser; the old Info pane is gone and run errors render in the display area.

**Key terms:**
- `createDefaultDisplay` — factory for the fallback `DisplayModule` (used when no `-- display:` directive)
- `DisplayModule` / `DisplayApi` — the render interface and host callbacks (`peek`, `renderTerm`, `tokensEq`, `commit`, `addStyles`)
- icon tree — built from `icon` / `icon:name` / `at X L` rows alive at the selected component's moment, or at `top` once no choice is pending
- `icon:name I N` / `icon:css I S` — the label (a string shows its value) and inline CSS appended to the icon element's style
- kit entities — every icon is a display-kit entity (`api.kit`): tooltip with the term (when the label differs), a click hint, and its display rows (`rowsAbout`); right-click menu into the rules; a clickable icon carries its `choice`
- `ClickIntent` / `commit` — clicking an icon matching a choice slot commits `{ activeTerms, optionTuple }`; rng-labeled slots are excluded from candidate matching and singleton-row commits bind only the `you` columns (plans/v2-choice-actors.md)
- `collectConstraints` / `scopeConstraints` — read `left:right` / `above:below` rows at the moment, then keep each one only in containers where both endpoints are siblings (`ROOT_KEY` is the top-level container); the rest are counted for a warning
- `renderContainer` — one container's icons: plain wrapping row when the layout is a single cell, otherwise a `.dd-grid` with one `.dd-grid-cell` per occupied position

# icon-layout.ts

Grid packing for the default display, store-free and DOM-free so it can be tested headless. Given one container's sibling icon keys plus `left:right` / `above:below` edges, it assigns each icon a `(row, col)` by longest-path layering: column = depth in the `left:right` DAG, row = depth in the `above:below` DAG, so every surviving edge is strictly satisfied and icons pack up-and-left. The two axes are independent — a cycle drops only its own axis's edges. With no constraints everything lands in cell `(0,0)`, which the caller renders as the historical wrapping row. See plans/v2-icon-layout.md.

**Key terms:**
- `layoutIcons` — top entry: members + edges → `IconLayout` (`placements`, `rows`, `cols`, `hCycle`, `vCycle`)
- `longestPathDepths` — memoized DFS over predecessors; on a cycle reports `cycle: true` and flat depths
- `siblingEdges` — drops self-edges and edges naming non-members, so callers may pass a superset
- `isTrivialLayout` — single-cell test; the caller's signal to skip the grid entirely

### Editor drafts and server access

Run `./watch.sh 5174` from `ts/` for read-only remote files (also the default for `src/server.ts`). `--rw` (legacy watch argument `rw`) permits writes without authentication, for trusted local use only. Both modes work without exe.dev. Never forward an unauthenticated writable port to untrusted users.

Use `./watch.sh 5174 --exe-auth` behind the exe.dev proxy instead. The server checks `X-ExeDev-Email` against the Reflection owner and optional comma-separated writers on a VM comment line such as `turn-writers: alice@example.org,bob@example.org`. Reflection results are cached for 60 seconds; missing identity or lookup failures deny writes. Only trusted clients should have direct access to the loopback listener or permission to edit VM metadata.

Named files autosave to browser localStorage (`v2-draft:<filename>`), not the server. Discard draft reloads the remote file. Only writers see Save to remote. PUT requires `X-Turn-Revision` from the file GET (`new` for missing files); a conflict requires confirmation before retrying. Playground links still store edits in the URL.
