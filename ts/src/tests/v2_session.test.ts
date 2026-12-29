// Resumption equivalence and isolation (plans/v2-resumption.md).
import assert from "node:assert/strict";
import {
  startSession, type V2Session, type ChoiceGroup, captureChoices,
  runFixpoint, type ChoiceInput, type FixpointResult,
} from "../v2/fixpoint.js";
import { parse } from "../v2/parse.js";
import { ensureDisplayGraph, intern, tokenOf } from "../v2/store.js";
import { accSnapshot } from "../v2/acc-view.js";
import { DEFAULT_OPTS, layoutTimeline } from "../v2/timeline.js";

function program(src: string) {
  const p = parse(src);
  if ("message" in p) throw new Error(p.message);
  return p;
}
function menu({ status }: FixpointResult) {
  assert.equal(status.kind, "active-choices");
  return status.components;
}
function option(view: FixpointResult, component = 0, row = 0) {
  const c = menu(view)[component]!;
  return captureChoices(view.store, c.activeTerms, c.options[row]!);
}
function rolls({ store, rngCommits }: FixpointResult) {
  return rngCommits.flatMap(c => captureChoices(store, [c.activeTerm], [c.value]));
}
const startup: ChoiceGroup = { answers: [], rolls: [] };
const click = (answers: ChoiceInput[]): ChoiceGroup => ({ answers, rolls: [] });
function answer(s: V2Session, selection: ChoiceInput[]) {
  const revision = s.revision;
  s.answer(revision, selection);
  assert.equal(s.revision, revision + 1);
}
// Compare ordered tuples *with* IDs, not just rendered sets. Include the
// scheduler's last quiet cut even for a partial (out of fuel) view.
function snapshot({ iterations, status, store: s }: FixpointResult) {
  return { iterations, status, tuples: s.tuples, sources: s.tupleSource,
    resolved: s.resolved, settled: s.settled, watermarks: s.accWatermark,
    cut: s.work.cut, moments: s.momentSeq, refs: s.hash.refToAtom };
}
function inspect({ store: s, accAt }: FixpointResult) {
  assert.equal(s.work.projected, false);
  assert.equal(s.orderFwd.size, 0);
  ensureDisplayGraph(s);
  layoutTimeline(s, DEFAULT_OPTS, t => t.length);
  for (const tok of s.settled) accSnapshot(s, tok, accAt);
  // Force a view-only allocation even when the inspector hits only cached rows.
  intern(s, { tag: "Atom", atom: { terms: [{ tag: "Symbol", name: "view-only" }] } });
}

// Compare every pause with cold replay. The second session never even asks
// for a view before answering; inspection must not change allocation order.
function trace(src: string, clicks: number, terminal: string) {
  const p = program(src);
  const live = startSession(p, 500, 5000, { history: [] });
  const blind = startSession(p, 500, 5000, {});
  const choices: ChoiceInput[] = [];
  for (let i = 0; i <= clicks; i++) {
    const cold = runFixpoint(p, 500, 5000, { choices });
    const v = live.view();
    assert.deepEqual(snapshot(v), snapshot(cold));
    assert.equal(live.view().store, v.store);
    if (i === clicks) {
      assert.equal(v.status.kind, terminal);
      assert.deepEqual(snapshot(blind.view()), snapshot(cold));
      assert.throws(() => live.answer(live.revision, choices));
      return;
    }
    inspect(v);
    const selection = option(v);
    choices.push(...selection);
    answer(live, selection);
    answer(blind, selection);
  }
}
trace(`+opt a, +opt b, ~phase
phase, ?(parent X : opt X)
parent X, ?(child Y : opt Y)
parent X, >child Y, is Y V, ?(next Z : opt Z)
`, 3, "done");
trace(`+opt a, ?(pick X : opt X)
>pick X, is X V, ?(bad Z : opt Z)
>bad Z, ?(: opt Z)
`, 1, "late-constraint-error");
trace("+opt a, ?(pick X : opt X, absent X)\n", 0, "done");

// Two incomparable deadlines. Flat replay installs both answers together;
// the ordered oracle instead requires the right continuation BEFORE left's is.
{
  const p = program(`+opt a, +opt b, ~phase
phase, ?(left X : opt X)
phase, ?(right Y : opt Y)
>left X, is X V, +picked-left V
>right X, is X V, +picked-right V
`);
  const s = startSession(p, 500, 5000, {});
  const v = s.view(), first = s.revision;
  assert.equal(menu(v).length, 2);
  const left = option(v), right = option(v, 1, 1);
  assert.throws(() => s.answer(first, [...right, ...left]));
  answer(s, right);
  const middle = s.view();
  assert.deepEqual(snapshot(middle), snapshot(runFixpoint(p, 500, 5000, { choices: right })));
  assert.deepEqual(option(middle), left);
  assert.throws(() => s.answer(first, left)); // still legal, but stale
  assert.throws(() => s.answer(s.revision, right));
  assert.equal(s.revision, first + 1);
  assert.equal(s.view().store, middle.store);
  answer(s, left);
  const end = s.view();
  assert.equal(end.status.kind, "done");
  const heads = end.store.tuples.slice(v.store.tuples.length).map(t => t.atom.terms[0]);
  assert.deepEqual(heads, ["is", "picked-right", "is", "picked-left"].map(name => ({ tag: "Symbol", name })));
  const history = [startup, click(right), click(left)];
  const replay = (groups: ChoiceGroup[]) => startSession(p, 500, 5000, { history: JSON.parse(JSON.stringify(groups)) });
  assert.deepEqual(snapshot(replay(history).view()), snapshot(end));
  assert.deepEqual(snapshot(replay(history.slice(0, 2)).view()), snapshot(middle));
  assert.throws(() => replay([...history, click(left)]));
  assert.throws(() => replay([startup, click([...right, ...left])]));
}

// A new join and two chained exception defaults appear after the click.
// Projecting the old graph must neither hide the join nor pollute provenance.
{
  const p = program(`#acc seen : item
item X / seen X
+opt a, ~phase
phase, ?(pick X : opt X)
>pick X, is X V, +item a
>pick X, is X V, +item b
item a, item b, seen X, +both X
absent, {item X => }
missing, {item X => }
`);
  const s = startSession(p, 500, 5000, {});
  const old = s.view();
  assert.equal(old.accAt!(old.store.topTok), undefined);
  inspect(old);
  const previous = structuredClone(snapshot(old));
  const selection = option(old);
  answer(s, selection);
  const v = s.view();
  assert.notEqual(v.store, old.store);
  assert.deepEqual(snapshot(v), snapshot(runFixpoint(p, 500, 5000, { choices: selection })));
  inspect(v);
  assert.equal(v.accAt!(v.store.topTok)!.get("seen")!.length, 2);
  assert.deepEqual(v.store.byHead.get("item")!.map(i => v.store.tupleSource[i]?.line), [5, 6]);
  const joins = [...v.store.momentSeq.keys()].filter(tok => !v.store.work.bounds.has(tok));
  assert.equal(joins.length, 1);
  assert.equal(v.store.orderBwd.get(joins[0]!)!.size, 2);
  assert.deepEqual(snapshot(old), previous);
  assert.equal(old.accAt!(old.store.topTok, ["seen"]), undefined); // uncached delayed query
}

// Demand a previously unread relation at the decision moment. The answer
// must be absent there, but visible at the next moment and at top.
const late = program(`#acc answered : item
is _ V / answered V
+opt a, ? X, !opt X, is X V, not answered V, +before V, answered V, +after V
`);
{
  const s = startSession(late, 500, 5000, {});
  const v = s.view(), deadline = tokenOf(v.store, menu(v)[0]!.moment);
  assert.equal(v.accAt!(v.store.topTok), undefined);
  assert(v.store.settled.has(deadline) && !v.store.resolved.has(deadline));
  inspect(v);
  const choices = option(v);
  answer(s, choices);
  const end = s.view();
  assert.equal(end.store.byHead.get("before")?.length, 1);
  assert.equal(end.store.byHead.get("after")?.length, 1);
  assert.deepEqual(snapshot(end), snapshot(runFixpoint(late, 500, 5000, { choices })));
  assert.equal(end.accAt!(end.store.topTok)!.get("answered")!.length, 1);

  // Enough for either stretch alone, one short of running both.
  for (const [gas, tuples] of [[end.iterations - 1, 5000], [500, end.store.tuples.length - 1]] as const) {
    const limited = startSession(late, gas, tuples, {});
    const pick = option(limited.view());
    answer(limited, pick);
    const partial = limited.view();
    assert.equal(partial.status.kind, "gas");
    assert.deepEqual(snapshot(partial), snapshot(runFixpoint(late, gas, tuples, { choices: pick })));
    assert.throws(() => limited.answer(limited.revision, pick));
  }
}

// At a shared deadline the second click still gets its own generation.
{
  const p = program(`+opt a, +opt b, ~phase
phase, ? X, !opt X, ? Y, !opt Y
`);
  const s = startSession(p, 500, 5000, {});
  const v = s.view();
  const [x, y] = menu(v);
  assert.deepEqual(x!.moment, y!.moment);
  const a = option(v), b = option(v, 1);
  answer(s, b);
  assert.deepEqual(option(s.view()), a);
  answer(s, a);
  const restored = startSession(p, 500, 5000, { history: [startup, click(b), click(a)] });
  assert.equal(s.view().status.kind, "done");
  assert.deepEqual(snapshot(restored.view()), snapshot(s.view()));
  assert(s.view().iterations > runFixpoint(p, 500, 5000, { choices: [...b, ...a] }).iterations);
}

// Individually valid slots from different rows do not constitute a choice.
// Reject before writing anything or drawing the automatic remainder.
{
  const p = program(`+triple a b c, +triple d e f, +turn
turn, ? X Y, ?[rng] Z, !triple X Y Z
`);
  let calls = 0;
  const s = startSession(p, 500, 5000, { random: () => { calls++; return 0; } });
  const v = s.view(), revision = s.revision;
  const row = option(v), other = option(v, 0, 1);
  assert.deepEqual(menu(v)[0]!.actors, ["you", "you", "rng"]);
  for (const bad of [[], row, [row[2]!], [row[0]!, row[0]!], [row[0]!, other[1]!],
    [{ ...row[0]!, value: "s:unknown" }], [{ ...row[0]!, activeTerm: "s:unknown" }]]) {
    assert.throws(() => s.answer(revision, bad));
    assert.equal(s.revision, revision);
    assert.equal(s.view().store, v.store);
    assert.equal(calls, 0);
  }
  const choices = row.slice(0, 2);
  answer(s, choices);
  assert.equal(calls, 1);
  assert.deepEqual(rolls(s.view()), [row[2]]);
  assert.deepEqual(snapshot(s.view()), snapshot(runFixpoint(p, 500, 5000, { choices, random: () => 0 })));

  const broken = startSession(p, 500, 5000, { random: () => { throw new Error("failed draw"); } });
  assert.throws(() => broken.answer(broken.revision, choices), /failed draw/);
  assert.throws(() => broken.view());
  assert.throws(() => broken.answer(broken.revision, choices));
}

// Seed 1 makes draw 2 select a different option from either draw 1 or 3:
// the initial joint roll advances the stream once, not once per binding.
{
  const p = program(`~game
  +pair a b, +pair c d, +cell a, +cell b, +cell c, +rng-seed 1
  (~t1); (~t2); (~t3)
t1, ?[rng] A B, !pair A B
t2, ? X, !cell X
t3, ?[rng] C, !cell C
`);
  const s = startSession(p, 500, 5000, {});
  const first = s.view(), answers = option(first);
  const initial = { answers: [], rolls: rolls(first) };
  assert.equal(initial.rolls.length, 2);
  answer(s, answers);
  const end = s.view(), last = { answers, rolls: rolls(end) };
  assert.equal(last.rolls.length, 1);
  const cold = runFixpoint(p, 500, 5000, { choices: answers });
  assert.deepEqual([...initial.rolls, ...last.rolls], rolls(cold));
  assert.deepEqual(snapshot(end), snapshot(cold));
  const resumed = startSession(p, 500, 5000, { history: [initial] });
  assert.deepEqual(rolls(resumed.view()), []);
  answer(resumed, answers);
  assert.deepEqual(rolls(resumed.view()), last.rolls);

  let calls = 0;
  const random = () => { calls++; return 0; };
  const restore = (history: ChoiceGroup[]) => startSession(p, 500, 5000, { history, random });
  const full = restore([initial, last]);
  assert.deepEqual(snapshot(full.view()), snapshot(end));
  assert.deepEqual(rolls(full.view()), []);
  assert.throws(() => restore([last]));
  assert.throws(() => restore([startup]));
  assert.throws(() => restore([{ answers: [], rolls: initial.rolls.slice(1) }]));
  assert.throws(() => restore([initial, click(answers)]));
  assert.throws(() => restore([{ answers: [], rolls: rolls(cold) }, click(answers)]));
  assert.equal(calls, 0, "history must never consult external randomness");
  const fresh = restore([]);
  assert.equal(rolls(fresh.view()).length, 2);
  answer(fresh, option(fresh.view()));
  assert.equal(rolls(fresh.view()).length, 1);
  assert.equal(calls, 2);
}
console.log("PASS: v2 sessions, inspection isolation, ordered replay, gas and RNG");
