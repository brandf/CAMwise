// app/cli.ts — the CLI command surface (V4_SCOPE.md §3.3).
//
// The CLI is a headless alternative to the web, over the same
// library: every command below calls a pipeline or execution
// stage (or a library read) and renders the result. The command
// names, their order, and their exit codes are the Python
// CLI's (mldxf.py) — the V4 CLI is a port, not a redesign, so
// scripts and the server's subprocess calls keep working.
//
// Exit codes: 0 success; 1 a named CamwiseError (the JSON
// envelope carries the name); 2 internal_error. --json prints
// exactly one JSON object on stdout (the CliEnvelope from
// model/errors.ts) — the human-readable form goes to stderr,
// never stdout, so --json output stays parseable.
//
// This file is the command table only — the handlers land in
// V4.7 (config / job-model / CLI port). The table is written so
// the port can fill it in without changing a caller: a command
// is a name, a one-line description, and a handler.

import { CamwiseError } from "../model/index.ts";

/** A CLI command: its name, what it does, and its handler.
 * The handler receives the raw argv after the command name
 * and returns the process exit code. */
export interface CliCommand {
  name: string;
  description: string;
  handler: (argv: string[]) => Promise<number>;
}

/** A handler that is not ported yet — it fails with
 * internal_error, never with a fake success. */
export function unportedCommand(name: string): CliCommand["handler"] {
  return async () => {
    throw new CamwiseError("internal_error", `CLI command ${name} lands in V4.7 (config / job-model / CLI port)`);
  };
}

/** The 17 commands, in mldxf.py's order. */
export const CLI_COMMANDS: CliCommand[] = [
  { name: "plan", description: "Run the full pipeline on a STEP and write a job.", handler: unportedCommand("plan") },
  { name: "check", description: "Check a STEP / job for plan-ability without writing a job.", handler: unportedCommand("check") },
  { name: "job", description: "Show a job's summary.", handler: unportedCommand("job") },
  { name: "rerun", description: "Re-run a job's stages after its inputs changed.", handler: unportedCommand("rerun") },
  { name: "guides", description: "Place clamps and prove the contact balance for a job.", handler: unportedCommand("guides") },
  { name: "toolpaths", description: "Generate toolpaths for a job.", handler: unportedCommand("toolpaths") },
  { name: "validate-job", description: "Validate a job file against the job model.", handler: unportedCommand("validate-job") },
  { name: "geometry", description: "Dump a job's layer geometry as JSON.", handler: unportedCommand("geometry") },
  { name: "build-view3d", description: "Build the 3D view data for a job.", handler: unportedCommand("build-view3d") },
  { name: "gcode", description: "Post G-code for a job (and verify it).", handler: unportedCommand("gcode") },
  { name: "sim", description: "Simulate a job's toolpaths.", handler: unportedCommand("sim") },
  { name: "machine", description: "Show the home's machine library.", handler: unportedCommand("machine") },
  { name: "tools", description: "Show the home's tools library.", handler: unportedCommand("tools") },
  { name: "clamps", description: "Show the home's clamps library.", handler: unportedCommand("clamps") },
  { name: "preferences", description: "Show the home's preferences.", handler: unportedCommand("preferences") },
  { name: "serve", description: "Serve the job-prep website.", handler: unportedCommand("serve") },
  { name: "init", description: "Initialise a home directory.", handler: unportedCommand("init") },
];

/** Look a command up by name. */
export function findCommand(name: string): CliCommand | undefined {
  return CLI_COMMANDS.find((c) => c.name === name);
}
