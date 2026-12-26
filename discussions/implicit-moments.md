# Implicit moments: a complete order test and a sparse scheduler

For Turn v2 at `5334fe7`. Proposal, not a description of what the engine already guarantees. Companion experiment: `node ts/src/scratch/lattice-implicit.mjs` from the repo root.

## What we want to be complete for

Take the least order forced by bounded lattice laws and by Turn's fresh insertions. A firing may construct joins and meets of existing expressions, and may introduce a fresh x between already constructed L < R. No later assertion may further constrain x relative to other old moments. An episode uses two insertions: l in (L,R), then r in (l,R). A persistent fact still gets its start inside (L,R), even though its lifetime ends at top. A caret and a co-resolving choice reuse R. Aliases reuse both ends. Strict comparison is ≤ without reverse ≤ in this least order. This is not a claim about all real-line realizations.

Use actual nonempty intersections: check `join(starts) < meet(ends)` before inserting. A sequence must check that the resumed window has positive width too. Timestamp a folded contribution by the symbolic join of its causes, not the first currently represented common successor. Give an empty join the value bottom. Treat equivalent expressions as the same moment for all scheduling, choice grouping, snapshot and identity operations.

This specifies an alternative to accidental graph-dependent behavior, not a proof of equivalence to today's implementation.

## The order theorem

Use a free lattice with bottom and top. Every fresh insertion gets its own otherwise unused variable u. Translate the inserted moment by

    x := L ∨ (u ∧ R).

Keep the expression as a DAG with pointers to the old bounds. No expansion into a tree. This looks asymmetric but costs only three nodes.

**Claim.** For any two expressions built by these operations, the translation forces precisely the inequalities of the bounded presentation.

* Soundness: every assignment of the free variables respects L ≤ x ≤ R, since L ≤ R. Hence any inequality implied by the presentation holds after substitution.
* Completeness: given any lattice realization of the presentation, set each u to the realized value of its own x. Induct in construction order. `L ∨ (x ∧ R) = x` because x is in the interval. Thus every counterexample to an inequality in the presentation is a counterexample to the translated inequality.
* Strictness: in the free lattice, if x ≤ L, substituting top for u implies R ≤ L. If R ≤ x, substituting bottom implies R ≤ L. Both are impossible. This is simultaneous for all insertions because later variables do not occur in earlier terms. In fact x cannot equal any old term, by the same two substitutions. Consequently the free model itself satisfies every strict insertion; restricting realizations to strict insertions loses no counterexamples. Old comparisons never need invalidation.

This reduction uses the single-window insertion discipline. An operation imposing a new inequality between two old moments is outside the proof. In particular, the dual-looking expression `(L ∨ u) ∧ R` also works as a uniform encoding but one must not assume the two expressions equal for the same u.

**Decision method.** Use Whitman's free lattice order test, not expansion into normal forms. Check identity, left bottom and right top first. A join on the left must have both arms ≤ the right. A meet on the right requires the left ≤ both arms. Otherwise, succeed if some left meet arm is ≤ the right or the left is ≤ some right join arm; fail if none applies. Bounds can equivalently be simplified out first. Use both directions for equality. Reference: Freese, Ježek & Nation, *Free Lattices*, Thm 1.11; Freese, [Free Lattice Algorithms](https://math.hawaii.edu/~ralph/Preprints/freelatalgorithms.pdf), §1.

Every recursive call decreases the sum of the argument heights. For N binary DAG nodes across the run there are at most N² directed pairs; each miss examines at most four smaller pairs. With a permanent pair cache and constant-time table access the cost is O(N² + Q) time for Q external comparisons and O(N²) space, allocating only visited pairs with a sparse map (expected constant access). For deep DAGs use an explicit stack. Do not flatten into all generators. Syntactic hash consing alone is not semantic equality; use two comparisons, e.g. against representatives that actually carry work.

### Independent check

The companion script generates 500 deterministic histories of 40 terms including bounds, strict insertions, joins and meets. It compares every directed pair to an independent saturation of the original presentation: transitivity, bound edges, and the two universal properties, without substitution. All 800,000 comparisons agreed. This checks the order algorithm, not a running scheduler.

Why is saturation a useful reference? Quotient mutually reachable nodes. The resulting finite poset has each declared join and meet by the closure rules. Embed it into the lattice of sets of the form `lower(upper(S))`, ordered by inclusion, mapping p to its principal down-set. The map reflects order, intersections preserve existing meets, and closing the union preserves existing joins. Thus a missing inequality has a countermodel, not just a failed search.

## The scheduling theorem

A **job** is a barrier requiring a complete input snapshot: a demanded aggregate read, a decision deadline, or a prospective intervention check. A time used as a timestamp or a lower or upper bound is not itself a job. Compare with a reference evaluator that also visits all the inert joins of a finite frontier. Such joins perform no observable operation (even if a display asks to inspect them). No rule fires merely because a timestamp exists.

Conditions for a finite stretch of execution:

1. Drain monotone rules to closure before scheduling, including registering the next barrier of every enabled continuation. A future firing cannot depend on an unregistered external input: pending choices count as jobs even if they cannot yet run. Every new job after closure has a causal chain back to a pending job.
2. A continuation of a job at t may register work only at u ≥ t, including constraints by their decision deadlines. Causal provenance must survive rule splitting and aliases. A delayed input cannot be relabeled as an earlier fact. Static setup is drained initially.
3. Separate same-time stages: freeze the pre-answer snapshot, serve reads and their monotone closure, then close the decision batch and publish its answers. Never allow a later stage to change an earlier stage's inputs. A chained same-time ask must be a new batch over the same frozen input, or be forbidden. Reject retroactive constraints. Include any needed exception phases explicitly. Require finite local closure.
4. Incomparable work must commute or use the same specified tie policy. For example, sequential RNG draws, UI ordering, global gas counters and host effects do not automatically commute. Preserve v2's preference for draining unblocked work before surfacing choices. Compare completed results for fixed choices and per-decision randomness, not internal tuple IDs or engine step counts.

**Algorithm.** Drain, then take a minimal pending time, grouping by semantic equality. Run the appropriate local stage, drain again, and reconsider the frontier. A blocked job remains pending and prevents strict successors from advancing. Do not freeze an entire frontier's later stages blindly. A snapshot below the current work can be queried symbolically, but an inspection must not itself enable rules.

**Proof.** At quiescence let P denote pending times. Every still undiscovered job u has a pending ancestor p ≤ u by (1) and (2): follow its first not-yet-executed dependency. If t is minimal in P, an undiscovered u < t would give p ≤ u < t, a contradiction. Equal-time dependencies are exactly the local problem in (3). Hence the next snapshot has complete inputs. Conversely every nonminimal pending job has an unfinished predecessor. Erasing inert visits from the reference leaves precisely the same eligible jobs: an inert predecessor can be discharged without effect once its pending predecessors are discharged. Induct over executed stages, using (4) for ties. This proves safety and completeness up to termination or a blocked frontier, not termination of arbitrary Turn programs. We need never traverse an infinite set of irrelevant expressions.

The implicit **strict-past readiness** predicate for any logical moment m is `no p in P with p < m`. That is not equivalent to saying a decision at m has already been resolved. In particular the resolved region is not generally join-closed: a and b can be done while a choice at a ∨ b is waiting. An earlier pending c < a ∨ b can also be incomparable to both operands.

**Cost.** For B job registrations (count stages separately), maintain counts of strictly earlier pending jobs. Compare each new job with all active jobs and update counts on removal. Equal-time jobs share a bucket. Each pair meets only a constant number of times; even a linear scan for the next zero count suffices. O(B²) external order requests and O(B) scheduling metadata if comparisons are rechecked on removal. Thus O(N² + B² + Qother) time for order and scheduling, excluding application work. No powerset factor. If a blocked job is retried, count each actual reactivation in B, not idle polls.

This does **not** give a bound polynomial in source or primitive count alone. For n independent starts, their nonempty subset joins differ: set one variable in the symmetric difference to top and all others to bottom to separate two terms. Even a small family of rules can enumerate all subsets: carry a prefix and a bit string, branching at step i into skip or match persistent fact i, and request a distinct read for each completed string. With eager output there is no way around 2ⁿ outputs. Nor is O(N²) necessarily cheap: if the matching algorithm constructs Θ(n²) transient terms, the pair bound is still quartic. Allocate on demand, compare only needed pairs, exploit one-sided `join ≤ x` and `x ≤ meet` tests, and benchmark before replacing the engine.

## What to change in Turn

* **Keep the interval language.** The bounded-variable reduction preserves every order test in the proposed lattice model, including mixed meets, `;`, and inherited deadlines. The tractable restriction is on *how moments are introduced*, not how many choices can overlap. No need to require tree-structured time or distributivity. Stable identities must reflect mathematical equality; in particular compare deadlines by value, not syntax.
* **Give exceptions a forward boundary.** A proposal opens a window; interventions may arrive before its close; publish the default or replacement at/after the close. This expresses the common interception pattern but is not equivalent to observing a past default and then cancelling it. The latter conflicts with irrevocability: two histories identical through the default and differing only in a later veto require opposite past outputs. Keep speculative results private or allow rollback if that behavior is essential.
* **Simpler fragment if needed.** With only primitive lower generators and joins as observable starts, and upper bounds only tested individually, finite sets of maximal causal predecessors suffice for comparisons. One can encode a multiple-upper-bound fresh start by edges to every ceiling. But if a meet is itself observed, allocating a fresh point below both ceilings does not guarantee it is above *every* common lower bound. Restricting `;` and `^` to existing named deadlines would lose that observation. The free-lattice method avoids this tradeoff.
* **Audit before claiming equivalence.** Current v2's exception peek violates (2); `leastUpperBound` graph searches violate timestamp stability; same-time constraint generation and post-snapshot reads need (3). A debugging assertion should reject a new job before a sealed stage, not the construction of an earlier timestamp. First compare materialized and sparse runs with fixed answers and deliberate same-time tests.

Model: astra-6.3
