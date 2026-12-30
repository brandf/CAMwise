// scripts/setup.ts — first-run setup + preflight
// (v429brepfirstrun, V5 ship blocker (a)).
//
//   bun scripts/setup.ts              install pinned deps
//                                     (bun install in the repo
//                                     root), then verify
//   bun scripts/setup.ts --check-only verify only, install
//                                     nothing
//
// Verification is the design preflight: brepjs (pinned in
// package.json) loads and registers over the one CAMwise
// occt-wasm kernel (lib/design preflightDesign). That is
// the exact path the Dec 29 live session found broken — a
// stale install without brepjs made `camwise init` die raw
// and the design loop report a misleading
// design_program_invalid. Now: non-design entry points work
// without brepjs, design entry points refuse
// design_dependency_missing with the remedy, and this
// script is the documented/scripted way to a working tree:
// shipped tree + setup = init, design edit, and handoff
// with no sibling-node_modules copy and no NODE_PATH.
//
// Exit codes: 0 verified; 1 named refusal
// (design_dependency_missing / install failure), remedy in
// the message.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { preflightDesign } from "../lib/design/index.ts";
import { CamwiseError } from "../lib/model/index.ts";

const repoRoot = resolve(import.meta.dir, "..");
const checkOnly = process.argv.includes("--check-only");

if (!checkOnly) {
  console.log(`setup: bun install (pinned dependencies) in ${repoRoot} ...`);
  const install = spawnSync(process.execPath, ["install"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (install.status !== 0) {
    console.error(
      "setup: bun install failed — check the error above, fix it, " +
        "and re-run `bun scripts/setup.ts`.",
    );
    process.exit(1);
  }
}

// The design module loads brepjs lazily (first design use),
// so importing it here cannot die raw on a stale tree —
// preflightDesign() is where an absent brepjs refuses by
// name, after the install above has had its chance.
try {
  const result = await preflightDesign();
  console.log(
    `setup: brepjs ${result.brepjs_version} loaded, kernel ` +
      `${result.kernel} — design edit + handoff ready. ` +
      "Next: `bun camwise.ts init` (once), then plan/design via CLI or MCP.",
  );
} catch (e) {
  if (e instanceof CamwiseError) {
    console.error(`setup: ${e.errorName}: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
