# Free-lattice timestamps: size and comparison cost

In [v2's free-lattice mode](../ts/src/v2/free-lattice.ts), nesting an episode
inside `[L, R]` constructs the left endpoint first, then the right:

    l = L ∨ (u ∧ R)
    r = l ∨ (v ∧ R)

Each generator is fresh. Expanding these as trees duplicates the parent
bounds: endpoint sizes `(a, b)` become `(a+b, a+2b)` plus constants, growing
by a factor approaching `(3+√5)/2` per level. The DAG shares those bounds.
Each endpoint adds three nodes, so a pure chain of depth d uses **6d + 2**
nodes including bottom and top. Intersections can pull in other branches;
nesting depth alone doesn't bound their size.

For a fresh x in `(L, R)` and any y constructed before x:

    x ≤ y  iff  R ≤ y
    y ≤ x  iff  y ≤ L

So comparison along a pure nesting chain follows one bound of the newer
endpoint at each step, without branching: **O(d)**. Strict comparison uses
`a ≤ b && !(b ≤ a)`. For arbitrary expression DAGs of sizes m and n,
Whitman's recursion has at most **mn distinct node pairs**. That's not a
runtime guarantee for v2: it memoizes branching comparisons but can retrace
fresh-bound chains.

## When we return to v3

The designer's preferred direction is **static analysis to eliminate runtime
comparisons altogether** where the compiler can prove the order. For example,
a child constructed inside a known parent needs no dynamic containment test
against that parent. Measure which comparisons survive on Spirit Island
before considering shortcuts such as binary lifting or caching bound walks.
