// From ts/: node --import tsx src/scratch/replay-bench.ts [program.t ...]
// SEED=17 STEPS=12 REPEAT=3 PROFILE=1; GAS=500 TUPLES=10000 override evaluation limits.
// With no paths, exercise the v2 examples, longer game replays and microbenches.
import { readFileSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { parse } from "../v2/parse.js";
import { captureChoices, runFixpoint, type ChoiceInput, type FixpointResult } from "../v2/fixpoint.js";
import { mulberry32 } from "../v2/scheduler.js";
import { tokenOf } from "../v2/store.js";
import { renderTermShallow } from "../v2/print.js";

const repeat = Number(process.env.REPEAT ?? 1);
const profile = process.env.PROFILE === "1";
const now = () => performance.now();
const ms = (n: number) => Number(n.toFixed(2));

// Time display-style aggregate probes separately from evaluation.
function probeAcc({ store, status, accAt }: FixpointResult) {
  if (!accAt) return 0;
  const active = status.kind === "active-choices" ? status : undefined;
  const inspect = new Set([store.botTok, store.topTok, ...(active?.components ?? []).map(c => tokenOf(store, c.moment))]);
  if (store.tuples.length) inspect.add(tokenOf(store, store.tuples[0]!.l));
  const checkpoints = new Set([...inspect, ...store.accComputed.keys()]);
  let count = 0;
  for (const tok of checkpoints) {
    const rows = accAt(tok, inspect.has(tok) ? undefined : [...store.accComputed.get(tok)!]);
    if (rows) for (const values of rows.values()) count += values.length;
  }
  return count;
}

function measure(seed: number, program: Exclude<ReturnType<typeof parse>, {message: string}>, choices: ChoiceInput[],
                 skip: number) {
  const random = mulberry32(seed);
  for (let i = 0; i < skip; i++) random(); // saved rng slots consume no external draws
  let draws = 0;
  const start = now();
  let result: FixpointResult;
  try {
    result = runFixpoint(program, Number(process.env.GAS ?? 500), Number(process.env.TUPLES ?? 10000), {
      choices, profile, random: () => { draws++; return random(); },
    });
  } catch (e) {
    return { error: String(e), metrics: { ms: ms(now() - start) }, result: undefined, draws };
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
  const accRows = probeAcc(result);
  const metrics = { ms: ms(elapsed), accRows, probeMs: ms(now() - inspectStart), sweeps: result.iterations,
    moments: store.momentTerms.size, reads: store.accComputed.size,
    scans: frontier.scans, rounds: frontier.rounds, maxPending: frontier.maxPending,
    maxWidth: frontier.maxWidth, comparisons: frontier.comparisons,
    ...Object.fromEntries(Object.entries(times).map(([k, v]) => [k, ms(v)])) };
  return { result, draws, metrics };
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
    const { result: r, draws, metrics, error } = measure(seed, program, saved, skip);
    const c = r?.status.kind === "active-choices" ? r.status.components[0] : undefined;
    const row = c?.options[Math.floor(pick() * c.options.length)];
    const answer = r && row ? row.map(v => renderTermShallow(r.store, v)).join(",").slice(0, 90) : "";
    console.log(JSON.stringify({ i, status: r?.status.kind ?? "thrown", error, tuples: r?.store.tuples.length,
      draws, metrics, answer: i < steps ? answer : undefined }));
    // The caret-closure-caret fixture recursively generates new reach IDs on a cycle.
    if (!r || (r.status.kind === "gas" && basename(name) !== "caret-closure-caret.t")) process.exitCode = 1;
    if (!r || !c || !row || i === steps) break;
    skip += draws;
    saved.push(...captureChoices(r.store, r.rngCommits.map(x => x.activeTerm), r.rngCommits.map(x => x.value)));
    saved.push(...captureChoices(r.store, c.activeTerms, row).filter((_,j) => c.actors[j] === "you"));
  }
}

// Select microbenches alone with `... replay-bench.ts --bench`.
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
