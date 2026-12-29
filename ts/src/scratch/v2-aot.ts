// Research harness, not an alternate interpreter. Compile an ordered dispatch
// plan before play, then drive v2's kernels from one user-to-user coroutine.
// From ts/: node --import tsx src/scratch/v2-aot.ts [file.t ...]
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parse } from '../v2/parse.js';
import { expand } from '../v2/expand.js';
import { ACC_AT_HEAD, evaluateRule, compileJsDefs } from '../v2/eval.js';
import { compileJsRels } from '../v2/js-rel.js';
import { compileAcc, accHandler } from '../v2/acc.js';
import { createStore, demandAcc, tokenOf, intern } from '../v2/store.js';
import { runWorkRound } from '../v2/work-frontier.js';
import { computeComponents, checkConstrainPlacement } from '../v2/constraint-query.js';
import { installIs, markDeadChoice, resolveRngChoice, mulberry32 } from '../v2/scheduler.js';
import { runFixpoint, captureChoices, type ChoiceInput } from '../v2/fixpoint.js';
import type { ComponentOptions, Program } from '../v2/types.js';
import type { Term } from '../v2/term.js';

const sym = (t?: Term) => t?.tag === 'Symbol' ? t.name : undefined;
function compile(p: Program) {
  const plan = expand(p), acc = compileAcc(plan);
  const markers = new Set<string>(), constrainReads = new Set<string>();
  const seeds: [Term, string][] = [];
  function scan(t: Term) {
    if (t.tag !== 'Atom' && t.tag !== 'Id') return;
    const h = sym(t.atom.terms[0]);
    if (h && plan.accDecls.has(h)) constrainReads.add(h);
    t.atom.terms.forEach(scan);
  }
  // Each variant is either boot-only, unconditionally scheduled, or
  // enabled by one delta bit. Union in source order, never by arrival order.
  const boot: number[] = [], always: number[] = [];
  const byHead = new Map<string, number[]>();
  plan.rules.forEach((r, i) => {
    for (const a of r.body) {
      if (a.tag === 'Emit' && sym(a.atom.terms[0]) === '_constrain') a.atom.terms.forEach(scan);
      if (a.tag === 'Match' && sym(a.atom.terms[0]) === ACC_AT_HEAD) markers.add(sym(a.atom.terms[1])!);
    }
    const first = r.body.find(a => a.tag === 'Match');
    const h = first && sym(first.atom.terms[0]);
    if (first && h && (h === ACC_AT_HEAD || plan.accDecls.has(h))) {
      if (first.l.tag !== 'Symbol' && first.l.tag !== 'Ref') { always.push(i); return; }
      seeds.push([first.l, h === ACC_AT_HEAD ? sym(first.atom.terms[1])! : h]);
    }
    if (r.body.every(a => a.tag === 'Emit' || a.tag === 'AssertLt' || a.tag === 'JsIterate' ||
        (a.tag === 'Equal' && a.rhs.tag !== 'Max' && a.rhs.tag !== 'Min'))) boot.push(i);
    else if (r.deltaSafeSkip && r.deltaHead) {
      if (!byHead.has(r.deltaHead)) byHead.set(r.deltaHead, []);
      byHead.get(r.deltaHead)!.push(i);
    } else always.push(i);
  });
  const order = (a: number, b: number) => a - b;
  // Emit straight-line calls for boot and each singleton delta. Only integer
  // indices enter generated source. An effect with one possible output head
  // gets a direct successor on success (including for a recursive cycle).
  type Call = (i: number) => void;
  function block(ids: number[]) {
    const writes = new Set<string | undefined>();
    for (const i of ids) for (const a of plan.rules[i]!.body)
      if (a.tag === 'Emit') writes.add(sym(a.atom.terms[0]));
    return {
      execute: new Function('call',ids.map(i => `call(${i});`).join('')) as (call: Call) => void,
      next: writes.size === 1 ? writes.values().next().value : undefined,
    };
  }
  const entry = block([...boot, ...always].sort(order));
  const single = new Map([...byHead].map(([h, ids]) => [h, block([...ids, ...always].sort(order))]));
  const fallback = block(always);
  const target = (head: string) => single.get(head) ?? fallback;
  function dispatch(heads: Set<string>) {
    if (heads.size === 1) return target(heads.values().next().value!);
    const calls = always.slice();
    for (const h of heads) for (const i of byHead.get(h) ?? []) calls.push(i);
    calls.sort(order);
    return {execute(call: Call) { for (const i of calls) call(i); }, next: undefined};
  }
  type Answer = [component: number, row: number];
  return function* play(random: () => number) {
    const s = createStore(), js = compileJsDefs(plan.jsDefs), rel = compileJsRels(plan.jsRels);
    const aggregates = accHandler(acc, js, rel, {markers, constrainReads});
    for (const h of plan.accDecls.keys()) s.accRelations.set(h, {readByRules: false});
    for (const [t,h] of seeds) demandAcc(s, tokenOf(s, intern(s,t)), h);
    s.tupleGas = 100000;
    let calls = entry, sweeps = 0, ran = 0, singletons = 0, linked = 0;
    const call = (i: number) => { ran++; evaluateRule(plan.rules[i]!,s,js,rel,i); };
    const metrics = () => ({variants: plan.rules.length, sweeps, ran, singletons, linked, scans: s.work.scans});
    // Invariant: the sweep starts with exactly the preceding productive
    // generation as delta. Scheduled outputs enter at this same boundary.
    for (;;) {
      if (++sweeps > 5000) throw Error('research sweep cap');
      const n = s.tuples.length;
      calls.execute(call);
      let next = calls.next;

      if (n === s.tuples.length) {
        next = undefined;
        const work = runWorkRound(s, aggregates);
        if (work.kind === 'exhausted') {
          if (checkConstrainPlacement(s)) throw Error('late constraint');
          return {store:s, menu:[] as ComponentOptions[], metrics:metrics()};
        }
        if (work.kind === 'blocked') {
          const cc = computeComponents(s, work.choices, work.seeds, rel);
          if (cc.kind !== 'ok') throw Error(cc.kind);
          const dead = cc.components.filter(c => !c.options.length);
          const rolls = cc.components.filter(c => c.actors.every(a => a === 'rng'));
          next = dead.length ? '_dead-choice' : 'is';
          if (dead.length) {
            for (const c of dead) for (const t of c.activeTerms) markDeadChoice(s,t);
          } else if (rolls.length) {
            for (const c of rolls) resolveRngChoice(s,c,random);
          } else {
            const [i,j]: Answer = yield {store:s, menu:cc.components, metrics:metrics()};
            const c = cc.components[i], row = c?.options[j];
            if (!c || !row) throw Error('invalid selection');
            c.activeTerms.forEach((activeTerm,k) => {
              if (c.actors[k] === 'you') installIs(s,c.moment,{activeTerm,value:row[k]!});
            });
          }
        }
      }
      s.iteration++;
      if (s.currHeads.size === 1) singletons++;
      if (next !== undefined) {
        assert(s.currHeads.size === 1 && s.currHeads.has(next));
        linked++;
        calls = target(next);
      } else calls = dispatch(s.currHeads);
      s.currHeads.clear();
    }
  };
}

// Compare every pause with a fresh reference replay. Use explicit random
// streams and replay only user slots, so the reference rerolls the prefix.
const paths = process.argv.slice(2);
for (const path of paths.length ? paths : ['data/v2/choice-intervals.t','data/v2/ttt.t','data/v2/exceptions.t','../si/game/si-game.t']) {
  const p = parse(readFileSync(path,'utf8'));
  if ('message' in p) throw Error(p.message);
  const seed = Number(process.env.SEED ?? 17), pick = mulberry32(seed);
  const saved: ChoiceInput[] = [], start = performance.now();
  const play = compile(p), machine = play(mulberry32(seed));
  const compileMs = performance.now()-start;
  let live = 0, replay = 0, replaySweeps = 0, answer: [number,number] = [0,0];
  for (let i=0;;i++) {
    const a = performance.now();
    const {done,value:{store,menu,metrics}} = machine.next(answer);
    const b = performance.now();
    const ref = runFixpoint(p,5000,100000,{choices:saved,random:mulberry32(seed)});
    live += b-a; replay += performance.now()-b; replaySweeps += ref.iterations;
    assert.equal(ref.status.kind, done ? 'done' : 'active-choices');
    assert.deepEqual(menu,ref.status.kind === 'active-choices' ? ref.status.components : []);
    assert.deepEqual(store.tuples,ref.store.tuples);
    assert.deepEqual(store.hash.refToAtom,ref.store.hash.refToAtom);
    assert.deepEqual(store.accComputed,ref.store.accComputed);
    for (const [t,w] of store.accWatermark) assert.equal(ref.store.accWatermark.get(t),w);
    if (done || i >= Number(process.env.STEPS ?? 12)) {
      console.log(path,{answers:i,done:!!done,...metrics,replaySweeps,compileMs:Math.round(compileMs),liveMs:Math.round(live),replayMs:Math.round(replay)});
      break;
    }
    const c = menu[0]!;
    answer = [0, Math.floor(pick()*c.options.length)];
    saved.push(...captureChoices(store,c.activeTerms,c.options[answer[1]]!).filter((_,k)=>c.actors[k]==='you'));
  }
}
