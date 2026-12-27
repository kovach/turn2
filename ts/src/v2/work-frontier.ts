// Demand-mode scheduler for symbolic time. See plans/v2-work-driven-scheduler.md.
// Only barriers enter the frontier. A timestamp by itself never runs a handler.
import type { accHandler } from "./acc.js";
import type { BlockedChoose } from "./types.js";
import { answerExnWait, collectBlockedChooses, pendingExnWaits } from "./scheduler.js";
import { tokenOf, type Store } from "./store.js";

// Keep exactly the minima of the prefix processed so far. The free-lattice
// interner has already coalesced equal keys. Creation order is not time order.
function minima(store: Store, pending: Set<number>): number[] {
  const work = store.work, order = store.free;
  // A batch of distinct generators clamped into one window is an antichain:
  // substituting either bound separates each pair. Common for sibling reads.
  if (!pending.size) return [];
  const first = work.bounds.get(pending.values().next().value!);
  if (first && pending.size > 1 && [...pending].every(p => {
    const b = work.bounds.get(p);
    return b && tokenOf(store, b[0]) === tokenOf(store, first[0]) && tokenOf(store, b[1]) === tokenOf(store, first[1]);
  })) {
    work.maxPending = Math.max(work.maxPending, pending.size);
    work.maxWidth = Math.max(work.maxWidth, pending.size);
    return [...pending].sort((a, b) => store.momentSeq.get(a)! - store.momentSeq.get(b)!);
  }
  const front: number[] = [];
  outer: for (const p of pending) {
    for (const f of front) {
      work.comparisons++;
      if (order.le(f, p)) continue outer;
    }
    let n = 0;
    for (const f of front) {
      work.comparisons++;
      if (!order.le(p, f)) front[n++] = f;
    }
    front.length = n;
    front.push(p);
  }
  work.maxPending = Math.max(work.maxPending, pending.size);
  work.maxWidth = Math.max(work.maxWidth, front.length);
  return front.sort((a, b) => (store.momentSeq.get(a) ?? -1) - (store.momentSeq.get(b) ?? -1));
}

// Tie policy for incomparable productive jobs. Batching causally shallow and
// deep reads into one delta can reverse their rule firing order (and hence
// option order for a later seeded roll). Prefer shorter lower-bound chains,
// keeping siblings together. This is a priority, NOT an order test: all
// candidates are already minimal. We never postpone surfacing one blocked
// choice in favor of another, or use depth to infer temporal dependencies.
function nextWave(store: Store, front: number[], waits: Set<number>): number[] {
  if (front.length < 2) return front;
  const productive = front.filter(t => waits.has(t) || store.accPending.has(t));
  if (productive.length < 2) return front;
  const depths = new Map<number, number>();
  let min = Infinity;
  for (const t of productive) {
    let x = t;
    const path: number[] = [];
    while (!depths.has(x)) {
      const bounds = store.work.bounds.get(x);
      if (!bounds) break;
      path.push(x);
      x = tokenOf(store, bounds[0]);
    }
    let d = depths.get(x) ?? 0;
    while (path.length) depths.set(path.pop()!, ++d);
    depths.set(t, d);
    min = Math.min(min, d);
  }
  return front.filter(t => !depths.has(t) || depths.get(t) === min);
}

type WorkRound =
  | { kind: "progress" }
  | { kind: "exhausted" }
  | { kind: "blocked"; choices: BlockedChoose[]; seeds: BlockedChoose[] };

// Called only after a full monotone drain. New rows always return to the
// existing delta loop before we can release a successor or publish a menu.
export function runWorkRound(store: Store, acc: ReturnType<typeof accHandler>): WorkRound {
  const work = store.work;
  work.scans++;
  acc.scanChoices(store);
  // Serve late reads first: their readers can still affect exception checks
  // and new snapshots, but cannot change an existing watermark.
  let progress = false;
  for (const tok of store.accPending) {
    if (store.settled.has(tok) && acc.serve(store, tok)) progress = true;
  }
  if (progress) return { kind: "progress" };

  const choices = collectBlockedChooses(store);
  const choiceKeys = new Set(choices.map(c => tokenOf(store, c.moment)));
  const waits = pendingExnWaits(store);
  const waitKeys = new Set(waits.map(w => tokenOf(store, w.l)));
  const pending = new Set([...store.accPending, ...choiceKeys, ...waitKeys]);

  const cut = work.cut = { moments: store.momentTerms.size, tuples: store.tuples.length, pending: [] as number[] };
  while (pending.size) {
    work.rounds++;
    const eligible = minima(store, pending);
    cut.pending = eligible;
    const front = nextWave(store, eligible, waitKeys);
    const ready = new Set(front);
    for (const w of waits) {
      if (!ready.has(tokenOf(store, w.l))) continue;
      if (!answerExnWait(store, w)) throw new Error("unanswerable exception wait");
      progress = true;
    }
    if (progress) return { kind: "progress" };
    for (const tok of front) {
      if (!store.settled.has(tok)) {
        store.settled.add(tok);
        store.accWatermark.set(tok, store.tuples.length);
        if (store.accPending.has(tok) && acc.serve(store, tok)) progress = true;
      }
      if (!choiceKeys.has(tok)) pending.delete(tok); // even a zero-row read completes
    }
    if (progress) return { kind: "progress" };
    if (front.length === eligible.length && front.every(t => choiceKeys.has(t))) {
      const seeds = choices.filter(c => ready.has(tokenOf(store, c.moment)));
      return { kind: "blocked", choices, seeds };
    }
    // Empty folds need no rule sweep. Reconsider minima with the remaining
    // choices still blocking their successors, including any at top.
  }
  cut.pending = [];
  return { kind: "exhausted" };
}

// Populate the public inspection state once, not during scheduling. At a
// quiet stop only the cones above unfinished barriers are incomplete. An
// inert point has no same-time answers; the final prefix suffices there.
export function finishWork(store: Store): void {
  const cut = store.work.cut;
  if (!cut) return; // gas before the first drain
  let n = 0;
  for (const tok of store.momentTerms.keys()) {
    if (++n > cut.moments) break;
    if (cut.pending.some(t => store.free.le(t, tok))) continue;
    store.resolved.add(tok);
    if (!store.settled.has(tok)) {
      store.settled.add(tok);
      store.accWatermark.set(tok, cut.tuples);
    }
  }
}
