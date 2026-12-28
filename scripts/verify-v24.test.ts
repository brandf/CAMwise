// scripts/verify-v24.test.ts — V2.4 verification, ported to TS (§14).
//
// Runs the real container STEP (test/real_container.step) through the
// Bun CLI (`bun camwise.ts plan`) against throwaway homes and checks:
//
//   T1. test inventory (EM6.35 owned; D2.25 not owned): job.json
//       carries owned booleans on every plan's tools, `camwise job`
//       shows owned first with the not-owned warning, report.md
//       carries the inventory section. (EM3.17 is no longer in
//       any plan — B24 overcuts the narrow pocket with EM6.35,
//       so Plan A is EM6.35 + D2.25.)
//   T2. empty inventory: Plan A is exactly the no-inventory numbers
//       (2 tools / 14.0 min / 840.3 s), all tools owned:false, no
//       ranking change; the report says plainly that no inventory is
//       recorded instead of alarming about every tool.
//   T2b. V4 re-proof of the deleted direct-v1 parity check (T4): the
//       inventory changes NOTHING about the cut — the test-inventory
//       job and the empty-inventory job agree on every v1 key (owned
//       stripped), manifest.txt is byte-identical, the reports agree
//       once the inventory section is stripped, and the DXFs agree by
//       canonical signature (the independent checker, dxf-check.ts).
//   T3. rerun: after the live tools.json is changed to own everything,
//       `camwise rerun` keeps the same owned flags and the same report
//       inventory section (snapshot-derived).
//   T4. a plan needing an unowned tool is flagged, never dropped,
//       never failed (rc 0, complete job dir).
//
// Deleted with turd T4 (no v1 jobs in V4): the old T5 (a v1 job shows
// no owned info) — there are no v1 jobs to show; and the old T2b
// direct-v1 run (multi_part.py) — replaced by the T2b re-proof above.
//
// Work (homes + job dirs) goes under a mkdtemp dir; the path is
// printed so the evidence survives the run. Each test sets its own
// timeout — plan runs take a minute or two.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dxfSignature } from "./dxf-check.ts";

const REPO = join(import.meta.dir, "..");
const STEP = "test/real_container.step";
const BUN = process.execPath;

type Json = Record<string, any>;

const work = mkdtempSync(join(tmpdir(), "v24-verify-"));
console.log(`workdir: ${work}`);

async function run(argv: string[], envExtra: Record<string, string> = {}): Promise<{
  code: number;
  stdout: string;
  stderr: string;
}> {
  const proc = Bun.spawn(argv, {
    cwd: REPO,
    env: { ...process.env, ...envExtra },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function cli(home: string, ...args: string[]) {
  return run([BUN, "camwise.ts", ...args], { MLDXF_HOME: home });
}

function loadJson(path: string): Json {
  return JSON.parse(readFileSync(path, "utf-8"));
}

function planA(job: Json): Json {
  return job.tool_plan.plans[0];
}

function ownedFlags(plan: Json): Array<[string, boolean]> {
  return plan.tools.map((t: Json) => [t.id, t.owned]);
}

function stripOwned(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripOwned);
  if (obj !== null && typeof obj === "object") {
    return Object.fromEntries(
      Object.entries(obj as Record<string, unknown>)
        .filter(([k]) => k !== "owned")
        .map(([k, v]) => [k, stripOwned(v)]),
    );
  }
  return obj;
}

/** Job comparison ignoring per-run identity: created_at/job_id differ
 *  per run, the V2-owned flags are stripped for the v1-key view, and
 *  outputs are reduced to filenames — the §8 Q4 rule (per-run file
 *  hashes differ: exported STEPs are nondeterministic across
 *  processes, and report.md legitimately differs in the inventory
 *  section, which T2b compares separately below). */
function comparableJob(job: Json): Json {
  const { created_at: _c, job_id: _j, outputs, ...rest } = job;
  const out = stripOwned(rest) as Json;
  out.outputs = ((outputs ?? []) as unknown[])
    .map((o) =>
      typeof o === "string" ? o : ((o as Json).file ?? (o as Json).path ?? (o as Json).name ?? o),
    )
    .sort();
  // The snapshot records the home path and the tools library — both
  // differ by construction between the two jobs (different throwaway
  // homes, different inventories). Everything else in the snapshot
  // (cli_flags, machine, clamps, preferences) must agree.
  if (out.config_snapshot && typeof out.config_snapshot === "object") {
    delete out.config_snapshot.home;
    if (out.config_snapshot.libraries && typeof out.config_snapshot.libraries === "object") {
      delete out.config_snapshot.libraries.tools;
    }
  }
  return out;
}

const EM635 = { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" };
const EM317 = { id: "EM3.17", kind: "endmill", dia_mm: 3.175, native_label: "1/8in" };
const D225 = { id: "D2.25", kind: "drill", dia_mm: 2.25, native_label: "2.25 mm" };

async function makeHome(home: string, toolsEntries: Json[]): Promise<void> {
  const r = await cli(home, "init");
  expect(r.code).toBe(0);
  writeFileSync(join(home, "tools.json"), JSON.stringify({ version: 1, tools: toolsEntries }, null, 2) + "\n");
  const v = await cli(home, "tools", "validate");
  expect(v.code).toBe(0);
}

const homeTest = join(work, "home_test");
const homeEmpty = join(work, "home_empty");
const jobTest = join(work, "job_test");
const jobEmpty = join(work, "job_empty");

let planStdoutTest = "";
let planStdoutEmpty = "";

describe("verify_v24 — inventory-aware plan display", () => {
  test(
    "T1 test inventory: only EM6.35 owned",
    async () => {
      await makeHome(homeTest, [EM635]);
      const r = await cli(homeTest, "plan", STEP, "-o", jobTest, "--auto");
      planStdoutTest = r.stdout + r.stderr;
      expect(r.code).toBe(0);
      const job = loadJson(join(jobTest, "job.json"));
      const pa = planA(job);
      // Tool order is first-use order: the facing runs EM6.35 first.
      // B24 (2f02bc2): Plan A is EM6.35 + D2.25, 2 changes, 840.3 s (821.8 + 20.5 E1 facing, V4.24 E1 — measured on the rebased branch; corpus-b7 M3 re-pin 842.5 -> 840.3, -2.2 facing)
      // — the narrow pocket is overcut with EM6.35 (0.66 mm/side),
      // so EM3.17 is in no plan.
      expect(pa.tools.map((t: Json) => t.id)).toEqual(["EM6.35", "D2.25"]);
      expect(pa.tools.length).toBe(2);
      expect(pa.tool_changes).toBe(2);
      expect(Math.abs(pa.total_seconds / 60 - 13.5)).toBeLessThan(0.05); // v428fullpassadjudicate: 814.7 -> 811.3 (-2.2 nestdefault nested layout, -1.2 chipthinning feed-up); v428fullpassh2pins: 811.3 -> 811.0 (v428estimatorisland island contour at wallOff, annulus contour -0.281)
      expect(ownedFlags(pa)).toEqual([
        ["EM6.35", true],
        ["D2.25", false],
      ]);
      const allTools = job.tool_plan.plans.flatMap((p: Json) => p.tools);
      expect(allTools.length).toBeGreaterThan(0);
      expect(allTools.every((t: Json) => typeof t.owned === "boolean")).toBe(true);
      // Ranking untouched: Plan A 840.3 s, B 14.2 min, C 15.6 min (V4.24 E1: +20.5 s facing on A; B 854.0, C 938.2 measured on the rebased branch; corpus-b7 M3 re-pin 842.5 -> 840.3; M5 re-pin B 14.3 -> 14.2, C 15.7 -> 15.6 — M3 moves B/C with A).
      // v426exitanchor re-pin (travel only, pocket exit innermost-ring march + miter entries; measured fresh harness plans): 840.3 -> 840.4; v426tabbedbottom: -> 844.6 (+4.2 tabbed-bottom verticals, B/C minutes likewise).
      expect(Math.abs(pa.total_seconds - 811.0)).toBeLessThan(0.01); // v428fullpassadjudicate: 814.7 -> 811.3 (-2.2 nestdefault, -1.2 chipthinning; shelf 813.5 measured); v428fullpassh2pins: -> 811.0 (v428estimatorisland)
      expect(Math.abs(job.tool_plan.plans[1].total_seconds / 60 - 13.8)).toBeLessThan(0.05); // v428adaptivedefault
      expect(Math.abs(job.tool_plan.plans[2].total_seconds / 60 - 15.2)).toBeLessThan(0.05); // v428adaptivedefault

      const j = await cli(homeTest, "job", jobTest);
      expect(j.code).toBe(0);
      const planALine = j.stdout.split("\n").find((ln) => ln.trim().startsWith("Plan A:"));
      expect(planALine).toBeDefined();
      expect(planALine!.indexOf("End Mill 1/4in")).toBeLessThan(planALine!.indexOf("Drill 2.25 mm"));
      expect(j.stdout).toContain("not in your inventory — check before you cut");
      expect(j.stdout).toContain("flagged, not dropped");

      const jj = await cli(homeTest, "job", "--json", jobTest);
      expect(jj.code).toBe(0);
      const jjob = JSON.parse(jj.stdout).job;
      expect(ownedFlags(planA(jjob))).toEqual([
        ["EM6.35", true],
        ["D2.25", false],
      ]);

      const report = readFileSync(join(jobTest, "report.md"), "utf-8");
      expect(report).toContain("## Tool inventory (advisory — never constraining)");
      expect(report).toContain("End Mill 1/4in (owned)");
      expect(report).toContain("not in your inventory — check before you cut");
      expect(planStdoutTest).toContain(
        "Plan A: End Mill 1/4in (owned) + Drill 2.25 mm (not in your inventory — check before you cut) — 2 tools, 2 changes, 13.5 min",
      );
    },
    600_000,
  );

  test(
    "T2 empty inventory: exactly the no-inventory numbers",
    async () => {
      await makeHome(homeEmpty, []);
      const r = await cli(homeEmpty, "plan", STEP, "-o", jobEmpty, "--auto");
      planStdoutEmpty = r.stdout + r.stderr;
      expect(r.code).toBe(0);
      const job = loadJson(join(jobEmpty, "job.json"));
      const pa = planA(job);
      expect(pa.tools.map((t: Json) => t.id)).toEqual(["EM6.35", "D2.25"]);
      // v426exitanchor re-pin (travel only, pocket exit innermost-ring march + miter entries; measured fresh harness plans): 840.3 -> 840.4; v426tabbedbottom: -> 844.6 (+4.2 tabbed-bottom verticals, B/C minutes likewise).
      expect(Math.abs(pa.total_seconds - 811.0)).toBeLessThan(0.01); // v428fullpassadjudicate: 814.7 -> 811.3 (-2.2 nestdefault, -1.2 chipthinning; shelf 813.5 measured); v428fullpassh2pins: -> 811.0 (v428estimatorisland)
      expect(
        job.tool_plan.plans.every((p: Json) => p.tools.every((t: Json) => t.owned === false)),
      ).toBe(true);
      expect(planStdoutEmpty).toContain(
        "Plan A: End Mill 1/4in + Drill 2.25 mm — 2 tools, 2 changes, 13.5 min",
      );
      const report = readFileSync(join(jobEmpty, "report.md"), "utf-8");
      expect(report).toContain("No tool inventory recorded yet (tools.json is empty)");
      expect(report).not.toContain("not in your inventory");
      const j = await cli(homeEmpty, "job", jobEmpty);
      expect(j.stdout).toContain("tool inventory: none recorded");
      expect(j.stdout).not.toContain("not in your inventory");
    },
    600_000,
  );

  test("T2b V4 re-proof: the inventory changes nothing about the cut", () => {
    // The deleted direct-v1 parity check proved the CLI adds only the
    // V2 inventory layer over the bare pipeline. In V4 there is no v1
    // to diff against, so the same property is proved between two V4
    // jobs that differ only in inventory.
    const jobT = loadJson(join(jobTest, "job.json"));
    const jobE = loadJson(join(jobEmpty, "job.json"));
    expect(comparableJob(jobT)).toEqual(comparableJob(jobE));
    expect(readFileSync(join(jobTest, "manifest.txt"))).toEqual(
      readFileSync(join(jobEmpty, "manifest.txt")),
    );
    const reportT = readFileSync(join(jobTest, "report.md"), "utf-8");
    const reportE = readFileSync(join(jobEmpty, "report.md"), "utf-8");
    expect(reportT.split("\n## Tool inventory (advisory")[0]).toBe(
      reportE.split("\n## Tool inventory (advisory")[0],
    );
    expect(dxfSignature(join(jobTest, "real_container.dxf"))).toBe(
      dxfSignature(join(jobEmpty, "real_container.dxf")),
    );
  });

  test(
    "T3 rerun keeps snapshot-derived flags after the live inventory changes",
    async () => {
      const job = loadJson(join(jobTest, "job.json"));
      const flagsBefore = job.tool_plan.plans.map(ownedFlags);
      const report = readFileSync(join(jobTest, "report.md"), "utf-8");
      const sectionBefore = report.split("## Tool inventory (advisory")[1];
      writeFileSync(
        join(homeTest, "tools.json"),
        JSON.stringify({ version: 2, tools: [EM635, EM317, D225] }, null, 2) + "\n",
      );
      const v = await cli(homeTest, "tools", "validate");
      expect(v.code).toBe(0);
      const r = await cli(homeTest, "rerun", jobTest);
      expect(r.code).toBe(0);
      const jobR = loadJson(join(jobTest, "job.json"));
      expect(jobR.tool_plan.plans.map(ownedFlags)).toEqual(flagsBefore);
      const reportR = readFileSync(join(jobTest, "report.md"), "utf-8");
      expect(reportR.split("## Tool inventory (advisory")[1]).toBe(sectionBefore);
      expect(Math.abs(planA(jobR).total_seconds - 811.0)).toBeLessThan(0.01); // v428fullpassh2pins: v428estimatorisland -0.3
    },
    600_000,
  );

  test("T4 job dir complete despite unowned tools", () => {
    for (const f of ["job.json", "manifest.json", "manifest.txt", "report.md", "real_container.dxf"]) {
      expect(existsSync(join(jobTest, f))).toBe(true);
    }
  });
});
