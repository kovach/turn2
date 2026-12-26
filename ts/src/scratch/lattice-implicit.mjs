// Standalone check for discussions/implicit-moments.md. No runtime imports.
// node src/scratch/lattice-implicit.mjs
import assert from 'node:assert/strict';

// Binary DAG; each call to variable() creates a distinct free generator.
function order() {
  const terms = [], memo = new Map();
  function node(op, a, b) { return terms.push({op, a, b}) - 1; }
  const variable = () => node('var');
  const bot = node('bot'), top = node('top');
  const join = (a,b) => node('join',a,b), meet = (a,b) => node('meet',a,b);
  function le(x,y) {
    if (x === y || x === bot || y === top) return true;
    const key = `${x},${y}`;
    if (memo.has(key)) return memo.get(key);
    const l = terms[x], r = terms[y];
    const ans = l.op === 'join' ? le(l.a,y) && le(l.b,y) :
                r.op === 'meet' ? le(x,r.a) && le(x,r.b) :
                (l.op === 'meet' && (le(l.a,y) || le(l.b,y))) ||
                (r.op === 'join' && (le(x,r.a) || le(x,r.b)));
    memo.set(key,ans);
    return ans;
  }
  function fresh(l,r) {
    assert(le(l,r) && !le(r,l));
    return join(l,meet(variable(),r));
  }
  return {bot,top,join,meet,le,fresh};
}

// Independent reference: saturate the original bounded presentation, without
// substitution or Whitman recursion. Only named terms need rows in the matrix.
function saturate(steps) {
  const n = steps.length, m = steps.map((_,i) => steps.map((_,j) => i===j || i===0 || j===1));
  let changed;
  function add(i,j) { if (!m[i][j]) { m[i][j] = true; changed = true; } }
  steps.forEach(([op,a,b],i) => {
    if (op==='fresh') { add(a,i); add(i,b); }
    if (op==='join') { add(a,i); add(b,i); }
    if (op==='meet') { add(i,a); add(i,b); }
  });
  do {
    changed = false;
    for (let k=0;k<n;k++) for (let i=0;i<n;i++) if (m[i][k])
      for (let j=0;j<n;j++) if (m[k][j]) add(i,j);
    steps.forEach(([op,a,b],i) => {
      for (let j=0;j<n;j++) {
        if (op==='join' && m[a][j] && m[b][j]) add(i,j);
        if (op==='meet' && m[j][a] && m[j][b]) add(j,i);
      }
    });
  } while (changed);
  return m;
}
let seed=712, comparisons=0;
function pick(n) { seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return Math.floor(n*seed/2**32); }
for (let trial=0;trial<500;trial++) {
  const o=order(), ids=[o.bot,o.top], steps=[['bot'],['top']];
  function emit(op,a,b) { steps.push([op,a,b]); ids.push(o[op](ids[a],ids[b])); }
  for(let i=0;i<4;i++) emit('fresh',0,1);
  while (steps.length<40) {
    const op=['fresh','join','meet'][pick(3)], a=pick(ids.length), b=pick(ids.length);
    if(op==='fresh' && (!o.le(ids[a],ids[b]) || o.le(ids[b],ids[a]))) continue;
    emit(op,a,b);
  }
  const ref=saturate(steps);
  ids.forEach((x,i)=>ids.forEach((y,j)=>{
    comparisons++;
    assert.equal(o.le(x,y),ref[i][j]);
  }));
}
console.log(`Passed ${comparisons} directed comparisons`);
