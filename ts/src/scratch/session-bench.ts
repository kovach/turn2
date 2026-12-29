// From ts/: node --import tsx src/scratch/session-bench.ts [program.t ...]
// Use a fixed RNG and user policy. Measure inspection separately from execution.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from '../v2/parse.js';
import {captureChoices, startSession, runFixpoint, type ChoiceGroup} from '../v2/fixpoint.js';
import {mulberry32} from '../v2/scheduler.js';
import {ensureDisplayGraph} from '../v2/store.js';

const paths = process.argv.slice(2);
for (const path of paths.length ? paths : ['data/v2/ttt.t','../si/game/si-game.t']) {
  const p = parse(readFileSync(path,'utf8'));
  if ('message' in p) throw Error(p.message);
  const seed = Number(process.env.SEED ?? 17), pick = mulberry32(seed);
  const log: ChoiceGroup[] = [];
  const start = performance.now();
  const session = startSession(p,5000,100000,{random:mulberry32(seed)});
  const init = performance.now()-start;
  let live=0,views=0,cold=0,graph=0;
  for (let i=0;;i++) {
    const a = performance.now(), v = session.view(), b = performance.now();
    // Single-component reference policy: reroll the same stream from the
    // beginning, supplying only user bindings. Simultaneous menus may need
    // ordered replay rather than the one-shot API's flat binding semantics.
    const ref = runFixpoint(p,5000,100000,{choices:log.flatMap(g=>g.answers),random:mulberry32(seed)});
    cold+=performance.now()-b;
    views+=b-a;
    assert.deepEqual(v.status,ref.status);
    assert.deepEqual(v.store.tuples,ref.store.tuples);
    assert.deepEqual(v.store.accWatermark,ref.store.accWatermark);
    assert.deepEqual(v.store.hash.refToAtom,ref.store.hash.refToAtom);
    const t = performance.now();
    ensureDisplayGraph(v.store);
    graph+=performance.now()-t;
    const rolls = captureChoices(v.store,v.rngCommits.map(r=>r.activeTerm),v.rngCommits.map(r=>r.value));
    if (!i) log.push({answers:[],rolls}); else log[i]!.rolls=rolls;
    if (v.status.kind !== 'active-choices' || i >= Number(process.env.STEPS ?? 50)) {
      const replay = startSession(p,5000,100000,{history:log,random:()=>{throw Error('unexpected draw')}}).view();
      assert.deepEqual(replay.status,v.status);
      assert.deepEqual(replay.store.tuples,v.store.tuples);
      console.log(path,v.status.kind,{answers:i,init:Math.round(init),live:Math.round(live),views:Math.round(views),graph:Math.round(graph),cold:Math.round(cold)});
      break;
    }
    const c=v.status.components[0]!, row=c.options[Math.floor(pick()*c.options.length)]!;
    const answers=captureChoices(v.store,c.activeTerms,row).filter((_,k)=>c.actors[k]==='you');
    log.push({answers,rolls:[]});
    const before=performance.now();
    session.answer(session.revision,answers);
    live+=performance.now()-before;
  }
}
