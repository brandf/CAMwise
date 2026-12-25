// v428validation4kookabus — validation-4 test24
// kookabus layers 48 vs pin 51 + side_b_plan_missing
// 0/3 (Round 7).
//
// Verify-first on base v4 69030c5a (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install): test24 solo RED 48 vs 51 (149 s);
// side_b_plan_missing solo 0/3 (census empty, hostile
// TypeError on bottom_features[0], e2e side_b_sim
// undefined — sim itself ok, gouge_columns 0, probes
// 15976, failed 0). Fresh CLI probes (throwaway home,
// --mode full, the test24 recipe): kookabus 48 layers,
// 192 flags, Plan A tools EM9.53/EM0.50/EM1.00/
// EM4.76/EM1.59/EM3.17, 8 changes, cutting 108507.2 +
// changes 2400 = total 110907.2 (== stages pin).
// Decomposition vs the 51-layer pin, by feature: the
// only removed layers are P01 SIDE_B_POCKET_D15.00 /
// D17.50 / D21.20 — the undercut ceilings
// v428kookabussidebgouge stopped censusing as bottom
// pockets (solid below the face; flown side-B gouge
// 157.5 mm3 before). They are replaced 1:1 in the flag
// count by 3 UNDERCUT CEILING flags (ceiling Z
// 15.00/17.50/21.20), so flags stay 192. Census now
// P01 10 / P02 10 / P03 6, no 15/17.5/21.2 depths.
// Island-clearance tool sizing from the same slice:
// P02 recess D9.90 EM9.53 -> EM1.00 (723.4 ->
// 87109.5 s), P03 recess D6.00 -> EM1.59 (144.5 ->
// 6336.5 s), EM9.53 side-B group gone (changes
// 9 -> 8, -300 s); removed undercut layers net
// -762.6 s cutting. Total 19391.7 -> 110907.2
// (+86386.1 +6192.0 -762.6 -300 = +91515.5, exact).
// No real census regression: every other side-B /
// registration layer name stands, in tool-group order
// (D9.90 EM1.00 now precedes P03 D6.00 EM1.59).
// classify_prepass carries the same stale pin
// (16691.7/2700/51) stages already re-pinned — same
// family, same decomposition.
// eight_parts default: 28 layers, census EMPTY, no
// flip_registration — P07's side-slot ceiling (Z
// 22.50, footprint 269.48,67.06..279.48,71.06) is
// the same undercut disposition, named UNDERCUT
// CEILING, not censused, not double-cut; the side-A
// P07_P07__POCKET_D22.50 layer stands. The
// side_b_plan_missing gate itself is unchanged: a
// stored job carrying a flown-eligible census feature
// + ready flip with no side-B layers must still
// refuse by name (hostile control below, injected
// census/flip — the pre-synthesis stored shape), and
// an already-cut census feature must still be
// accounted one-sided (control restoring the original
// disposition coverage the eight fixture no longer
// provides naturally).
// Kookabus toolpaths probe (no guides, throwaway
// home): 452 ops / 311 side B, no undercut ops, 45 s
// solo; gcode OOM-killed twice (180 MB job.json,
// 1.5M moves, EM1.00 cavity) and guides-first
// toolpaths timed out at 600 s under sibling load —
// named residuals, not claimed clean here. Side-B
// residual gouge 0 is kookabussidebgouge's direct
// verify + synthetic e2e leg, re-run in proof.
//
// Legs: pin consistency across validation-4 /
// classify_prepass / stages (RED on base: 51/19391.7
// and 16691.7/2700/51 vs stages 108507.2/2400);
// kookabus plan decomposition controls; eight census
// empty + gate hostile/already-cut controls.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/validation4_kookabus_census.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdPlan, cmdToolpaths } from "./commands.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
let kooka: Obj;
let eightDir = "";
let eight: Obj;

function ctx() {
  return { json: true, configPath: null, home, signal: null } as never;
}
function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}
function writeJob(dir: string, job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(dir, "job.json"), blob);
  writeFileSync(join(dir, "manifest.json"), blob);
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "validation4kooka-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const kookaDir = join(root, "kookabus");
  await cmdPlan(ctx(), {
    step: join(REPO, "test", "external", "kookabus-03-enclosure.step"),
    out: kookaDir,
    mode: "full",
  } as never);
  kooka = readJob(kookaDir);
  eightDir = join(root, "eight");
  await cmdPlan(ctx(), {
    step: join(REPO, "test", "eight_parts.step"),
    out: eightDir,
    mode: "full",
  } as never);
  eight = readJob(eightDir);
}, 600_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("v428validation4kookabus census decomposition", () => {
  test("pin consistency: validation-4 / classify_prepass agree with stages", () => {
    const validation = readFileSync(
      join(REPO, "scripts", "validation-section-4.test.ts"), "utf8");
    const prepass = readFileSync(
      join(REPO, "lib", "pipeline", "classify_prepass.test.ts"), "utf8");
    const stages = readFileSync(
      join(REPO, "lib", "pipeline", "stages.test.ts"), "utf8");
    // Boolean asserts: a string assert dumps the source.
    // Stages is the already-re-pinned surface.
    // v428em1cavityrest re-pin: 108507.2/110907.2 ->
    // 30788.7/33488.7 (cavity bulk+rest split).
    expect(stages.includes("30788.7")).toBe(true);
    expect(stages.includes("33488.7")).toBe(true);
    // Validation-4 test24 decomposed re-pin.
    expect(validation.includes(
      "24. kookabus full: no crash; layers 48, flags 192")).toBe(true);
    expect(validation.includes("expect(j.layers.length).toBe(48)")).toBe(true);
    expect(validation.includes("expect(planA.total_seconds).toBe(33488.7)"))
      .toBe(true);
    expect(validation.includes("expect(planA.tool_changes).toBe(9)")).toBe(true);
    expect(validation.includes("UNDERCUT CEILING")).toBe(true);
    // Classify-prepass same-family re-pin.
    expect(prepass.includes("toBeCloseTo(30788.7, 6)")).toBe(true);
    expect(prepass.includes("expect(chosen.change_seconds).toBe(2700)"))
      .toBe(true);
    expect(prepass.includes("expect(chosen.layers.length).toBe(50)"))
      .toBe(true);
  });

  test("kookabus plan: 48 layers, undercut ceilings flagged not flown", () => {
    expect(kooka.layers.length).toBe(48);
    expect(kooka.flags.length).toBe(192);
    const sideB = kooka.layers
      .map((l: Obj) => l.layer as string)
      .filter((n: string) =>
        n.startsWith("FLIP_REGISTRATION") || n.includes("__SIDE_B_"));
    expect(sideB).toEqual([
      "FLIP_REGISTRATION_D6.00",
      // v428em1cavityrest: EM3.17 bulk group first.
      "P02_P02__SIDE_B_POCKET_D10.12",
      "P01_P01__SIDE_B_DRILL_D3.40_D1.45",
      "P01_P01__SIDE_B_DRILL_D3.40_D1.45_2",
      "P01_P01__SIDE_B_DRILL_D3.40_D1.45_3",
      "P01_P01__SIDE_B_DRILL_D3.40_D1.45_4",
      "P01_P01__SIDE_B_POCKET_D2.20",
      "P01_P01__SIDE_B_POCKET_D2.20_2",
      "P01_P01__SIDE_B_POCKET_D2.20_3",
      "P01_P01__SIDE_B_POCKET_D2.20_4",
      "P01_P01__SIDE_B_POCKET_D2.20_5",
      "P01_P01__SIDE_B_POCKET_D2.20_6",
      "P03_P03__SIDE_B_POCKET_D3.30",
      "P02_P02__SIDE_B_POCKET_D7.40_5",
      "P03_P03__SIDE_B_POCKET_D8.60",
      "P03_P03__SIDE_B_POCKET_D8.60_2",
      "P03_P03__SIDE_B_POCKET_D8.60_3",
      "P03_P03__SIDE_B_POCKET_D8.60_4",
      "P02_P02__SIDE_B_POCKET_D9.90",
      "P03_P03__SIDE_B_POCKET_D6.00",
      "P02_P02__SIDE_B_POCKET_D7.40",
      "P02_P02__SIDE_B_POCKET_D7.40_2",
      "P02_P02__SIDE_B_POCKET_D7.40_3",
      "P02_P02__SIDE_B_POCKET_D7.40_4",
      "P02_P02__SIDE_B_POCKET_D7.40_6",
      "P02_P02__SIDE_B_POCKET_D7.40_7",
      "P02_P02__SIDE_B_POCKET_D7.70",
    ]);
    const undercut = kooka.flags.filter(
      (f: string) => f.includes("UNDERCUT CEILING"));
    expect(undercut.length).toBe(3);
    expect(undercut.join("\n")).toContain("ceiling Z 15.00");
    expect(undercut.join("\n")).toContain("ceiling Z 17.50");
    expect(undercut.join("\n")).toContain("ceiling Z 21.20");
    expect(kooka.flags.filter(
      (f: string) => f.includes("SIDE-B POCKET NOT FLOWN")).length).toBe(0);
    const census = Object.fromEntries(kooka.parts.map(
      (p: Obj) => [p.name, (p.bottom_features ?? []).length]));
    expect(census).toEqual({ P01_P01: 10, P02_P02: 10, P03_P03: 6 });
    const depths = kooka.parts.flatMap(
      (p: Obj) => (p.bottom_features ?? []).map((f: Obj) => f.depth_mm));
    for (const d of [15, 17.5, 21.2]) expect(depths).not.toContain(d);
    const planA = kooka.tool_plan.plans[0];
    expect(planA.tools.map((t: Obj) => t.id)).toEqual(
      ["EM9.53", "EM0.50", "EM1.00", "EM4.76", "EM1.59", "EM3.17"]);
    // v428em1cavityrest re-pin: cavity bulk+rest split
    // (decomposition at the stages pin).
    expect(planA.tool_changes).toBe(9);
    expect(planA.cutting_seconds).toBe(30788.7);
    expect(planA.total_seconds).toBe(33488.7);
    const entriesOf = (layer: string) => planA.layers
      .filter((l: Obj) => l.layer === layer)
      .map((l: Obj) => [l.kind, l.tool_id, l.seconds]);
    // Island cavities split bulk+rest, priced exactly.
    expect(entriesOf("P02_P02__SIDE_B_POCKET_D9.90")).toEqual([
      ["rough", "EM3.17", 12322], ["endmill", "EM1.00", 2501.2]]);
    expect(entriesOf("P03_P03__SIDE_B_POCKET_D6.00")).toEqual([
      ["rough", "EM9.53", 139], ["endmill", "EM1.59", 813.4]]);
  });

  test("eight: census empty, P07 undercut named, gate controls hold", async () => {
    expect(eight.layers.length).toBe(28);
    expect(
      eight.parts.filter((p: Obj) => p.bottom_features?.length > 0),
    ).toHaveLength(0);
    expect(eight.flip_registration ?? null).toBeNull();
    const undercut = eight.flags.filter(
      (f: string) => f.includes("UNDERCUT CEILING"));
    expect(undercut.length).toBe(1);
    expect(undercut[0]).toContain("[P07_P07]");
    expect(undercut[0]).toContain("ceiling Z 22.50");
    expect(
      eight.layers.some((l: Obj) => l.layer === "P07_P07__POCKET_D22.50"),
    ).toBe(true);

    // Gate controls on the pre-synthesis stored shape:
    // injected census + ready flip, no side-B layers.
    const inject = (footprint: number[]) => {
      const job = structuredClone(eight);
      const p07 = job.parts.find((p: Obj) => p.name === "P07_P07");
      p07.bottom_features = [{
        type: "pocket",
        side: "bottom",
        footprint_mm: footprint,
        depth_mm: 22.5,
        floor_z_mm: 22.5,
        area_mm2: 40,
      }];
      job.flip_registration = {
        status: "ready",
        sheets: [{ sheet: 0, status: "ready", thickness_mm: 30 }],
      };
      return job;
    };
    // Already-cut control: footprint+depth match the
    // side-A P07 pocket — accounted, one-sided, flies.
    writeJob(eightDir, inject([269.48, 67.06, 279.48, 71.06]));
    await cmdToolpaths(ctx(), { job_dir: eightDir } as never);
    let job = readJob(eightDir);
    expect(job.toolpaths.operations.length).toBeGreaterThan(0);
    expect(
      job.toolpaths.operations.some((o: Obj) => o.side === "B"),
    ).toBe(false);
    // Hostile: a real bottom pocket off the side-A
    // layer still refuses by name, unrelated not-flown
    // flag or not.
    const hostile = inject([269.48, 61.06, 279.48, 65.06]);
    writeJob(eightDir, hostile);
    await expect(
      cmdToolpaths(ctx(), { job_dir: eightDir } as never),
    ).rejects.toMatchObject({ errorName: "side_b_plan_missing" });
    hostile.flags.push("[P01_P01] SIDE-B POCKET NOT FLOWN: unrelated");
    writeJob(eightDir, hostile);
    await expect(
      cmdToolpaths(ctx(), { job_dir: eightDir } as never),
    ).rejects.toMatchObject({ errorName: "side_b_plan_missing" });
    writeJob(eightDir, structuredClone(eight));
  }, 300_000);
});
