// Answers cross run boundaries, but hashcons tokens are local to a store.
// Use structural keys for matching, never as terms to inject into a program.
// A fresh object's history is a DAG: expanding it as a tree can be exponential.
import { refTagOf } from "./hashcons.js";
import { intern, type Store } from "./store.js";
import type { Term } from "./term.js";
import type { Actor, ComponentOptions } from "./types.js";

export interface ChoiceInput {
  activeTerm: string;
  value: string;
}

// Number nodes by first visit in this term, independent of allocation order.
// Children are symbol names or indices; keep opaque IDs distinct from data.
function key(store: Store, root: Term): string {
  const nodes: (string | number)[][] = [];
  const seen = new Map<number, number>();
  function visit(t: Term): string | number {
    if (t.tag === "Symbol") return t.name;
    if (t.tag !== "Ref") throw new Error("choice inputs must be ground");
    const known = seen.get(t.id);
    if (known !== undefined) return known;
    const index = nodes.length;
    seen.set(t.id, index);
    const node: (string | number)[] = [refTagOf(store.hash, t.id)];
    nodes.push(node);
    for (const child of store.hash.refToAtom.get(t.id)!.terms) node.push(visit(child));
    return index;
  }
  const first = visit(intern(store, root));
  return typeof first === "string" ? `s:${first}` : JSON.stringify(nodes);
}

export function captureChoices(store: Store, activeTerms: readonly Term[], values: readonly Term[]): ChoiceInput[] {
  if (activeTerms.length !== values.length) throw new Error("choice input arity mismatch");
  return activeTerms.map((t, i) => ({ activeTerm: key(store, t), value: key(store, values[i]!) }));
}

export function choiceMap(inputs: readonly ChoiceInput[]): Map<string, string> {
  const saved = new Map<string, string>();
  for (const input of inputs) {
    if (typeof input?.activeTerm !== "string" || typeof input.value !== "string") throw new Error("invalid choice input");
    if (saved.has(input.activeTerm)) throw new Error("duplicate choice input");
    saved.set(input.activeTerm, input.value);
  }
  return saved;
}

// Accept partial answers, but all supplied slots must fit the same legal row.
// Unreachable choices and stale values cannot manufacture `is` facts.
export function replayChoices(store: Store, comp: ComponentOptions, saved: Map<string, string>, actor: Actor): { activeTerm: Term; value: Term }[] {
  const keys = comp.activeTerms.map(t => key(store, t));
  const slots = keys.flatMap((k, i) => comp.actors[i] === actor && saved.has(k) ? [i] : []);
  if (!slots.length) return [];
  const row = comp.options.find(o => slots.every(i => key(store, o[i]!) === saved.get(keys[i]!)));
  if (!row) throw new Error("saved choice no longer matches the available options");
  for (const i of slots) saved.delete(keys[i]!);
  return slots.map(i => ({ activeTerm: comp.activeTerms[i]!, value: row[i]! }));
}
