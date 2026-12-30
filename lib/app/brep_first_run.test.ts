// lib/app/brep_first_run.test.ts — V5 ship blocker (a)
// (v429brepfirstrun): clean first-run when brepjs is absent.
//
// Verify-first on base v4 5d2f8975: package.json pins
// brepjs 20.32.3 but a stale/absent install (Dec 29 live
// session: v4 node_modules had occt-wasm, no brepjs) made
// EVERY entry point die raw — measured in this worktree
// with node_modules/brepjs moved aside:
//   MLDXF_HOME=<scratch> bun camwise.ts init --json
//   -> rc=1 "error: Cannot find package 'brepjs' from
//      .../lib/design/run_program.ts"
// Root cause: camwise.ts -> lib/app/cli.ts -> commands.ts
// -> design_edit.ts/design_handoff.ts -> design/index.ts
// -> run_program.ts, which STATICALLY imports brepjs;
// camwise-mcp.ts reaches the same chain via mcp.ts. So
// init / MCP tools/list / readJob / plan all require a
// design-only dependency, and a design call in that state
// surfaces raw module-not-found (or, when the program
// resolves a different brepjs copy, a misleading
// design_program_invalid "brepjs kernel not initialized").
//
// Contract this leg pins (M2 implements it):
//   1. brepjs absent: non-design entry points work —
//      `camwise init` in a clean home succeeds and the MCP
//      server answers initialize + tools/list.
//   2. brepjs absent: design entry points
//      (editDesignProgram, sendDesignToJobPrep) refuse with
//      the NAMED CamwiseError design_dependency_missing
//      carrying the remedy (bun install / setup), never raw
//      module-not-found, never design_program_invalid.
//   3. Setup preflight: scripts/setup.ts --check-only
//      verifies brepjs + kernel init and reports by name;
//      absent -> design_dependency_missing + remedy, rc 1;
//      present -> ok with the pinned brepjs version.
//   4. brepjs present: preflightDesign() loads brepjs,
//      registers it over the one CAMwise kernel
//      (OcctWasmAdapter.fromKernel) and reports ok. The
//      present-brepjs design edit + handoff e2e legs are
//      design_edit.test.ts / design_handoff.test.ts.
//
// Absent simulation: copy the shipped tree (lib, scripts,
// entry points, examples) into scratch and symlink
// node_modules entries EXCEPT brepjs — the Dec 29 stale
// install, reproduced. Subprocesses run the copied tree.
//
// v429setuppreflight (hill-climb R1 major): setup on a
// CLEAN tree (archive, no node_modules) exited 1 —
// `bun install` inside setup succeeded (brepjs 20.32.3
// installed, dist present) but the same-process lazy
// import afterwards still refused design_dependency_
// missing "Cannot find package 'brepjs'" (Bun resolution
// state from process start, before node_modules existed;
// a fresh `--check-only` process in the same tree passes).
// The printed remedy was re-running the command that had
// just failed. Contract pinned below:
//   5. Clean tree: `bun scripts/setup.ts` exits 0 —
//      post-install verification runs in a FRESH child
//      process (spawned `--check-only`), never a
//      same-process import after install — and `init`
//      then succeeds. (Install runs only inside the
//      scratch copy; the shared bun install cache is
//      reused, so this leg proves process/resolution
//      behavior, not registry reachability.)
//   6. Verification still failing after a successful
//      install refuses by name with NEW information
//      (fresh-process check, node_modules/brepjs /
//      registry checks) — never a bare "re-run the
//      command that just failed" remedy.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/brep_first_run.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const ROOT = join(SCRATCH_ROOT, `v429brepfirstrun-${process.pid}`);
const ABSENT = join(ROOT, "absent-tree");
const CLEAN = join(ROOT, "clean-tree");
const NO_BREP_PIN = join(ROOT, "no-brep-pin-tree");
const HOME = join(ROOT, "home");
const STATE = join(ROOT, "agent-state");

function run(
  args: string[],
  opts: {
    cwd?: string; input?: string; env?: Record<string, string>;
    timeout?: number;
  } = {},
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, args, {
    cwd: opts.cwd ?? ABSENT,
    input: opts.input,
    encoding: "utf-8",
    timeout: opts.timeout ?? 120_000,
    env: {
      ...process.env,
      TMPDIR: SCRATCH_ROOT,
      MLDXF_HOME: HOME,
      CAMWISE_AGENT_STATE_DIR: STATE,
      ...opts.env,
    },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Shipped tree, minus tests/bench weight the entry points
 * never load — and minus node_modules: what a fresh
 * archive/clone looks like before setup. */
function copyShippedTree(dest: string): void {
  mkdirSync(dest, { recursive: true });
  cpSync(join(REPO, "lib"), join(dest, "lib"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.ts"),
  });
  cpSync(join(REPO, "scripts"), join(dest, "scripts"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.ts"),
  });
  for (const f of readdirSync(REPO)) {
    if (
      f === "camwise.ts" || f === "camwise-mcp.ts" ||
      f === "package.json" || f === "bun.lock" ||
      f.endsWith(".example.json") ||
      f === "tool-crib.default.json"
    ) {
      cpSync(join(REPO, f), join(dest, f));
    }
  }
  expect(existsSync(join(dest, "node_modules"))).toBe(false);
}

beforeAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(STATE, { recursive: true });
  copyShippedTree(ABSENT);
  // Stale install: every dependency present except brepjs.
  const nm = join(REPO, "node_modules");
  expect(existsSync(join(nm, "brepjs"))).toBe(true);
  mkdirSync(join(ABSENT, "node_modules"), { recursive: true });
  for (const entry of readdirSync(nm)) {
    if (entry === "brepjs" || entry === ".bin") continue;
    symlinkSync(join(nm, entry), join(ABSENT, "node_modules", entry), "dir");
  }
  expect(existsSync(join(ABSENT, "node_modules", "brepjs"))).toBe(false);
  expect(existsSync(join(ABSENT, "node_modules", "occt-wasm"))).toBe(true);
});

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("clean first-run with brepjs absent (v429brepfirstrun)", () => {
  test("camwise init succeeds in a clean home", () => {
    const r = run(["camwise.ts", "init", "--json"]);
    expect(r.stderr).not.toContain("Cannot find package 'brepjs'");
    expect(r.status).toBe(0);
    const payload = JSON.parse(r.stdout) as { ok: boolean };
    expect(payload.ok).toBe(true);
    expect(existsSync(join(HOME, "machine.json"))).toBe(true);
  }, 120_000);

  test("MCP initialize + tools/list answer without brepjs", () => {
    const frames = [
      {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: {
          protocolVersion: "2025-06-18", capabilities: {},
          clientInfo: { name: "t", version: "0" },
        },
      },
    ];
    // tools/list needs the issued session id, so drive it in
    // two steps through a small stdio client in the tree.
    writeFileSync(join(ABSENT, "mcp-probe.ts"), `
const proc = Bun.spawn([process.execPath, "camwise-mcp.ts", "--stdio"], {
  cwd: import.meta.dir, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  env: process.env,
});
const reader = proc.stdout.getReader();
const decoder = new TextDecoder();
let buf = "";
async function nextFrame(): Promise<any> {
  for (;;) {
    const nl = buf.indexOf("\\n");
    if (nl >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      if (line.trim()) return JSON.parse(line);
      continue;
    }
    const { value, done } = await reader.read();
    if (done) throw new Error("mcp server closed stdout; buffered: " + buf);
    buf += decoder.decode(value, { stream: true });
  }
}
function send(frame: unknown): void {
  proc.stdin.write(JSON.stringify(frame) + "\\n");
}
send(${JSON.stringify(frames[0])});
const init = await nextFrame();
const sessionId = init.result?.sessionId;
send({ jsonrpc: "2.0", id: 2, method: "tools/list",
       params: { _meta: { sessionId } } });
const list = await nextFrame();
console.log(JSON.stringify({
  initError: init.error ?? null,
  tools: (list.result?.tools ?? []).map((t: any) => t.name),
  listError: list.error ?? null,
}));
proc.kill();
`);
    const r = run(["mcp-probe.ts"]);
    expect(r.stderr).not.toContain("Cannot find package 'brepjs'");
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!) as {
      initError: unknown; tools: string[]; listError: unknown;
    };
    expect(out.initError).toBeNull();
    expect(out.listError).toBeNull();
    expect(out.tools).toContain("readJob");
    expect(out.tools).toContain("editDesignProgram");
  }, 120_000);

  test("design edit + handoff refuse design_dependency_missing with remedy", () => {
    writeFileSync(join(ABSENT, "design-probe.ts"), `
import { editDesignProgram } from "./lib/app/design_edit.ts";
import { sendDesignToJobPrep } from "./lib/app/design_handoff.ts";
import { join } from "node:path";
const source = join(import.meta.dir, "part.brep.ts");
const program = 'import { box } from "brepjs";\\n' +
  'export const partName = "Part";\\n' +
  "export default function build() { return box(50, 40, 12); }\\n";
async function attempt(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
    return { ok: true };
  } catch (e: any) {
    return { ok: false, errorName: e?.errorName ?? null,
             name: e?.name ?? null, message: e?.message ?? String(e) };
  }
}
console.log(JSON.stringify({
  edit: await attempt(() => editDesignProgram(source, program, { author: "agent" })),
  handoff: await attempt(() => sendDesignToJobPrep(source, { author: "agent" })),
}));
`);
    // The handoff source must exist to reach the design path.
    writeFileSync(
      join(ABSENT, "part.brep.ts"),
      'import { box } from "brepjs";\n' +
        'export const partName = "Part";\n' +
        "export default function build() { return box(50, 40, 12); }\n",
    );
    const r = run(["design-probe.ts"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!) as {
      edit: { ok: boolean; errorName: string | null; message: string };
      handoff: { ok: boolean; errorName: string | null; message: string };
    };
    for (const leg of [out.edit, out.handoff]) {
      expect(leg.ok).toBe(false);
      expect(leg.errorName).toBe("design_dependency_missing");
      expect(leg.message).toContain("brepjs");
      expect(leg.message).toMatch(/bun install|setup/);
      expect(leg.message).not.toContain("design_program_invalid");
    }
  }, 120_000);

  test("setup --check-only names the missing dependency + remedy", () => {
    const r = run(["scripts/setup.ts", "--check-only"]);
    expect(r.status).toBe(1);
    const text = r.stdout + r.stderr;
    expect(text).toContain("design_dependency_missing");
    expect(text).toMatch(/bun install|bun run setup|scripts\/setup/);
  }, 120_000);
});

describe("preflight with brepjs present (v429brepfirstrun)", () => {
  test("preflightDesign loads brepjs and registers the one kernel", async () => {
    const design = (await import("../design/index.ts")) as Record<string, unknown>;
    expect(typeof design.preflightDesign).toBe("function");
    const result = await (design.preflightDesign as () => Promise<{
      ok: boolean; brepjs_version: string; kernel: string;
    }>)();
    expect(result.ok).toBe(true);
    expect(result.brepjs_version).toBe("20.32.3");
    expect(result.kernel).toBe("registered");
  }, 120_000);

  test("setup --check-only passes in the installed tree", () => {
    const r = run(["scripts/setup.ts", "--check-only"], { cwd: REPO });
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toContain("brepjs 20.32.3");
  }, 120_000);
});

describe("setup on a clean tree (v429setuppreflight)", () => {
  test("setup installs, verifies in a fresh process rc0, init ok", () => {
    copyShippedTree(CLEAN);
    const r = run(["scripts/setup.ts"], { cwd: CLEAN, timeout: 280_000 });
    const text = r.stdout + r.stderr;
    expect(text).not.toContain("design_dependency_missing");
    expect(r.status).toBe(0);
    expect(text).toMatch(/fresh process/i);
    expect(text).toContain("brepjs 20.32.3");
    expect(
      existsSync(join(CLEAN, "node_modules", "brepjs", "package.json")),
    ).toBe(true);
    const cleanHome = join(ROOT, "clean-home");
    const init = run(["camwise.ts", "init", "--json"], {
      cwd: CLEAN,
      env: { MLDXF_HOME: cleanHome },
    });
    expect(init.status).toBe(0);
    const payload = JSON.parse(init.stdout) as { ok: boolean };
    expect(payload.ok).toBe(true);
  }, 300_000);

  test("verify failure after install: named, fresh-process, non-circular remedy", () => {
    // Install succeeds but cannot provide brepjs (pin
    // removed): verification must still refuse by name,
    // in a fresh child process, with new information —
    // not "re-run the command that just failed".
    copyShippedTree(NO_BREP_PIN);
    const pkgPath = join(NO_BREP_PIN, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
      dependencies: Record<string, string>;
    };
    delete pkg.dependencies.brepjs;
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
    const r = run(["scripts/setup.ts"], {
      cwd: NO_BREP_PIN,
      timeout: 280_000,
    });
    const text = r.stdout + r.stderr;
    expect(r.status).toBe(1);
    expect(text).toContain("design_dependency_missing");
    expect(text).toMatch(/fresh process/i);
    expect(text).not.toContain("Remedy: run `bun install`");
    expect(text).toMatch(/node_modules\/brepjs|registry/i);
  }, 300_000);
});
