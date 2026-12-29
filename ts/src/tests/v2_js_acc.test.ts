import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "../v2/parse.js";
import { runFixpoint } from "../v2/fixpoint.js";
import { renderProgram } from "../v2/print-ir.js";

function program(src: string) {
  const p = parse(src);
  if ("message" in p) throw new Error(`line ${p.line}: ${p.message}`);
  return p;
}
function answers(src: string) {
  const { store, status } = runFixpoint(program(src));
  assert.equal(status.kind, "done");
  return store.tuples.flatMap(({atom: {terms}}) => {
    if (terms[0]?.tag !== "Symbol" || terms[0].name !== "answer") return [];
    return [terms.slice(1, -1).map(t => {
      assert.equal(t.tag, "Symbol");
      return t.name;
    }).join(" ")];
  }).sort();
}
const example = readFileSync(new URL("../../data/v2/js-acc.t", import.meta.url), "utf8");
assert.match(renderProgram(program(example)), /#acc current : item \(js@latest location\)/);
assert.deepEqual(answers(example), ["a forest", "a village", "b 007"]);
assert.deepEqual(answers(example), answers(example.replace("js@latest", "@last")));

// A recursive custom op can have a carrier that's not a Turn value.
const minimum = `#js-acc minimum {
  return { identity: Infinity, inject: x => x, combine: Math.min,
    readout: x => x === Infinity ? [] : [x, x], idempotent: true };
}`;
const paths = readFileSync(new URL("../../data/v2/shortest-paths.t", import.meta.url), "utf8");
assert.deepEqual(answers(paths.replace("@min-int", "js@minimum") + minimum), answers(paths));

// Keyless empty groups read out the identity. Unit contributions count
// separately; repeated outputs are collapsed before downstream reads.
const count = `#js-acc size {
  return { identity: 0, inject: () => 1, combine: (a,b) => a+b, readout: n => [n,n] };
}
#acc n : js@size
#acc rows : js@size
item _ / n ()
n _ / rows ()
check, n N, rows R, ^answer N R
`;
assert.deepEqual(answers(count + "~check"), ["0 1"]);
assert.deepEqual(answers(count + "^item a, ^item a, ~check"), ["2 1"]);
assert.throws(() => program("#acc n : js@missing"), /unknown aggregation 'js@missing'/);
assert.throws(() => program(minimum + "\n" + minimum), /duplicate '#js-acc'/);
assert.throws(() => program(minimum + "\n#js (minimum x) { return x; }"), /already defined/);
assert.throws(() => answers(count.replace("[n,n]", "n") + "~check"), /js@size: readout must return an array/);
assert.throws(() => answers(count.replace("return { identity", "return { missing") + "~check"), /js@size: expected/);
assert.throws(() => answers(example.replace("before(x.moment", "before(42")), /js@latest: before expects/);
console.log("ALL v2 JS aggregate tests passed");
