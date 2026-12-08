// app/cli.ts — the CLI command surface (V4.7).
//
// The CLI is a headless alternative to the web, over the same
// library: every command below calls a pipeline stage (or a
// library read, or a delegated child) and renders the result.
// The command names, their order, flags, and exit codes are
// the Python CLI's (mldxf.py) — the V4 CLI is a port, not a
// redesign, so scripts that drove mldxf.py drive the Bun CLI
// unchanged.
//
// Exit codes: 0 success; 1 a named CamwiseError (the JSON
// envelope carries the name); 2 internal_error. --json prints
// exactly one JSON object on stdout (the CliEnvelope from
// model/errors.ts) — human-readable output goes to stdout in
// human mode and progress lines go to stderr, so --json output
// stays parseable. argparse errors are usage errors, exit 1
// (argparse's default exit code is 2, which the JSON contract
// reserves for tracebacks).
//
// --json / --config are per-command flags; accepting them
// before the subcommand too, so `camwise --json plan ...`
// works. Subcommand values win when present.

import { existsSync } from "node:fs";
import { CamwiseError } from "../model/index.ts";
import { CAMWISE_VERSION } from "../pipeline/index.ts";
import {
  buildCommandContext,
  cmdBuildView3d,
  cmdCheck,
  cmdClamps,
  cmdGcode,
  cmdGeometry,
  cmdGuides,
  cmdInit,
  cmdJob,
  cmdMachine,
  cmdPlan,
  cmdPreferences,
  cmdRerun,
  cmdServe,
  cmdSim,
  cmdToolpaths,
  cmdTools,
  cmdValidateJob,
  type CmdCtx,
  type HandlerResult,
  runWithProgressSink,
} from "./commands.ts";

/** A CLI command: its name and what it does. The handler
 * receives the command context and its parsed arguments. */
export interface CliCommand {
  name: string;
  description: string;
  handler: (ctx: CmdCtx, args: Record<string, unknown>) => Promise<HandlerResult>;
}

/** The 17 commands, in mldxf.py's order. */
export const CLI_COMMANDS: CliCommand[] = [
  { name: "plan", description: "full pipeline: classify, lay out, plan tools, write the job dir", handler: cmdPlan },
  { name: "check", description: "classify only, write nothing for VCarve", handler: cmdCheck },
  { name: "job", description: "read-only inspect of a job dir", handler: cmdJob },
  { name: "rerun", description: "reproduce a job from its job.json (needs the V2.2 job model)", handler: cmdRerun },
  { name: "guides", description: "workholding guides (V2.9): slot-based clamp placement for a finished job", handler: cmdGuides },
  { name: "toolpaths", description: "toolpaths (V3.1): in-house TypeScript toolpath generation for a finished job", handler: cmdToolpaths },
  { name: "validate-job", description: "validate a job dir's job.json against the v3 schema (V3.2)", handler: cmdValidateJob },
  { name: "geometry", description: "layer geometry for the 3D view (V3.3): per-layer DXF loops + Z depths, read-only", handler: cmdGeometry },
  { name: "build-view3d", description: "build the 3D view bundle (V3.3) into server/public/vendor/ when missing/stale", handler: cmdBuildView3d },
  { name: "gcode", description: "G-code export (V3.6): post the toolpaths through a native post; round-trip verified, entry recorded", handler: cmdGcode },
  { name: "sim", description: "headless sim verification (V3.4) / seek (V3.5)", handler: cmdSim },
  { name: "machine", description: "machine profile: show | validate", handler: cmdMachine },
  { name: "tools", description: "tool inventory: list | validate", handler: cmdTools },
  { name: "clamps", description: "clamp inventory: list | validate", handler: cmdClamps },
  { name: "preferences", description: "preferences: show | validate", handler: cmdPreferences },
  { name: "serve", description: "start the Bun web server (V2.5)", handler: cmdServe },
  { name: "init", description: "copy the shipped example libraries into the home dir", handler: cmdInit },
];

/** Look a command up by name. */
export function findCommand(name: string): CliCommand | undefined {
  return CLI_COMMANDS.find((c) => c.name === name);
}

// ---------------------------------------------------------------- usage

const COMMAND_NAMES = CLI_COMMANDS.map((c) => c.name).join(", ");

export function topUsage(): string {
  const lines = [
    "Usage: camwise [--json] [--config FILE] <command> [options]",
    "",
    "Headless CLI over the camwise pipeline (V4.7). One entry point; the library does the work.",
    "",
    "Commands:",
  ];
  for (const c of CLI_COMMANDS) lines.push(`  ${c.name.padEnd(14)} ${c.description}`);
  lines.push("", "Options:", "  --json            emit exactly one JSON object on stdout", "  --config FILE     JSON config file (missing file is a hard error)", "  --version         print the CLI version and exit");
  return lines.join("\n");
}

function commandUsage(command: string): string {
  const specs: Record<string, string> = {
    plan: "Usage: camwise plan <step> [-o OUT] [--parts FILE] [--mode full|check|dxf|manifest] [--only LIST] [--min-tool MM] [--material WxDxT] [--plan A|B|C] [--auto] [--orient-choice +X|-X|+Y|-Y|+Z|-Z|as-is] [--no-embed]",
    check: "Usage: camwise check <step> [--parts FILE] [--only LIST] [--min-tool MM] [--material WxDxT] [--plan A|B|C] [--auto] [--orient-choice +X|-X|+Y|-Y|+Z|-Z|as-is]",
    job: "Usage: camwise job <job-dir>",
    rerun: "Usage: camwise rerun <job-dir>",
    guides: "Usage: camwise guides <job-dir>",
    toolpaths: "Usage: camwise toolpaths <job-dir>",
    "validate-job": "Usage: camwise validate-job <job-dir>",
    geometry: "Usage: camwise geometry <job-dir>",
    "build-view3d": "Usage: camwise build-view3d [--force]",
    gcode: "Usage: camwise gcode <job-dir> [--post POST-ID] [--verify]",
    sim: "Usage: camwise sim <job-dir> (--verify | --seek --move N | --seek --time T)",
    machine: "Usage: camwise machine <show|validate>",
    tools: "Usage: camwise tools <list|validate>",
    clamps: "Usage: camwise clamps <list|validate>",
    preferences: "Usage: camwise preferences <show|validate>",
    serve: "Usage: camwise serve [--port N]",
    init: "Usage: camwise init",
  };
  return specs[command] ?? topUsage();
}

// ---------------------------------------------------------------- argument parsing

/** A parse failure (an argparse error): a usage error, exit
 * 1, with the usage text for the failing command. */
class UsageError extends Error {
  readonly usage: string;
  constructor(message: string, usage: string) {
    super(message);
    this.usage = usage;
  }
}

/** A --help request: print the usage to stdout, exit 0. */
class HelpExit extends Error {
  readonly text: string;
  constructor(text: string) {
    super("help");
    this.text = text;
  }
}

type FlagKind = "bool" | "string" | "number" | "int";

interface FlagSpec {
  long: string;
  aliases?: string[];
  kind: FlagKind;
  dest: string;
  choices?: string[];
  default?: unknown;
}

interface CommandSpec {
  positionals: { name: string; choices?: string[] }[];
  flags: FlagSpec[];
}

const COMMON_FLAGS: FlagSpec[] = [
  { long: "json", kind: "bool", dest: "json" },
  { long: "config", kind: "string", dest: "config" },
];

const COMMAND_SPECS: Record<string, CommandSpec> = {
  plan: {
    positionals: [{ name: "step" }],
    flags: [
      ...COMMON_FLAGS,
      { long: "out", aliases: ["-o"], kind: "string", dest: "out", default: null },
      { long: "parts", kind: "string", dest: "parts", default: null },
      { long: "mode", kind: "string", dest: "mode", choices: ["full", "check", "dxf", "manifest"], default: "full" },
      { long: "only", kind: "string", dest: "only", default: "" },
      { long: "min-tool", kind: "number", dest: "min-tool", default: 0 },
      { long: "material", kind: "string", dest: "material", default: null },
      { long: "plan", kind: "string", dest: "plan", default: "" },
      { long: "auto", kind: "bool", dest: "auto" },
      { long: "orient-choice", kind: "string", dest: "orient-choice", default: null },
      { long: "no-embed", kind: "bool", dest: "no-embed" },
    ],
  },
  check: {
    positionals: [{ name: "step" }],
    flags: [
      ...COMMON_FLAGS,
      { long: "parts", kind: "string", dest: "parts", default: null },
      { long: "only", kind: "string", dest: "only", default: "" },
      { long: "min-tool", kind: "number", dest: "min-tool", default: 0 },
      { long: "material", kind: "string", dest: "material", default: null },
      { long: "plan", kind: "string", dest: "plan", default: "" },
      { long: "auto", kind: "bool", dest: "auto" },
      { long: "orient-choice", kind: "string", dest: "orient-choice", default: null },
      // Hidden (mldxf.py: the check subparser defines --mode
      // with default "check"; main() forces "check" anyway).
      { long: "mode", kind: "string", dest: "mode", choices: ["full", "check", "dxf", "manifest"], default: "check" },
    ],
  },
  job: { positionals: [{ name: "job_dir" }], flags: [...COMMON_FLAGS] },
  rerun: { positionals: [{ name: "job_dir" }], flags: [...COMMON_FLAGS] },
  guides: { positionals: [{ name: "job_dir" }], flags: [...COMMON_FLAGS] },
  toolpaths: { positionals: [{ name: "job_dir" }], flags: [...COMMON_FLAGS] },
  "validate-job": { positionals: [{ name: "job_dir" }], flags: [...COMMON_FLAGS] },
  geometry: { positionals: [{ name: "job_dir" }], flags: [...COMMON_FLAGS] },
  "build-view3d": {
    positionals: [],
    flags: [...COMMON_FLAGS, { long: "force", kind: "bool", dest: "force" }],
  },
  gcode: {
    positionals: [{ name: "job_dir" }],
    flags: [
      ...COMMON_FLAGS,
      { long: "post", kind: "string", dest: "post", default: null },
      { long: "verify", kind: "bool", dest: "verify" },
    ],
  },
  sim: {
    positionals: [{ name: "job_dir" }],
    flags: [
      ...COMMON_FLAGS,
      { long: "verify", kind: "bool", dest: "verify" },
      { long: "seek", kind: "bool", dest: "seek" },
      { long: "move", kind: "int", dest: "move", default: null },
      { long: "time", kind: "number", dest: "time", default: null },
    ],
  },
  machine: {
    positionals: [{ name: "action", choices: ["show", "validate"] }],
    flags: [...COMMON_FLAGS],
  },
  tools: {
    positionals: [{ name: "action", choices: ["list", "validate"] }],
    flags: [...COMMON_FLAGS],
  },
  clamps: {
    positionals: [{ name: "action", choices: ["list", "validate"] }],
    flags: [...COMMON_FLAGS],
  },
  preferences: {
    positionals: [{ name: "action", choices: ["show", "validate"] }],
    flags: [...COMMON_FLAGS],
  },
  serve: {
    positionals: [],
    flags: [...COMMON_FLAGS, { long: "port", kind: "int", dest: "port", default: 3000 }],
  },
  init: { positionals: [], flags: [...COMMON_FLAGS] },
};

interface ParsedInvocation {
  command: string | null;
  json: boolean;
  configPath: string | null;
  version: boolean;
  args: Record<string, unknown>;
}

function parseNumber(raw: string, flag: string, kind: "int" | "number"): number {
  const n = kind === "int" ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
  if ((kind === "int" && !/^-?\d+$/.test(raw)) || Number.isNaN(n)) {
    const word = kind === "int" ? "int" : "float";
    throw new UsageError(`argument --${flag}: invalid ${word} value: '${raw}'`, "");
  }
  return n;
}

function parseArgs(argv: string[]): ParsedInvocation {
  let jsonGlobal = false;
  let configGlobal: string | null = null;
  let version = false;
  let command: string | null = null;
  let i = 0;

  // The globals before the subcommand (--json / --config /
  // --version), then the command name.
  while (i < argv.length) {
    const tok = argv[i]!;
    if (tok === "--") {
      i++;
      break;
    }
    if (tok === "-h" || tok === "--help") throw new HelpExit(topUsage());
    if (tok === "--version") {
      version = true;
      i++;
      continue;
    }
    if (tok === "--json") {
      jsonGlobal = true;
      i++;
      continue;
    }
    if (tok === "--config") {
      if (i + 1 >= argv.length) {
        throw new UsageError("argument --config: expected one argument", topUsage());
      }
      configGlobal = argv[i + 1]!;
      i += 2;
      continue;
    }
    if (tok.startsWith("--config=")) {
      configGlobal = tok.slice("--config=".length);
      i++;
      continue;
    }
    if (tok.startsWith("-") && tok !== "-") {
      throw new UsageError(`unrecognized arguments: ${tok}`, topUsage());
    }
    command = tok;
    i++;
    break;
  }

  const args: Record<string, unknown> = {};
  if (command === null) {
    return { command: null, json: jsonGlobal, configPath: configGlobal, version, args };
  }
  const spec = COMMAND_SPECS[command];
  if (spec === undefined) {
    throw new UsageError(
      `argument <command>: invalid choice: '${command}' (choose from ${CLI_COMMANDS.map((c) => `'${c.name}'`).join(", ")})`,
      topUsage(),
    );
  }
  const usage = commandUsage(command);
  const flagByToken = new Map<string, FlagSpec>();
  for (const f of spec.flags) {
    flagByToken.set(`--${f.long}`, f);
    for (const a of f.aliases ?? []) flagByToken.set(a, f);
  }
  const positionals: string[] = [];
  const unknown: string[] = [];
  let jsonCmd = false;
  let configCmd: string | null = null;
  let seenDashDash = false;
  while (i < argv.length) {
    const tok = argv[i]!;
    if (!seenDashDash && tok === "--") {
      seenDashDash = true;
      i++;
      continue;
    }
    if (!seenDashDash && (tok === "-h" || tok === "--help")) throw new HelpExit(usage);
    if (!seenDashDash && tok.startsWith("-") && tok !== "-") {
      const eq = tok.indexOf("=");
      const name = eq === -1 ? tok : tok.slice(0, eq);
      const spec2 = flagByToken.get(name);
      if (spec2 === undefined) {
        unknown.push(tok);
        i++;
        continue;
      }
      if (spec2.kind === "bool") {
        if (eq !== -1) {
          throw new UsageError(`argument --${spec2.long}: ignored explicit argument '${tok.slice(eq + 1)}'`, usage);
        }
        setFlag(spec2, true);
        i++;
        continue;
      }
      let raw: string;
      if (eq !== -1) {
        raw = tok.slice(eq + 1);
        i++;
      } else {
        if (i + 1 >= argv.length) {
          throw new UsageError(`argument --${spec2.long}: expected one argument`, usage);
        }
        raw = argv[i + 1]!;
        i += 2;
      }
      if (spec2.kind === "string") {
        if (spec2.choices !== undefined && !spec2.choices.includes(raw)) {
          throw new UsageError(
            `argument --${spec2.long}: invalid choice: '${raw}' (choose from ${spec2.choices.map((c) => `'${c}'`).join(", ")})`,
            usage,
          );
        }
        setFlag(spec2, raw);
      } else {
        try {
          setFlag(spec2, parseNumber(raw, spec2.long, spec2.kind));
        } catch (e) {
          if (e instanceof UsageError) throw new UsageError(e.message, usage);
          throw e;
        }
      }
      continue;
    }
    positionals.push(tok);
    i++;
  }
  function setFlag(f: FlagSpec, value: unknown): void {
    if (f.dest === "json") jsonCmd = value === true;
    else if (f.dest === "config") configCmd = value as string;
    else args[f.dest] = value;
  }
  if (unknown.length > 0) {
    throw new UsageError(`unrecognized arguments: ${unknown.join(" ")}`, usage);
  }
  if (positionals.length < spec.positionals.length) {
    const missing = spec.positionals.slice(positionals.length).map((p) => p.name);
    throw new UsageError(`the following arguments are required: ${missing.join(", ")}`, usage);
  }
  if (positionals.length > spec.positionals.length) {
    throw new UsageError(
      `unrecognized arguments: ${positionals.slice(spec.positionals.length).join(" ")}`,
      usage,
    );
  }
  spec.positionals.forEach((p, idx) => {
    const value = positionals[idx]!;
    if (p.choices !== undefined && !p.choices.includes(value)) {
      throw new UsageError(
        `argument ${p.name}: invalid choice: '${value}' (choose from ${p.choices.map((c) => `'${c}'`).join(", ")})`,
        usage,
      );
    }
    args[p.name] = value;
  });
  for (const f of spec.flags) {
    if (f.dest !== "json" && f.dest !== "config" && !(f.dest in args) && f.default !== undefined) {
      args[f.dest] = f.default;
    }
  }
  return {
    command,
    // Subcommand values win when present (mldxf.py
    // _merge_globals).
    json: jsonCmd || jsonGlobal,
    configPath: configCmd ?? configGlobal,
    version,
    args,
  };
}

// ---------------------------------------------------------------- entry point

/** What invokeCli returns: the exit code, the JSON envelope
 * body (set when --json was given — exactly what the CLI
 * prints on stdout), the human stdout text (set in human
 * mode), and the stderr text (usage errors, the ERROR line,
 * and a traceback). main() prints each part to its stream.
 * The server (V4.10 slice C) calls invokeCli in-process and
 * uses only code + body — it always passes --json, so body
 * is the envelope and human/stderr are null for its calls. */
export interface InvokeResult {
  code: number;
  body: any | null;
  human: string | null;
  stderr: string | null;
}

/** Options for an in-process invocation (the server): a home
 * override (the server's resolved home, or a temp home for
 * validate-then-save), a cancellation signal for a background
 * run, and a progress sink for the run's progress lines. The
 * CLI passes none of these. */
export interface InvokeOptions {
  home?: string;
  signal?: AbortSignal | null;
  onProgress?: (line: string) => void;
}

/** Run one CLI invocation and return its outcome instead of
 * printing it and exiting: the same parsing, context, handler
 * dispatch, envelope, and exit codes as main(), factored out
 * so the server can call the CLI in-process (V4.10 slice C).
 * A run's AbortSignal (opts.signal) threads into the
 * pipeline stages and the execution envelopes; a progress
 * sink (opts.onProgress) captures the run's progress lines
 * (see model/progress.ts). */
export async function invokeCli(
  argv: string[] = process.argv.slice(2),
  opts: InvokeOptions = {},
): Promise<InvokeResult> {
  let invocation: ParsedInvocation;
  try {
    invocation = parseArgs(argv);
  } catch (e) {
    if (e instanceof HelpExit) {
      return { code: 0, body: null, human: e.text, stderr: null };
    }
    if (e instanceof UsageError) {
      if (argv.includes("--json")) {
        return {
          code: 1,
          body: { ok: false, error: "usage_error", message: e.message },
          human: null,
          stderr: null,
        };
      }
      return {
        code: 1,
        body: null,
        human: null,
        stderr: `${e.usage}\nERROR: usage_error: ${e.message}`,
      };
    }
    throw e;
  }
  if (invocation.version) {
    return {
      code: 0,
      body: null,
      human: `camwise ${CAMWISE_VERSION} (camwise CLI, V4.7)`,
      stderr: null,
    };
  }
  if (invocation.command === null) {
    return {
      code: 1,
      body: null,
      human: null,
      stderr:
        `${topUsage()}\n` +
        `ERROR: usage_error: a command is required (${COMMAND_NAMES})`,
    };
  }
  const json = invocation.json;
  try {
    // The check subcommand has no --mode of its own.
    if (invocation.command === "check") invocation.args["mode"] = "check";
    // Rerun refuses --config before anything parses it: the
    // snapshot is authoritative, and a --config here would
    // silently change the rerun's inputs.
    if (invocation.command === "rerun" && invocation.configPath !== null) {
      if (!existsSync(invocation.configPath)) {
        throw new CamwiseError("config_file_not_found", `config file not found: ${invocation.configPath}`, 1);
      }
      throw new CamwiseError(
        "rerun_config_override",
        "rerun replays the job's recorded config snapshot — --config is not accepted on rerun (the snapshot's config file is what the rerun uses)",
        1,
      );
    }
    const base = buildCommandContext({ json, configPath: invocation.configPath });
    const ctx: CmdCtx = {
      ...base,
      home: opts.home ?? base.home,
      signal: opts.signal ?? null,
    };
    const cmd = findCommand(invocation.command);
    if (cmd === undefined) {
      throw new CamwiseError("usage_error", `unknown command: ${invocation.command}`, 1);
    }
    const result = opts.onProgress
      ? await runWithProgressSink(opts.onProgress, () => cmd.handler(ctx, invocation.args))
      : await cmd.handler(ctx, invocation.args);
    if (result.noEnvelope) {
      return { code: result.exitCode ?? 0, body: null, human: null, stderr: null };
    }
    if (json) {
      return {
        code: result.exitCode ?? 0,
        body: { ok: true, ...result.payload },
        human: null,
        stderr: null,
      };
    }
    return {
      code: result.exitCode ?? 0,
      body: null,
      human: result.human !== "" ? result.human : null,
      stderr: null,
    };
  } catch (e) {
    if (e instanceof CamwiseError) {
      if (json) {
        return {
          code: e.exitCode,
          body: { ok: false, error: e.errorName, message: e.message },
          human: null,
          stderr: null,
        };
      }
      return {
        code: e.exitCode,
        body: null,
        human: null,
        stderr: `ERROR: ${e.errorName}: ${e.message}`,
      };
    }
    // A bug in this CLI — exit 2, traceback.
    const name = e instanceof Error ? e.constructor.name : "Error";
    const message = e instanceof Error ? e.message : String(e);
    const stack = e instanceof Error ? (e.stack ?? message) : message;
    if (json) {
      return {
        code: 2,
        body: { ok: false, error: "internal_error", message: `${name}: ${message}` },
        human: null,
        stderr: stack,
      };
    }
    return {
      code: 2,
      body: null,
      human: null,
      stderr: `${stack}\nERROR: internal_error: ${name}: ${message}`,
    };
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { code, body, human, stderr } = await invokeCli(argv);
  if (body !== null) console.log(JSON.stringify(body));
  else if (human !== null) console.log(human);
  if (stderr !== null) console.error(stderr);
  return code;
}
