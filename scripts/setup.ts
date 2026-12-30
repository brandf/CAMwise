// scripts/setup.ts — first-run setup + preflight
// (v429brepfirstrun, V5 ship blocker (a);
// v429setuppreflight, hill-climb R1 major).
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
// Post-install verification runs in a FRESH child process
// (this script re-spawned with --check-only), never as a
// same-process import after install (v429setuppreflight):
// on a clean tree the parent process starts before
// node_modules exists, and Bun's module resolution from
// that start state still answered "Cannot find package
// 'brepjs'" after the child `bun install` had installed
// it — setup exited 1 on first run, with a remedy pointing
// at the command that had just failed. A fresh
// --check-only process in the same tree passes. For the
// same reason the install path imports nothing from lib/
// (design/ -> kernel/ -> occt-wasm is loaded only inside
// the --check-only process, by dynamic import below).
//
// Exit codes: 0 verified; 1 named refusal
// (design_dependency_missing / install failure), remedy in
// the message. A verification failure after a successful
// install carries new information (what to check), never a
// bare re-run of the command that just failed.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const checkOnly = process.argv.includes("--check-only");
// Internal: set on the fresh child spawned after install,
// so its failure remedy can say what an unchanged re-run
// would not fix. Not a user-facing mode on its own.
const afterInstall = process.argv.includes("--after-install");

if (!checkOnly) {
  console.log(`setup: bun install (pinned dependencies) in ${repoRoot} ...`);
  const install = spawnSync(process.execPath, ["install"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (install.status !== 0) {
    console.error(
      "setup: bun install failed — check the error above " +
        "(registry/network access is the usual cause on a first " +
        "run), fix it, and re-run `bun scripts/setup.ts`.",
    );
    process.exit(1);
  }
  console.log(
    "setup: install complete — verifying brepjs + kernel in a " +
      "fresh process ...",
  );
  const verify = spawnSync(
    process.execPath,
    [resolve(import.meta.dir, "setup.ts"), "--check-only", "--after-install"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  process.exit(verify.status ?? 1);
}

// --check-only: this process started with node_modules in
// its final state, so loading the design module here
// resolves against what is actually installed. The design
// module loads brepjs lazily (first design use), so
// importing it cannot die raw on a stale tree —
// preflightDesign() is where an absent brepjs refuses by
// name.
const { preflightDesign } = await import("../lib/design/index.ts");
const { CamwiseError } = await import("../lib/model/index.ts");
try {
  const result = await preflightDesign();
  console.log(
    `setup: brepjs ${result.brepjs_version} loaded, kernel ` +
      `${result.kernel} — design edit + handoff ready. ` +
      "Next: `bun camwise.ts init` (once), then plan/design via CLI or MCP.",
  );
} catch (e) {
  if (e instanceof CamwiseError) {
    if (afterInstall && e.errorName === "design_dependency_missing") {
      // The generic remedy ("run bun install / setup") is
      // the command that just ran; replace it with what to
      // check. dependencyMissing() in lib/design puts the
      // detail before " Remedy: " — keep the detail, drop
      // the circular remedy.
      const detail = e.message.split(" Remedy: ")[0];
      console.error(
        `setup: ${e.errorName}: ${detail}. bun install completed ` +
          "and verification ran in a fresh process, so re-running " +
          "setup unchanged will not fix this. Check: " +
          `node_modules/brepjs exists in ${repoRoot} and ` +
          "package.json still pins brepjs; registry/network " +
          "access during the install above (warnings scroll " +
          "past). Then delete node_modules (and bun.lock if it " +
          "was regenerated without brepjs) and re-run " +
          "`bun scripts/setup.ts`, or fix the cause and re-verify " +
          "with `bun scripts/setup.ts --check-only`.",
      );
    } else {
      console.error(`setup: ${e.errorName}: ${e.message}`);
    }
    process.exit(1);
  }
  throw e;
}
