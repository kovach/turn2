// Free bounded lattice for Turn time (discussions/implicit-moments.md).
// Node indices are private to this DAG; tokens are the evaluator's existing
// hashcons IDs. The order oracle never consults the scheduler's graph.
import type { Term } from "./term.js";

type Op = "bot" | "top" | "variable" | "max" | "min";
interface Node {
  op: Op;
  a: number;
  b: number;
  // 32 evaluations into the two-element lattice in parallel. Distinct
  // signatures rule out equality; collisions ALWAYS require an exact test.
  bits: number;
  // On a clamp root, the existing bounds (both older than its variable).
  bounds?: [number, number];
}

export class FreeLattice {
  readonly terms = new Map<number, Term>();
  private nodes: Node[] = [];
  private roots = new Map<number, number>();
  private buckets = new Map<number, number[]>();
  private memo = new Map<number, Map<number, boolean>>();
  private ops = new Map<string, number>();

  constructor(bot: number, top: number) {
    this.register(bot, this.node("bot", -1, -1, 0));
    this.register(top, this.node("top", -1, -1, -1));
  }

  private node(op: Op, a: number, b: number, bits: number): number {
    return this.nodes.push({ op, a, b, bits }) - 1;
  }

  private register(tok: number, id: number): void {
    this.roots.set(tok, id);
    const bits = this.nodes[id]!.bits;
    let bucket = this.buckets.get(bits);
    if (!bucket) this.buckets.set(bits, bucket = []);
    bucket.push(tok);
  }

  private root(tok: number): number {
    const id = this.roots.get(tok);
    if (id === undefined) throw new Error(`unknown free moment ${tok}`);
    return id;
  }

  // x = L ∨ (u ∧ R). Re-running the same firing must reuse its generator.
  fresh(tok: number, lower: number, upper: number): void {
    const l = this.root(lower), r = this.root(upper);
    const old = this.roots.get(tok);
    if (old !== undefined) {
      const bounds = this.nodes[old]!.bounds;
      if (bounds?.[0] !== l || bounds[1] !== r) throw new Error("inconsistent fresh moment bounds");
      return;
    }
    if (!this.compare(l, r) || this.compare(r, l)) throw new Error("empty fresh moment window");
    const bits = Math.imul(tok, 0x9e3779b1);
    const u = this.node("variable", -1, -1, bits);
    const m = this.node("min", u, r, bits & this.nodes[r]!.bits);
    const x = this.node("max", l, m, this.nodes[l]!.bits | this.nodes[m]!.bits);
    this.nodes[x]!.bounds = [l, r];
    this.register(tok, x);
  }

  // Return a semantic representative, not just a syntactically shared ID.
  combine(op: "max" | "min", x: number, y: number, allocate: () => number): number {
    if (x === y) return x;
    const key = x < y ? `${op}:${x}:${y}` : `${op}:${y}:${x}`;
    const old = this.ops.get(key);
    if (old !== undefined) return old;
    const a = this.root(x), b = this.root(y);
    let result: number;
    if (this.compare(a,b)) result = op === "max" ? y : x;
    else if (this.compare(b,a)) result = op === "max" ? x : y;
    else {
      const l = this.nodes[a]!.bits, r = this.nodes[b]!.bits;
      const bits = op === "max" ? l | r : l & r;
      const id = this.node(op, a, b, bits);
      const equal = this.buckets.get(bits)?.find(t => {
        const other = this.root(t);
        return this.compare(id, other) && this.compare(other, id);
      });
      result = equal ?? allocate();
      if (equal === undefined) this.register(result, id);
    }
    this.ops.set(key, result);
    return result;
  }

  le(x: number, y: number): boolean { return this.compare(this.root(x), this.root(y)); }

  // Whitman recursion. Follow chains of fresh insertions iteratively: when
  // the other side predates u, substitute top (left) or bottom (right).
  private compare(x: number, y: number): boolean {
    for (;;) {
      if (x === y || x === 0 || y === 1) return true;
      const a = this.nodes[x]!, b = this.nodes[y]!;
      if ((a.bits & ~b.bits) !== 0) return false;
      if (a.bounds && y < x - 2) { x = a.bounds[1]; continue; }
      if (b.bounds && x < y - 2) { y = b.bounds[0]; continue; }
      const cached = this.memo.get(x)?.get(y);
      if (cached !== undefined) return cached;
      const result = a.op === "max" ? this.compare(a.a, y) && this.compare(a.b, y)
        : b.op === "min" ? this.compare(x, b.a) && this.compare(x, b.b)
        : (a.op === "min" && (this.compare(a.a, y) || this.compare(a.b, y)))
          || (b.op === "max" && (this.compare(x, b.a) || this.compare(x, b.b)));
      let row = this.memo.get(x);
      if (!row) this.memo.set(x, row = new Map());
      row.set(y, result);
      return result;
    }
  }
}
