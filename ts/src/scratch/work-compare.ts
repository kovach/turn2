// From ts/: node --import tsx src/scratch/work-compare.ts [program.t ...]
// SEED=17 STEPS=12 REPEAT=3 PROFILE=1; WALK_ONLY=1 for reference traces.
// With no paths, exercise the v2 examples, longer game replays and microbenches.
import { readFileSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { parse } from "../v2/parse.js";
import { captureChoices, runFixpoint, type ChoiceInput, type FixpointResult } from "../v2/fixpoint.js";
import { mulberry32 } from "../v2/scheduler.js";
import { refTagOf } from "../v2/hashcons.js";
import { tokenOf } from "../v2/store.js";
import { renderTermShallow } from "../v2/print.js";
import type { Term } from "../v2/term.js";

const repeat = Number(process.env.REPEAT ?? 1);
const profile = process.env.PROFILE === "1";
const walkOnly = process.env.WALK_ONLY === "1";
const now = () => performance.now();
const ms = (n: number) => Number(n.toFixed(2));

// Intern into a common structural DAG per pair; expanding a fresh ID into
// a tree is exponential. Keep Id and Atom distinct and ignore row numbers.
function snapshot(result: FixpointResult, nodes: Map<string, number>, draws: number[]) {
  const { store, rngCommits, status } = result;
  const refs = new Map<number, number>();
  function key(t: Term): string | number {
    if (t.tag === "Symbol") return t.name;
    if (t.tag === "Ref" && refs.has(t.id)) return refs.get(t.id)!;
    const body = t.tag === "Ref" ? store.hash.refToAtom.get(t.id)! : "atom" in t ? t.atom : undefined;
    const tag = t.tag === "Ref" ? refTagOf(store.hash, t.id) : t.tag;
    const shape = JSON.stringify([tag, body?.terms.map(key), t.tag === "Variable" ? t.name : null]);
    const id = nodes.get(shape) ?? nodes.size;
    nodes.set(shape, id);
    if (t.tag === "Ref") refs.set(t.id, id);
    return id;
  }
  const tuples = store.tuples.map(t => JSON.stringify([t.atom.terms.map(key), key(t.l), key(t.r)])).sort();
  const active = status.kind === "active-choices" ? status : undefined;
  const error = status.kind === "late-constraint-error" ? [status.reason, status.line, key(status.activeTerm)]
    : status.kind === "empty-fringe-error" ? [key(status.activeTerm), status.deferredOnly, key(status.choice.chooseId)] : null;
  const choices = active?.choices.map(c => [key(c.chooseId), c.wrappedAtom.terms.map(key), c.actor,
    c.activeTerms.map(key), key(c.l), key(c.r)]);
  const components = active?.components.map(c => [key(c.moment), c.activeTerms.map(key), c.actors,
    c.options.map(row => row.map(key))]); // preserve order and multiplicity
  const rng = rngCommits.map(c => [key(c.activeTerm), key(c.value)]);
  const inspect = new Set([store.botTok, store.topTok, ...(active?.components ?? []).map(c => tokenOf(store, c.moment))]);
  if (store.tuples.length) inspect.add(tokenOf(store, store.tuples[0]!.l));
  const checkpoints = new Set([...inspect, ...store.accComputed.keys()]);
  const acc: string[] = [];
  if (result.accAt) for (const tok of checkpoints) {
    const m = store.momentTerms.get(tok)!;
    const rows = result.accAt(tok, inspect.has(tok) ? undefined : [...store.accComputed.get(tok)!]);
    acc.push(JSON.stringify([key(m), rows && [...rows].map(([r, values]) =>
      [r, values.map(v => JSON.stringify(v.terms.map(key))).sort()]).sort()]));
  }
  return { status: status.kind, error, draws, rng, choices, components, tuples, acc: acc.sort() };
}

function measure(seed: number, program: Exclude<ReturnType<typeof parse>, {message: string}>, choices: ChoiceInput[],
                 skip: number, work: boolean, nodes: Map<string, number>) {
  const random = mulberry32(seed);
  for (let i = 0; i < skip; i++) random(); // saved rng slots consume no external draws
  const draws: number[] = [];
  const start = now();
  let result: FixpointResult;
  try {
    result = runFixpoint(program, Number(process.env.GAS ?? 500), Number(process.env.TUPLES ?? 10000), {
      freeLattice: true, ...(work ? { scheduler: "work" as const } : {}),
      choices, profile, random: () => { const x = random(); draws.push(x); return x; } });
  } catch (e) {
    return { state: { thrown: String(e), draws }, metrics: { ms: ms(now() - start) }, result: undefined, draws };
  }
  const elapsed = now() - start;
  const { store } = result;
  const times: Record<string, number> = {};
  let setup = elapsed;
  for (const e of store.stats.cost?.entries.values() ?? []) {
    const label = e.kind === "rule" || e.name === "inner-loop sweeps" ? "rules"
      : e.kind === "acc" || e.name.startsWith("acc ") ? "fold"
      : e.name === "choice components" ? "components" : e.name === "engine (rest)" ? "rest" : "schedule";
    times[label] = (times[label] ?? 0) + e.selfMs;
    setup -= e.selfMs;
  }
  if (profile) times.setup = setup; // expansion, compilation, store init, outside cost frames
  const frontier = store.work;
  const inspectStart = now();
  const state = snapshot(result, nodes, draws);
  const metrics = { ms: ms(elapsed), snapshotMs: ms(now() - inspectStart), sweeps: result.iterations,
    moments: store.momentTerms.size, reads: store.accComputed.size,
    ...(frontier ? { scans: frontier.scans, rounds: frontier.rounds, maxPending: frontier.maxPending,
      maxWidth: frontier.maxWidth, comparisons: frontier.comparisons } : {}),
    ...Object.fromEntries(Object.entries(times).map(([k, v]) => [k, ms(v)])) };
  return { state, result, draws, metrics };
}

function run(name: string, source: string, steps: number) {
  // Seed 17 hits a recursive capture on move 3 in wolf-sheep; seed 2 plays five turns.
  const seed = Number(process.env.SEED ?? (basename(name) === "wolf-sheep.t" ? 2 : 17));
  const start = now();
  const program = parse(source);
  if ("message" in program) throw new Error(`${name}:${program.line}: ${program.message}`);
  const saved: ChoiceInput[] = [];
  const pick = mulberry32(seed);
  let skip = 0;
  console.log(name, { seed, parseMs: ms(now() - start) });
  for (let i = 0; i <= steps; i++) {
    const nodes = new Map<string, number>();
    const test = (work: boolean) => measure(seed, program, saved, skip, work, nodes);
    const walk = test(false);
    const work = walkOnly ? undefined : test(true);
    const r = walk.result;
    const c = r?.status.kind === "active-choices" ? r.status.components[0] : undefined;
    const row = c?.options[Math.floor(pick() * c.options.length)];
    const answer = r && row ? row.map(v => renderTermShallow(r.store, v)).join(",").slice(0, 90) : "";
    console.log(JSON.stringify({ i, status: r?.status.kind ?? walk.state, tuples: r?.store.tuples.length, draws: walk.draws.length,
      walk: walk.metrics, work: work?.metrics, answer: i < steps ? answer : undefined }));
    if (work) {
      const a: Record<string, unknown> = walk.state, b: Record<string, unknown> = work.state;
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const left = a[k], right = b[k];
        if (JSON.stringify(left) === JSON.stringify(right)) continue;
        process.exitCode = 1;
        const first = Array.isArray(left) && Array.isArray(right) ? left.findIndex((v,j) => JSON.stringify(v) !== JSON.stringify(right[j])) : -1;
        const sample = (v: unknown) => String(JSON.stringify(first >= 0 && Array.isArray(v) ? v[first] : v)).slice(0, 240);
        console.error("DIFF", name, i, k, first, sample(left), "vs", sample(right));
      }
    }
    // The caret-closure-caret fixture recursively generates new reach IDs on a cycle.
    if (!r || (r.status.kind === "gas" && basename(name) !== "caret-closure-caret.t")) process.exitCode = 1;
    if (!r || !c || !row || i === steps) break;
    skip += walk.draws.length;
    saved.push(...captureChoices(r.store, r.rngCommits.map(x => x.activeTerm), r.rngCommits.map(x => x.value)));
    saved.push(...captureChoices(r.store, c.activeTerms, row).filter((_,j) => c.actors[j] === "you"));
  }
}

// Select microbenches alone with `... work-compare.ts --bench`.
function benches() {
  const lines = (n: number, source: (i: number) => string) => Array.from({length:n}, (_, i) => source(i)).join("\n");
  const siblings = `~phase\n${lines(40, i => `phase, +item x${i}`)}\n`;
  const seen = "#acc seen : item\nitem X / seen X\n";
  run("chain-300", "~p0\n" + lines(300, i => `p${i}, ~p${i+1}`), 0);
  run("failed-40", siblings + "item X, item Y, missing, +never", 0);
  run("pairs-40", siblings + "item X, item Y, +pair X Y", 0);
  run("join-40", seen + siblings + "item x0, item x1, seen X, +both X", 0);
  run("wide-1000", seen + "~phase\n" + lines(1000, i => `phase, +probe x${i}`) + "\nprobe X, seen X, +never", 0);
  run("serial-100", seen + "~phase\nphase, +item x0\n" + lines(100, i => `item x${i}, seen x${i}, +item x${i+1}`), 0);
}
const paths = process.argv.slice(2);
const defaults = [...readdirSync("data/v2").filter(p => p.endsWith(".t")).map(p => `data/v2/${p}`), "../si/game/si-game.t"];
for (let n = 0; n < repeat; n++) {
  if (!paths.length || paths.includes("--bench")) benches();
  if (paths.includes("--bench")) continue;
  for (const path of paths.length ? paths : defaults) {
    const steps = basename(path) === "si-game.t" ? 12 : basename(path) === "ttt.t" ? 9 : basename(path) === "wolf-sheep.t" ? 5 : 0;
    run(path, readFileSync(path, "utf8"), Number(process.env.STEPS ?? steps));
  }
}
