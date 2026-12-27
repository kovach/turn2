// CLI access to the v2 compilation / evaluation pipeline. Reads source from a
// file argument or stdin and dumps a chosen pipeline stage.
//
//   npm run v2 -- --stage expand foo.t
//   cat foo.t | npm run v2 -- --stage parse
//   tsx src/v2-cli.ts --stage eval --out timeline data/v2/ttt.t
//
// See plans/v2-cli-interface.md.

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { parse } from "./v2/parse.js";
import { expand, expandStages } from "./v2/expand.js";
import { describeErrorStatus, runFixpoint, type ChoiceInput } from "./v2/fixpoint.js";
import { renderProgram } from "./v2/print-ir.js";
import { renderTimelineAscii } from "./v2/timeline.js";
import { formatCostReport, formatJoinReport } from "./v2/stats.js";
import { renderAtomShallow, renderTermShallow, renderDebugDump } from "./v2/print.js";
import type { Program, Rule, RuleAtom } from "./v2/types.js";
import type { Atom } from "./v2/term.js";
import type { Store } from "./v2/store.js";

// The pipeline stages, in order. This is the single source of truth: it drives
// `--stage` validation, the usage message, and the exhaustiveness of
// `runStage` below. Adding a stage here without a matching `runStage` case is a
// compile error (the `never` default), so the CLI can't silently fall behind a
// new pipeline stage.
export const STAGES = [
  "parse",
  "decompose",
  "split",
  "filter",
  "modes",
  "delta",
  "expand",
  "eval",
] as const;
export type Stage = (typeof STAGES)[number];

// One-line doc per stage. `Record<Stage, …>` makes this exhaustive: adding a
// member to `STAGES` without a doc here is a compile error, so the usage text
// (built from it below) can't fall out of sync.
const STAGE_DOC: Record<Stage, string> = {
  parse: "tokenize and parse the source into the pre-expand IR.",
  decompose: "lower each marker (match/episode/fact/…) into the post-expand IR (Match/Emit/Le/AssertLt/Max/Min).",
  split: "slice every rule at each Emit into producer/consumer halves.",
  filter: "drop sliced tails with no observable effect (no Emit, no AssertLt).",
  modes: "resolve each js-relation call to a '#js-def' clause by binding-mode analysis.",
  delta: "clone each surviving rule into its semi-naive delta variants.",
  expand: "the final expanded program the evaluator consumes (= delta).",
  eval: "run the program to fixpoint and render the resulting store.",
};

const STAGE_HELP = STAGES.map((s) => `    ${s.padEnd(11)} ${STAGE_DOC[s]}`).join("\n");

const USAGE = `usage: v2-cli [--stage <stage>] [filters] [--gas N] [--tuple-gas N] [--out tuples|timeline|debug] [file]

  reads source from <file>, or stdin if omitted.

  stages (pipeline order; default eval):
${STAGE_HELP}

  rule-list stages (everything but eval):
    --rule <name>     keep only the rule named <name>
    --emits <sym>     keep rules that emit/assert relation <sym>
    --matches <sym>   keep rules that match relation <sym>
    --lines           annotate each atom with its source line
    --pretty          readable rendering: short var names, folded identity steps, no keywords
  filters AND-combine; not valid with --stage eval.

  --choices <file.json> (eval only): replay answers from replay-choices.ts.
  --out applies to the eval stage only (default: tuples).
  --lattice (eval only): max/min of incomparable moments build lattice-node
    moments instead of failing the match.
  --work-scheduler (eval only): schedule pending work only; implies --free-lattice.
  --free-lattice (eval only): use symbolic free-lattice timestamps and joins.
  --acc-eager (eval only): compute '#acc' rows at every settled moment, not
    only where read (ordinary tuples are the same; v2/acc.ts).
  --join-stats (eval only): print per-join-site candidate counts to stderr
    (scanned, args unified, surviving later filters; v2/stats.ts).
  --rule-profile (eval only): print self time and work per source rule (and
    per acc fold / moment handler) to stderr (v2/stats.ts "Cost profile").`;

export type EvalFormat = "tuples" | "timeline" | "debug";

export interface RunOptions {
  choices?: readonly ChoiceInput[];
  gas: number;
  tupleGas: number;
  out: EvalFormat;
  // Rule filters (rule-list stages only; AND-combined when several are set).
  rule: string | undefined;    // keep only the rule with this name
  emits: string | undefined;   // keep rules that emit/assert this head symbol
  matches: string | undefined; // keep rules that match this head symbol
  // Annotate every rendered atom with its source line.
  lines: boolean;
  // Render rules with the pretty printer (v2/pretty-ir.ts).
  pretty: boolean;
  // Eval with moment-lattice max/min (v2/store.ts "Moment lattice").
  lattice: boolean;
  freeLattice: boolean;
  workScheduler: boolean;
  // Eval with eager `#acc` rows (v2/acc.ts): every settled moment.
  accEager: boolean;
  joinStats: boolean;
  ruleProfile: boolean;
}

export const DEFAULT_OPTIONS: RunOptions = {
  gas: 200,
  tupleGas: 5000,
  out: "tuples",
  rule: undefined,
  emits: undefined,
  matches: undefined,
  lines: false,
  pretty: false,
  lattice: false,
  freeLattice: false,
  workScheduler: false,
  accEager: false,
  joinStats: false,
  ruleProfile: false,
};

function isStage(s: string): s is Stage {
  return (STAGES as readonly string[]).includes(s);
}

// The rule list for each non-eval stage. `null` means the stage renders a
// store, not a rule list (i.e. `eval`).
// Maps each rule-list stage to its rules. See STAGE_DOC for what each produces.
function rulesForStage(stage: Exclude<Stage, "eval">, parsed: Program): Rule[] {
  switch (stage) {
    case "parse": return parsed.rules;
    case "decompose": return expandStages(parsed).decomposed;
    case "split": return expandStages(parsed).split;
    case "filter": return expandStages(parsed).filtered;
    case "modes": return expandStages(parsed).resolved;
    case "delta": return expandStages(parsed).variants;
    case "expand": return expand(parsed).rules;
    default: {
      const _exhaustive: never = stage;
      throw new Error(`unhandled stage: ${_exhaustive as string}`);
    }
  }
}

// Render a parsed program at the requested pipeline stage. Returns the text to
// print to stdout. `eval`'s run status is reported separately by the caller.
// `source` (the program text) labels the --rule-profile report.
export function runStage(stage: Stage, parsed: Program, opts: RunOptions, source?: string): string {
  if (stage === "eval") {
    const { store, status } = runFixpoint(parsed, opts.gas, opts.tupleGas, {
      choices: opts.choices ?? [],
      lattice: opts.lattice,
      freeLattice: opts.freeLattice || opts.workScheduler,
      scheduler: opts.workScheduler ? "work" : "walk",
      accMode: opts.accEager ? "eager" : "demand",
      stats: opts.joinStats,
      profile: opts.ruleProfile,
    });
    console.error(`status: ${describeErrorStatus(store, status) ?? status.kind}`);
    if (opts.joinStats) console.error(formatJoinReport(store.stats));
    if (store.stats.cost !== undefined) console.error(formatCostReport(store.stats.cost, source));
    return renderStore(store, opts.out);
  }
  const rules = rulesForStage(stage, parsed).filter((r) => ruleMatches(r, opts));
  if (rules.length === 0 && hasFilter(opts)) console.error("(no rules matched filter)");
  return renderProgram({ ...parsed, rules }, { lines: opts.lines, pretty: opts.pretty });
}

// ----- rule filtering -----

const headOf = (atom: Atom): string | undefined => {
  const head = atom.terms[0];
  return head !== undefined && head.tag === "Symbol" ? head.name : undefined;
};

// An atom that *produces* a tuple under `sym`: a post-expand `Emit`, or a
// pre-expand assert (`Atom` with a non-`match` marker).
const emitsHead = (a: RuleAtom, sym: string): boolean =>
  (a.tag === "Emit" && headOf(a.atom) === sym) ||
  (a.tag === "Atom" && a.marker !== "match" && headOf(a.atom) === sym);

// An atom that *reads* a tuple under `sym`: a post-expand `Match`, or a
// pre-expand `Atom` with the `match` marker.
const matchesHead = (a: RuleAtom, sym: string): boolean =>
  (a.tag === "Match" && headOf(a.atom) === sym) ||
  (a.tag === "Atom" && a.marker === "match" && headOf(a.atom) === sym);

function hasFilter(opts: RunOptions): boolean {
  return opts.rule !== undefined || opts.emits !== undefined || opts.matches !== undefined;
}

function ruleMatches(r: Rule, opts: RunOptions): boolean {
  if (opts.rule !== undefined && r.name !== opts.rule) return false;
  if (opts.emits !== undefined && !r.body.some((a) => emitsHead(a, opts.emits!))) return false;
  if (opts.matches !== undefined && !r.body.some((a) => matchesHead(a, opts.matches!))) return false;
  return true;
}

function renderStore(store: Store, out: EvalFormat): string {
  switch (out) {
    case "tuples":
      // Shallow renderers stop at `Ref` boundaries (moment chains print as
      // `*<id>` handles). The full `renderTerm`/`renderAtom` expand every Ref
      // and blow up exponentially on real stores — see print.ts.
      return store.tuples
        .map(
          (t) =>
            `${renderAtomShallow(store, t.atom)}  @ ${renderTermShallow(store, t.l)}..${renderTermShallow(store, t.r)}`,
        )
        .join("\n");
    case "timeline":
      return renderTimelineAscii(store, { laneMode: "nested" });
    case "debug": {
      const dump = renderDebugDump(store, store.tuples);
      return JSON.stringify(dump, null, 2);
    }
  }
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function main(argv: string[]): void {
  let stage: Stage = "eval";
  const opts: RunOptions = { ...DEFAULT_OPTIONS };
  let file: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case "--stage": {
        const v = argv[++i];
        if (v === undefined || !isStage(v)) fail(`bad --stage value: ${v}\n\n${USAGE}`);
        stage = v;
        break;
      }
      case "--choices": {
        const path = argv[++i];
        if (!path) fail(`missing --choices file\n\n${USAGE}`);
        const inputs: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!Array.isArray(inputs)) fail("--choices expects a JSON array");
        opts.choices = inputs;
        break;
      }
      case "--gas": {
        const v = Number(argv[++i]);
        if (!Number.isFinite(v)) fail(`bad --gas value\n\n${USAGE}`);
        opts.gas = v;
        break;
      }
      case "--tuple-gas": {
        const v = Number(argv[++i]);
        if (!Number.isFinite(v)) fail(`bad --tuple-gas value\n\n${USAGE}`);
        opts.tupleGas = v;
        break;
      }
      case "--out": {
        const v = argv[++i];
        if (v !== "tuples" && v !== "timeline" && v !== "debug") {
          fail(`bad --out value: ${v}\n\n${USAGE}`);
        }
        opts.out = v;
        break;
      }
      case "--rule": {
        const v = argv[++i];
        if (v === undefined) fail(`--rule needs a value\n\n${USAGE}`);
        opts.rule = v;
        break;
      }
      case "--emits": {
        const v = argv[++i];
        if (v === undefined) fail(`--emits needs a value\n\n${USAGE}`);
        opts.emits = v;
        break;
      }
      case "--matches": {
        const v = argv[++i];
        if (v === undefined) fail(`--matches needs a value\n\n${USAGE}`);
        opts.matches = v;
        break;
      }
      case "--lines":
        opts.lines = true;
        break;
      case "--pretty":
        opts.pretty = true;
        break;
      case "--work-scheduler":
        opts.workScheduler = true;
        break;
      case "--free-lattice":
        opts.freeLattice = true;
        break;
      case "--lattice":
        opts.lattice = true;
        break;
      case "--acc-eager":
        opts.accEager = true;
        break;
      case "--join-stats":
        opts.joinStats = true;
        break;
      case "--rule-profile":
        opts.ruleProfile = true;
        break;
      case "-h":
      case "--help":
        console.log(USAGE);
        process.exit(0);
      default:
        if (arg.startsWith("-")) fail(`unknown flag: ${arg}\n\n${USAGE}`);
        if (file !== undefined) fail(`multiple input files given\n\n${USAGE}`);
        file = arg;
    }
  }

  if (stage !== "eval" && opts.choices) fail("--choices applies to eval only");
  if (stage === "eval" && (hasFilter(opts) || opts.lines || opts.pretty)) {
    fail(`--rule/--emits/--matches/--lines/--pretty apply to rule-list stages, not eval\n\n${USAGE}`);
  }

  const source = file !== undefined ? readFileSync(file, "utf-8") : readFileSync(0, "utf-8");

  const parsed = parse(source);
  if ("message" in parsed) {
    fail(`parse error (line ${parsed.line}): ${parsed.message}`);
  }

  console.log(runStage(stage, parsed, opts, source));
}

// Only run when invoked as the entry script — importing for tests must not
// execute main (it would read stdin).
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
