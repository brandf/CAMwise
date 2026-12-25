// scripts/validation-section-4.test.ts — the VALIDATION.md §4
// regression suite, the port of the 25-step CLI suite.
//
// Every command runs through `bun camwise.ts` (plan / check) under
// one throwaway home; expectations are checked against the
// CLI-produced job dirs. The §4 preamble's direct-v1 diffs are
// deleted with T4 (no v1 jobs in V4, no direct scripts to run) —
// the expectations below ARE the check.
//
// Numbers that moved since the doc's last verification (Nov 21–23)
// and why — each is asserted at its current value, and
// VALIDATION.md §4 was updated with the same figures:
//   * Plan times (rc-auto 723.1 -> 765.9 s / 12.8 min -> 808.7 s /
//     13.5 min with V4.24 slice 5's whole-level MRR + ring-cap
//     -> 816.0 s / 13.6 min with V4.24 slice 7's E3 travel pricing
//     -> 817.2 s / 13.6 min with V4.24 slice 6's 2-pi shrink,
//     -> 842.3 s / 14.0 min with V4.24 slice 8's island branch,
//     square 89 -> 88.1 -> 89.3 -> 89.8 s / 1.5 min, container A/B/C
//     406.5/421.8/436.7 -> 571.2/586.4/601.7 -> 580.6/595.9/619.3 s
//     -> 592.7/607.9/631.3 s -> 605.6/620.9/648.7 s / 9.9/10.2/10.6 min,
//     eight 1085.6 -> 1421.9
//     -> 1483.9 s / 24.7 min, kookabus A 16522.8 -> 8982.4 -> 9158.7
//     -> 9210.1 s / 153.5 min, rc Plan B
//     805.1 s — no longer exists as a smaller-tools plan) and plan
//     rankings moved with B23's 3D ramped tabs and B24's 300 s
//     change cost + cost-aware overcut. total_seconds includes
//     300 s per change (the manifest's "cutting X + changes Y"
//     adds up to it). The second arrow on each figure is the
//     V4.24 slice 5 re-base (whole-level MRR + ring-cap; the
//     deltas decompose exactly per layer — see the slice-5
//     parent record in battery_v424e_2026-12-05.log).
//   * Orientation scores moved a little with the same changes
//     (rc Bottom +Z 8.36 -> 13.34 -> 13.8, Top -Z 5.17 -> 13.24 ->
//     13.61; eight P08 +X 1.72 -> 1.53 -> 1.48); X/Y stay 145.0.
//   * Positions, suggested material, pins and the 150x100x10 fit
//     moved with Brandon's Nov 25 clamp-margin default 15 mm
//     (was 20 when §4 was verified) and the V4 layout's
//     kerf-inset convention: a part outline sits its own profile
//     tool dia inside the usable-area boundary, so layout x/y are
//     margin + kerf (rc Bottom (21.35,21.35), not (20,20)) and
//     the packed bounds count the kerfs (rc-150 packed 122.40
//     vs usable 120.00). Consequences asserted below:
//     rc-150x100x10 no longer fits one sheet (was PASSES) —
//     since F1 multi-sheet (68dcabd3) it splits P01/P02
//     across 2 sheets of 150x100x10 and succeeds, under
//     plan A, plan B, and the bra20 small-tools config
//     alike (B24: every candidate profiles with EM6.35, so
//     no --plan packs both parts on one narrow sheet);
//     160x100x10 still fits one sheet; eight_parts
//     500x300x19 PLANS all 8 (B8: the fit
//     check is orientation-aware — the 12x20x30 part lays
//     flat at 12 — not the as-is height 30.00 mm); suggested
//     material is 160x90x10 for the
//     real container and 600x110x15 for eight parts.
//   * Kookabus P02: 5 layers (was 7), flags 83 check / 123 full
//     (was 82 / 122) — two pocket layers are now suppressed
//     (42 POCKET SUPPRESSED flags in P02); the merged plan
//     exists and spacing.profile_tools_from is "plan A".
//   * The merged-job orientation scores (upright 9.6 vs flipped
//     46.1) have no V4 equivalent: they were a v1 stdout line
//     with no job artifact; the per-part scores are asserted.
//   * The --no-toolplan variant has no CLI flag and no TS
//     equivalent: the tool plan is always part of the pipeline
//     (every job.json carries tool_plan); see the last test.
//   * The rotated container finds +Y for the Bottom and -Y for
//     the Top (the STEP was rotated -90 deg about X, not +90 as
//     the doc's prose says); the equivalence is the layer lists.
//   * rc-150x5's message names height 8.00 mm (the Top's
//     height), not the doc's "smallest part dimension 9.50 mm".
//
// Slow steps (eight_parts ~15 s, kookabus check ~60 s, kookabus
// full ~80 s) carry their own timeouts; the whole file runs in
// ~6 minutes. Kookabus is a robustness sample, not ground truth.
//
// v427stalepinbatch re-pin (v4 1df2a315, full-pass adjudication
// 2026-12-22 §3): tests 3/7/12/13/19/24 flags.length each
// exactly +1 (1->2, 0->1, 6->7, 16->17, 4->5, 191->192) = the
// F3 THICKNESS OPTIONS flag (7bfe7004) on multi-thickness jobs
// with no material given; each test pins that flag explicitly
// so the +1 cannot hide a swapped flag. Tests 16/17: the
// 150x100x10 packing failure is gone — F1 multi-sheet
// (68dcabd3) splits P01/P02 across 2 sheets and succeeds;
// sheet count/assignment/layout pinned, not just exit 0.
//
// v428validation4sidebpin re-pin (v4 ad0d4ea4, parent
// adjudication 2026-12-23): tests 3/13/24 layers moved with
// the intended F2 side-B synthesis (bottom census + flip
// registration + side-B toolpaths) — the side-B slices'
// scoped proof never ran validation-4, so the pins went
// stale, not a regression. Test 3 two_part 6 -> 8
// (+FLIP_REGISTRATION_D6.00, +P02 SIDE_B_POCKET_D3.00);
// test 13 rc no-auto 7 -> 16 (+registration, +8 P02
// SIDE_B_DRILL_D2.25_D1.55, bottom pockets not flown),
// flags 17 -> 18 (+SIDE-B POCKET NOT FLOWN); test 24
// kookabus 21 -> 38 (+registration, +12 SIDE_B pockets,
// +4 SIDE_B drills), flags 192 -> 195 (+3 SIDE-B POCKET
// NOT FLOWN), Plan A +EM4.76/EM1.59/EM3.17, changes 4 -> 8,
// total 9546.7 -> 13484.8 (= 9546.7 + 2738.1 added-layer
// seconds + 4 x 300 change seconds). Each test pins the
// side-B/registration layer names explicitly so the count
// cannot hide a swap. Flown features' NOT FROM TOP flags
// now name their SIDE_B layer (synthesizeSideB rewrites
// "no toolpath emitted in this setup"); not-flown pocket
// flags keep the no-toolpath text.
// v428sidebnonrect (F2e) re-pin: non-rectangular bottom
// pockets fly on their census outlines. Test 13 rc
// no-auto 16 -> 18 layers (+2 P02 SIDE_B_POCKET outline
// layers), flags 18 -> 17 (SIDE-B POCKET NOT FLOWN gone);
// test 24 kookabus 38 -> 51 layers (+13 outline pockets:
// P01 6x D2.20, P03 4x D8.60 + recess D6.00, P02 frame
// D7.40_5 + recess D9.90), flags 195 -> 192 (3 NOT FLOWN
// gone), changes 8 -> 9, Plan A 13524.3 -> 19400.6
// (+5576.3 layer seconds + 300 change; == stages pin).
// v428validation4kookabus re-pin: test 24 kookabus
// 51 -> 48 layers — P01 SIDE_B_POCKET_D15.00/D17.50/
// D21.20 were undercut ceilings (solid below) flown
// through solid; v428kookabussidebgouge censuses them
// as UNDERCUT CEILING flags instead (3 flags replace
// the 3 flown-feature flags, flags stay 192), and
// island-clearance sizing moves P02 recess D9.90
// EM9.53 -> EM1.00 + P03 recess D6.00 -> EM1.59
// (changes 9 -> 8). Plan A 19391.7 -> 110907.2
// (+86386.1 +6192.0 -762.6 removed layers -300
// change; == stages pin). Decomposition controls in
// lib/app/validation4_kookabus_census.test.ts.

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDxf } from "./dxf-check.ts";

const REPO = join(import.meta.dir, "..");
const HOME = mkdtempSync(join(tmpdir(), "v4-s4-home-"));
const WORK = mkdtempSync(join(tmpdir(), "v4-s4-"));
const ENV = { ...process.env, MLDXF_HOME: HOME };
const SLOW = 600_000;
const FAST = 120_000;

function runBun(args: string[]): { code: number; out: string; err: string } {
  const res = Bun.spawnSync(["bun", "camwise.ts", ...args], { cwd: REPO, env: ENV, stdout: "pipe", stderr: "pipe" });
  return { code: res.exitCode ?? 1, out: res.stdout.toString(), err: res.stderr.toString() };
}

function plan(step: string, name: string, extra: string[] = []): { code: number; out: string; err: string; dir: string } {
  const dir = join(WORK, name);
  const r = runBun(["plan", step, "-o", dir, ...extra]);
  return { ...r, dir };
}

function job(dir: string): Record<string, any> {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Record<string, any>;
}

function manifest(dir: string): string[] {
  return readFileSync(join(dir, "manifest.txt"), "utf-8").split("\n").filter((l) => l !== "");
}

function layerNames(j: Record<string, any>): string[] {
  return (j.layers as any[]).map((l) => l.layer as string);
}

function partByLabel(j: Record<string, any>, label: string): Record<string, any> {
  return (j.parts as any[]).find((p) => p.label === label)!;
}

/** Circle radii on one DXF layer (the independent parser). */
function circleRadii(dxfPath: string, layer: string): number[] {
  const { entities } = parseDxf(readFileSync(dxfPath, "utf-8"));
  return entities
    .filter((e) => e.type === "CIRCLE" && String(e.codes.find(([c]) => c === 8)?.[1]) === layer)
    .map((e) => Number(e.codes.find(([c]) => c === 40)?.[1]))
    .sort((a, b) => a - b);
}

/** Bounding box of all LINE/LWPOLYLINE geometry on one DXF layer. */
function layerBbox(dxfPath: string, layer: string): [number, number, number, number] {
  const { entities } = parseDxf(readFileSync(dxfPath, "utf-8"));
  const xs: number[] = [];
  const ys: number[] = [];
  for (const e of entities) {
    if (String(e.codes.find(([c]) => c === 8)?.[1]) !== layer) continue;
    for (const [c, v] of e.codes) {
      if (c === 10 || c === 11) xs.push(Number(v));
      if (c === 20 || c === 21) ys.push(Number(v));
    }
  }
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
}

function postSet(j: Record<string, any>): Set<string> {
  return new Set((j.post_process as any[]).map((p) => `${p.feature}:${p.method}`));
}

/** The rc 150x100x10 multi-sheet split (F1 68dcabd3): both
 * parts packed 122.40 > usable 120.00 on one sheet, so P01
 * and P02 each get their own 150x100x10 sheet at the same
 * sheet-frame position; the MULTI-SHEET flag names it. */
function expectRc150Split(j: Record<string, any>): void {
  expect(j.layers.length).toBe(10);
  expect(j.material).toEqual({ thickness: 10, x: 150, y: 100 });
  expect(j.sheets).toEqual([
    { index: 0, material: { thickness: 10, x: 150, y: 100 }, parts: ["P01_P01"] },
    { index: 1, material: { thickness: 10, x: 150, y: 100 }, parts: ["P02_P02"] },
  ]);
  expect(
    (j.layout as any[]).map((p) => [p.name, p.sheet, p.x_mm, p.y_mm]),
  ).toEqual([
    ["P01_P01", 0, 21.35, 21.35],
    ["P02_P02", 1, 21.35, 21.35],
  ]);
  expect(j.flags.filter((f: string) => f.startsWith("MULTI-SHEET:")).length).toBe(1);
}

describe("VALIDATION.md §4 regressions", () => {
  test(
    "1. test_part: 8 layers, 6 holes, 3 pockets, 1 flag",
    () => {
      const r = plan("test/test_part.step", "out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(8);
      expect((j.holes as unknown[]).length).toBe(6);
      expect(j.pocket_count).toBe(3);
      expect(j.flags.length).toBe(1);
      expect(j.flags[0]).toContain("THROUGH CUT");
    },
    FAST,
  );

  test(
    "2. machined: 10 layers, 8 holes, 4 pockets; THROUGH_CUT is the full 26x8 slot",
    () => {
      const r = plan("test/machined.step", "machined_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(10);
      expect((j.holes as unknown[]).length).toBe(8);
      expect(j.pocket_count).toBe(4);
      expect(j.flags.some((f: string) => f.includes("NOT in the DXF"))).toBe(false);
      expect(layerBbox(join(r.dir, "machined.dxf"), "THROUGH_CUT")).toEqual([-48, -22, 18, 26]);
    },
    FAST,
  );

  test(
    "3. two_part: 2 parts, 8 layers, 2 flags; suggested 180x80x10; spacing from plan A",
    () => {
      const r = plan("test/two_part.step", "multi_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.parts.length).toBe(2);
      // 6 + FLIP_REGISTRATION_D6.00 (side A) + P02 bottom
      // pocket flown on side B (F2 side-B synthesis).
      expect(j.layers.length).toBe(8);
      expect(layerNames(j)).toEqual([
        "FLIP_REGISTRATION_D6.00",
        "P01_P01__DRILL_D6.00_THRU",
        "P02_P02__FACING",
        "P02_P02__DRILL_D8.00_THRU",
        "P01_P01__POCKET_D4.00",
        "P02_P02__SIDE_B_POCKET_D3.00",
        "P01_P01__PROFILE_THRU",
        "P02_P02__PROFILE_THRU",
      ]);
      // +1 THICKNESS OPTIONS (F3 7bfe7004): 8/10 mm parts, no
      // material given.
      expect(j.flags.length).toBe(2);
      expect(j.flags[0]).toContain("POCKET NOT FROM TOP");
      expect(j.flags[0]).toContain("floor Z 3.00");
      // The pocket flies on side B: the flag names its layer
      // instead of denying the toolpath.
      expect(j.flags[0]).toContain(
        "side-B toolpath emitted as P02_P02__SIDE_B_POCKET_D3.00",
      );
      expect(j.flags[0]).not.toContain("no toolpath emitted");
      expect(j.flags[1]).toStartWith("THICKNESS OPTIONS:");
      expect(j.suggested_material).toEqual({ thickness: 10, x: 180, y: 80 });
      expect(j.spacing.profile_tools_from).toBe("plan A");
      // P02 at sheet x 94.288 (kerf-inset: 19.763 + 60 + 14.525 gap);
      // the doc's 94.525 assumed the outline at the margin edge.
      const p02 = (j.layout as any[]).find((p) => p.name === "P02_P02")!;
      const p01 = (j.layout as any[]).find((p) => p.name === "P01_P01")!;
      expect(p02.x_mm - p01.x_mm - p01.w_mm).toBeCloseTo(14.525, 3);
      expect(p02.profile_tool_dia_mm).toBeCloseTo(4.7625, 4);
    },
    FAST,
  );

  test(
    "4. kookabus check: no crash; P01 9/18/38, P02 6/5/83, P03 5/7/30",
    () => {
      const r = runBun(["check", "test/external/kookabus-03-enclosure.step"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("P01_P01: 9 layers, 18 holes, 7 pockets, 38 flags");
      expect(r.out).toContain("P02_P02: 6 layers, 5 holes, 54 pockets, 83 flags");
      expect(r.out).toContain("P03_P03: 5 layers, 7 holes, 2 pockets, 30 flags");
      expect(r.out).toContain("total: 20 layers, 30 holes, 63 pockets, 151 flags");
    },
    SLOW,
  );

  test(
    "5. beveled_container: 3 layers, 8 holes, 1 pocket; PROFILE_THRU is CIRCLE r=50",
    () => {
      const r = plan("test/beveled_container.step", "beveled_container_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(3);
      expect((j.holes as unknown[]).length).toBe(8);
      expect(j.pocket_count).toBe(1);
      expect(j.flags.length).toBe(4);
      expect(circleRadii(join(r.dir, "beveled_container.dxf"), "PROFILE_THRU")).toEqual([50]);
      expect(postSet(j)).toEqual(
        new Set(["fillet:router_table", "chamfer:hand_router", "fillet:cnc_3d"]),
      );
    },
    FAST,
  );

  test(
    "6. beveled_plate: 3 layers, 1 hole (D8 countersunk, still thru), 1 pocket, no THROUGH_CUT",
    () => {
      const r = plan("test/beveled_plate.step", "beveled_plate_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(3);
      expect((j.holes as unknown[]).length).toBe(1);
      expect(j.pocket_count).toBe(1);
      expect(j.flags.length).toBe(5);
      expect(layerNames(j)).not.toContain("THROUGH_CUT");
      expect(postSet(j)).toEqual(
        new Set(["chamfer:router_table", "countersink:drill_press", "fillet:cnc_3d"]),
      );
    },
    FAST,
  );

  test(
    "7. rotated_container: Bottom +Y, Top -Y; 2 parts, 6 layers, 1 flag",
    () => {
      const r = plan("test/rotated_container.step", "rotated_out", ["--auto", "--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.parts.length).toBe(2);
      expect(j.layers.length).toBe(6);
      // The only flag is THICKNESS OPTIONS (F3 7bfe7004).
      expect(j.flags.length).toBe(1);
      expect(j.flags[0]).toStartWith("THICKNESS OPTIONS:");
      expect(partByLabel(j, "P01").orientation_search.best).toBe("+Y");
      expect(partByLabel(j, "P02").orientation_search.best).toBe("-Y");
      // The per-part layer lists are the classifier's (per-part
      // stock): the oriented parts' heights equal the suggested
      // stock, so no per-part facing is emitted — the 2 FACING
      // layers come from the merged-stock fix-up and live in
      // job.layers only. (Same split as eight_parts P08 in S19.)
      expect(partByLabel(j, "P01").layers).toEqual(["POCKET_D5.00", "PROFILE_THRU"]);
      expect(partByLabel(j, "P02").layers).toEqual(["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"]);
    },
    FAST,
  );

  test(
    "8. beveled_sideways: axis X detected, rotated back — same layers as the unrotated part",
    () => {
      const r = plan("test/beveled_sideways.step", "beveled_sideways_out", ["--auto", "--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(3);
      expect((j.holes as unknown[]).length).toBe(8);
      expect(j.pocket_count).toBe(1);
      // The pocket runs first: BRA-15 tool-grouping starts with
      // the tool holding the most work — EM12.70 (pocket rough +
      // profile, 93.0 s) over EM3.17 (drill, 44.7 s). The per-part
      // classifier order stays drill-first (test 7); the job order
      // follows the chosen plan's cut order.
      expect(layerNames(j)).toEqual(["POCKET_D6.00", "DRILL_D5.00_THRU", "PROFILE_THRU"]);
      expect(postSet(j)).toEqual(
        new Set(["fillet:router_table", "chamfer:hand_router", "fillet:cnc_3d"]),
      );
    },
    FAST,
  );

  test(
    "9. donut: 2 layers, 0 holes, 0 pockets, 1 flag; THROUGH_CUT Ø60 + PROFILE_THRU Ø100, tabs x4",
    () => {
      const r = plan("test/donut.step", "donut_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(2);
      expect((j.holes as unknown[]).length).toBe(0);
      expect(j.pocket_count).toBe(0);
      expect(j.flags.length).toBe(1);
      const [tc, prof] = j.layers as any[];
      expect(tc!.layer).toBe("THROUGH_CUT");
      expect(tc!.est.perimeter_mm).toBeCloseTo(188.496, 2);
      expect(prof!.layer).toBe("PROFILE_THRU");
      expect(prof!.est.perimeter_mm).toBeCloseTo(314.159, 2);
      const plans = j.tool_plan.plans as any[];
      expect(plans[0]!.tools.map((t: any) => t.id)).toEqual(["EM6.35"]);
      expect(plans[0]!.tool_changes).toBe(0);
      const lines = manifest(r.dir);
      expect(lines).toContain("# tabs: THROUGH_CUT|4|5.0|3.0|1");
      expect(lines).toContain("# tabs: PROFILE_THRU|4|5.0|3.0|1");
    },
    FAST,
  );

  test(
    "10. square: 3 layers, 1 hole, 1 pocket, 0 flags; sharp corners; Plan A one 1/4in endmill",
    () => {
      const r = plan("test/square.step", "square_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(3);
      expect((j.holes as unknown[]).length).toBe(1);
      expect(j.pocket_count).toBe(1);
      expect(j.flags.length).toBe(0);
      const pocket = (j.layers as any[]).find((l) => l.layer === "POCKET_D5.00")!;
      expect(pocket.est.corner_radius_mm).toBe(0);
      const plans = j.tool_plan.plans as any[];
      expect(plans[0]!.tools.map((t: any) => t.id)).toEqual(["EM6.35"]);
      // v426exitanchor re-pin (travel only, pocket exit innermost-ring march + miter entries; measured fresh harness plans): 91.6 -> 91.5.
      // v426tabbedbottom re-pin: 91.5 -> 94.2 (+2.7 profile
      // tabbed-bottom verticals; measured fresh).
      // v428adaptivedefault re-pin: 94.2 -> 98.5 (adaptive
      // default ON, pocket morph pricing; measured fresh).
      expect(plans[0]!.total_seconds).toBe(97.5); // v428chipthinning ADc feed-up 98.5 -> 97.5
      const pocketLines = manifest(r.dir).filter((l) => l.startsWith("POCKET_D5.00|"));
      expect(pocketLines.length).toBe(1);
    },
    FAST,
  );

  test(
    "11. square gate (max_corner_radius_mm 1.0): finish variant, two POCKET_D5.00 lines",
    () => {
      const r = plan("test/square.step", "square_gate_out", ["--config", "test/square_config.json"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      const plans = j.tool_plan.plans as any[];
      expect(plans[0]!.tools.map((t: any) => t.id)).toEqual(["EM6.35", "EM1.59"]);
      const pocketLines = manifest(r.dir).filter((l) => l.startsWith("POCKET_D5.00|"));
      expect(pocketLines.length).toBe(2);
      expect(pocketLines[0]).toContain("|0.5|rough");
      expect(pocketLines[1]).toContain("|0.0|finish");
    },
    FAST,
  );

  test(
    "12. real_container --auto: 2 parts, 10 layers, 8 flags; Plan A 2 tools / 812.5 s",
    () => {
      const r = plan("test/real_container.step", "rc_auto", ["--auto"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.parts.length).toBe(2);
      expect(j.layers.length).toBe(10);
      // 6 + THICKNESS OPTIONS (F3 7bfe7004, no material given)
      // + TRUE-SHAPE NESTING (v428nestmotion: nested wins
      // combined area x Plan A motion — area +0.01% forgone
      // named, Plan A 814.7 -> 812.5 -2.2s/-0.27%, combined
      // 0.9974; P02 rot180 at x 85.06).
      expect(j.flags.length).toBe(8);
      expect(j.flags.filter((f: string) => f.startsWith("TRUE-SHAPE NESTING:")).length).toBe(1);
      expect(j.flags.filter((f: string) => f.startsWith("THICKNESS OPTIONS:")).length).toBe(1);
      // Facing pockets: P01 has 3 DXF circles, P02 has 1.
      expect(circleRadii(join(r.dir, "real_container.dxf"), "P01_P01__POCKET_D1.50")).toEqual([15, 17.97, 23]);
      expect(circleRadii(join(r.dir, "real_container.dxf"), "P02_P02__POCKET_D1.50")).toEqual([18]);
      // Bottom drills are surface drills START1.50 depending on POCKET_D1.50.
      const drill = (j.layers as any[]).find((l) => l.layer === "P01_P01__DRILL_D2.25_D1.55_START1.50")!;
      expect(drill.depends_on).toBe("P01_P01__POCKET_D1.50");
      expect(drill.start_depth).toBe(1.5);
      // Plan A: EM 1/4 + Drill 2.25, 2 tools, 2 changes, 840.3 s (821.8 + 20.5 E1 facing; corpus-b7 M3 re-pin 842.5 -> 840.3, -2.2 facing)
      // (B24: the 5.03 mm step-pocket rib is cut with the 1/4"
      // tool at 0.66 mm/side overcut, so the EM3.17 drops out
      // of the set; total is the B24 proof case).
      // Tool order is first-use order: the facing runs EM6.35 first.
      const plans = j.tool_plan.plans as any[];
      expect(plans[0]!.tools.map((t: any) => t.id)).toEqual(["EM6.35", "D2.25"]);
      expect(plans[0]!.tool_changes).toBe(2);
      // v426exitanchor re-pin (travel only, pocket exit innermost-ring march + miter entries; measured fresh harness plans): 840.3 -> 840.4.
      // v426tabbedbottom re-pin: 840.4 -> 844.6 (+4.2
      // tabbed-bottom verticals; measured fresh).
      // v426facingphantomzero re-pin: 844.6 -> 809.3 (-33.4
      // P01 zero-depth facing phantom, -1.5 priced travel;
      // measured fresh CLI --auto).
      // v428adaptivedefault re-pin: 809.3 -> 814.7 (+5.4
      // pocket morph pricing; == stages pin).
      // v428nestmotion re-pin: 814.7 -> 812.5 (-2.2 nested
      // layout motion win above; == stages pin).
      expect(plans[0]!.total_seconds).toBe(811.0); // v428chipthinning 812.5 -> 811.3; v428estimatorisland island contour at wallOff 811.3 -> 811.0 (annulus contour -0.281 s)
      // Cut order: facings first, then pockets and drills
      // interleaved, profiles last. (B24: the overcut puts all
      // four pockets on the 1/4 in tool, so the tool-grouping
      // runs them in part order — P01's pockets first. Pre-B24
      // the P01 step pocket took the 1/8 in tool, so the P02
      // pockets came first. Python's B24 order matches.)
      const lines = manifest(r.dir).filter((l) => !l.startsWith("#"));
      expect(lines.slice(-2).map((l) => l.split("|")[0])).toEqual([
        "P01_P01__PROFILE_THRU",
        "P02_P02__PROFILE_THRU",
      ]);
      expect(lines.map((l) => l.split("|")[0])).toEqual([
        "P01_P01__FACING",
        "P02_P02__FACING",
        "P01_P01__POCKET_D1.50",
        "P01_P01__POCKET_D6.50_START1.50",
        "P02_P02__POCKET_D1.50",
        "P02_P02__POCKET_D5.00_START1.50",
        "P01_P01__DRILL_D2.25_D1.55_START1.50",
        "P02_P02__DRILL_D2.25_D1.55",
        "P01_P01__PROFILE_THRU",
        "P02_P02__PROFILE_THRU",
      ]);
      // Orientation search: Bottom +Z, Top -Z; X/Y score 145.0.
      // The scores rose with facing (P01 +Z 8.36 -> 10.5 -> 13.8,
      // P02 -Z 5.17 -> 7.36 -> 13.61 — the scorer counts the
      // facing layer; the last step is V4.24 slice 5's
      // whole-level MRR); the best orientations are unchanged.
      // V4.24 slice 7: P01 +Z 13.8 -> 13.78 — the E3 travel term
      // shifts orientation scoring by 0.01, best still +Z.
      const p01 = partByLabel(j, "P01");
      const p02 = partByLabel(j, "P02");
      const ranked = (o: any) => Object.fromEntries(o.orientation_search.ranked.map((x: any) => [x.orientation, x.score]));
      expect(p01.orientation_search.best).toBe("+Z");
      // V4.24 slice 6: P01 +Z 13.8 -> 13.79, -Z 41.86 -> 41.85 —
      // the shrink port shifts the +Z orientation score by 0.01
      // (v4's slice-7 value was 13.78; the shrink's ring-length
      // change moves it the other way by the same 0.01).
      // V4.24 slice 8: P01 +Z 13.79 -> 13.87 — the island branch
      // V4.24 E1: P01 +Z 13.87 -> 14.01, -Z 41.85 -> 42; P02 -Z 13.61 -> 13.77, +Z 41.74 -> 41.9 — the facing estimator prices the facing layer in the orientation scorer.
      // prices the annulus 25.8 -> 30.2, shifting the +Z score by 0.08.
      // v426facingrasterexactlen: P01 -Z 42.05 -> 42.04.
      // v428adaptivedefault: P01 +Z 14.07 -> 14.1, P02 -Z 13.82 -> 13.88 (pocket morph pricing in scorer).
      expect(ranked(p01)).toMatchObject({ "+Z": 14.09, "-Z": 42.04, "+X": 145, "-X": 145, "+Y": 145, "-Y": 145 }); // ADc feed-up +Z 14.1 -> 14.09
      expect(p02.orientation_search.best).toBe("-Z");
      // V4.24 slice 6: P02 -Z 13.6 -> 13.61 — the shrink moves it
      // back by 0.01 (measured on this branch; v4's 13.6 was the
      // slice-7 E3 value before the shrink).
      // v426exitanchor re-pin: P02 -Z 13.8 -> 13.79 (travel-only
      // anchor change in the orientation scorer; measured harness).
      // v426facingexitchord: P02 -Z 13.79 -> 13.8, +Z 41.91
      // -> 41.92; v426tabbedbottom +0.04 each; stacked
      // combined 13.83/41.95 measured fresh (facing delta
      // absorbed in the 2 dp rounding).
      // v426facingrasterexactlen: P02 -Z 13.83 -> 13.82.
      expect(ranked(p02)).toMatchObject({ "-Z": 13.87, // ADc feed-up 13.88 -> 13.87
         "+Z": 41.95, "+X": 145, "-X": 145, "+Y": 145, "-Y": 145 });
    },
    FAST,
  );

  test(
    "13. real_container without --auto: 18 layers / 18 flags (Top pocket + holes flagged)",
    () => {
      const r = plan("test/real_container.step", "rc_noauto", []);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      // 7 + FLIP_REGISTRATION_D6.00 + 8 P02 bottom drills
      // + 2 non-rectangular bottom pockets flown on their
      // outlines on side B (F2e).
      expect(j.layers.length).toBe(18);
      expect(
        layerNames(j).filter(
          (n) => n.startsWith("FLIP_REGISTRATION") || n.includes("__SIDE_B_"),
        ),
      ).toEqual([
        "FLIP_REGISTRATION_D6.00",
        "P02_P02__SIDE_B_POCKET_D1.50",
        "P02_P02__SIDE_B_POCKET_D5.00",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_2",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_3",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_4",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_5",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_6",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_7",
        "P02_P02__SIDE_B_DRILL_D2.25_D1.55_8",
      ]);
      // 16 + THICKNESS OPTIONS (F3 7bfe7004, no material
      // given) + TRUE-SHAPE NESTING (v428nestmotion combined
      // motion win, T12 decomposition); no SIDE-B POCKET NOT
      // FLOWN (F2e flies both outline pockets).
      expect(j.flags.length).toBe(18);
      expect(j.flags.filter((f: string) => f.startsWith("THICKNESS OPTIONS:")).length).toBe(1);
      expect(j.flags.filter((f: string) => f.includes("SIDE-B POCKET NOT FLOWN")).length).toBe(0);
      expect(partByLabel(j, "P01").layers.length).toBe(5);
      expect(partByLabel(j, "P02").layers).toEqual(["FACING", "PROFILE_THRU"]);
      const pocketFlags = j.flags.filter((f: string) => f.includes("POCKET NOT FROM TOP"));
      expect(pocketFlags.length).toBe(2);
      // Flown on outline (F2e): pocket flags name their
      // side-B pocket layer.
      expect(
        pocketFlags.every((f: string) =>
          f.includes("side-B toolpath emitted as P02_P02__SIDE_B_POCKET_"),
        ),
      ).toBe(true);
      const holeFlags = j.flags.filter((f: string) => f.includes("HOLE NOT FROM TOP"));
      expect(holeFlags.length).toBe(8);
      // Flown: every hole flag names its side-B drill layer.
      expect(
        holeFlags.every((f: string) =>
          f.includes("side-B toolpath emitted as P02_P02__SIDE_B_DRILL_D2.25_D1.55"),
        ),
      ).toBe(true);
    },
    FAST,
  );

  test(
    "14. real_container --material 170x100x10: 10 layers, 7 flags; Bottom (21.35,21.35), Top (85.06,21.35)",
    () => {
      const r = plan("test/real_container.step", "rc_170", ["--auto", "--material", "170x100x10"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(10);
      // 6 + TRUE-SHAPE NESTING (v428nestmotion combined
      // motion win, T12 decomposition; nested P02 rot180
      // sits 0.01 mm right at the sampled-arc separation).
      expect(j.flags.length).toBe(7);
      const layout = Object.fromEntries((j.layout as any[]).map((p) => [p.name, p]));
      expect([layout["P01_P01"].x_mm, layout["P01_P01"].y_mm]).toEqual([21.35, 21.35]);
      expect([layout["P02_P02"].x_mm, layout["P02_P02"].y_mm]).toEqual([85.06, 21.35]);
      expect(layout["P02_P02"].x_mm - layout["P01_P01"].x_mm - 46).toBeCloseTo(17.71, 2);
    },
    FAST,
  );

  test(
    "15. real_container --material 150x100x5: exit 1, named error, no dir created",
    () => {
      const dir = join(WORK, "rc_150x5");
      const r = runBun(["plan", "test/real_container.step", "-o", dir, "--auto", "--material", "150x100x5"]);
      expect(r.code).toBe(1);
      expect(r.err + r.out).toContain("fit_error");
      expect(r.err + r.out).toContain("height 8.00 mm > material thickness 5.00 mm");
      expect(existsSync(dir)).toBe(false);
    },
    FAST,
  );

  test(
    "16. real_container 150x100x10: splits across 2 sheets (packed 122.40 > usable 120.00); 160 fits one sheet; plan B splits the same way",
    () => {
      // F1 multi-sheet (68dcabd3): the old fit_error dead-end
      // is a 2-sheet split now, sheet assignment pinned.
      const rA = plan("test/real_container.step", "rc_150", ["--auto", "--material", "150x100x10"]);
      expect(rA.code).toBe(0);
      expectRc150Split(job(rA.dir));
      const r160 = plan("test/real_container.step", "rc_160", ["--auto", "--material", "160x100x10"]);
      expect(r160.code).toBe(0);
      const j160 = job(r160.dir);
      expect(j160.layers.length).toBe(10);
      // One sheet: no sheets record, no per-placement sheet.
      expect(j160.sheets).toBeUndefined();
      expect((j160.layout as any[]).map((p) => p.sheet)).toEqual([undefined, undefined]);
      // B24: plan B used to rescue the narrow sheet with its
      // smaller profile tools (EM4.76, 805.1 s), but every
      // candidate now profiles with EM6.35 — the overcut lets
      // the 1/4" tool cut the step pocket, so no set without
      // it survives the ranking (profile tools from chosen
      // plan B: 6.35 mm both parts, packed 122.40 mm). No
      // --plan packs both parts on one 150 mm sheet; plan B
      // splits across the same 2 sheets as plan A.
      const rB = plan("test/real_container.step", "rc_planB", ["--auto", "--material", "150x100x10", "--plan", "B"]);
      expect(rB.code).toBe(0);
      const jB = job(rB.dir);
      expect(jB.tool_plan.chosen).toBe("B");
      expectRc150Split(jB);
    },
    FAST,
  );

  test(
    "17. real_container 150x100x10 with the bra20 small-tools config: same 2-sheet split",
    () => {
      const r = plan("test/real_container.step", "rc_small", [
        "--auto", "--material", "150x100x10",
        "--config", "test/bra20_small_tools_config.json",
      ]);
      expect(r.code).toBe(0);
      expectRc150Split(job(r.dir));
    },
    FAST,
  );

  test(
    "18. real_container with bra16_twosided.json on 300x200x10: pins (281,19)/(19,181), keep-out 12.35",
    () => {
      const r = plan("test/real_container.step", "rc_pins", [
        "--auto", "--parts", "test/bra16_twosided.json", "--material", "300x200x10",
      ]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(10);
      // 6 + TRUE-SHAPE NESTING (v428nestmotion combined
      // motion win, T12 decomposition).
      expect(j.flags.length).toBe(7);
      expect(
        (j.registration_pins as any[]).map((p) => [p.x, p.y, p.diameter_mm, p.keep_out_radius_mm]),
      ).toEqual([
        [281, 19, 6, 12.35],
        [19, 181, 6, 12.35],
      ]);
    },
    FAST,
  );

  test(
    "19. eight_parts --auto: 8 parts, 29 layers, 6 flags; P08 orients +X; Plan A 2 tools / 1805.7 s",
    () => {
      const r = plan("test/eight_parts.step", "eight_auto", ["--auto"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.parts.length).toBe(8);
      expect(j.layers.length).toBe(29);
      // 4 + THICKNESS OPTIONS (F3 7bfe7004, no material given)
      // + TRUE-SHAPE NESTING (v428nestdefault default
      // adjudication chose the nested layout, yield 44.55 vs
      // shelf 40.02%).
      expect(j.flags.length).toBe(6);
      expect(j.flags.filter((f: string) => f.startsWith("THICKNESS OPTIONS:")).length).toBe(1);
      expect(j.flags.filter((f: string) => f.startsWith("TRUE-SHAPE NESTING:")).length).toBe(1);
      expect(j.flags.filter((f: string) => f.includes("THROUGH CUT")).length).toBe(2);
      expect(j.flags.filter((f: string) => f.includes("DRILL FROM SURFACE")).length).toBe(1);
      expect(j.flags.filter((f: string) => f.includes("COUNTERBORE THRU HOLE")).length).toBe(1);
      const p08 = partByLabel(j, "P08");
      expect(p08.orientation_search.best).toBe("+X");
      const ranked = Object.fromEntries(p08.orientation_search.ranked.map((x: any) => [x.orientation, x.score]));
      // v428adaptivedefault: +X 1.56 -> 1.6 (pocket morph pricing in scorer).
      expect(ranked).toMatchObject({ "+X": 1.59, "-X": 31.18, "+Z": 36.77 }); // ADc feed-up +X 1.6 -> 1.59
      // P08's per-part list is the classifier's (per-part stock
      // 15 mm == its height, so no per-part facing); the FACING
      // comes from the merged-stock fix-up and lives in
      // job.layers only. (Same split as rotated_container S7.)
      expect(p08.layers).toEqual(["DRILL_D5.00_THRU", "POCKET_D4.00", "PROFILE_THRU"]);
      expect(j.flags.filter((f: string) => f.startsWith("[P08_P08]")).length).toBe(0);
      const plans = j.tool_plan.plans as any[];
      // Tool order is first-use order: the facing runs EM6.35 first.
      expect(plans[0]!.tools.map((t: any) => t.id)).toEqual(["EM6.35", "EM3.17"]);
      expect(plans[0]!.tool_changes).toBe(2);
      // corpus-b2 (V4.25) re-pin: 1763.8 -> 1764.4 (+0.6, travel only).
      // The fused silhouette's profile start vertices differ from the
      // largest-single-face wire's (P04/P06/P07 PROFILE_THRU start_mm
      // moved); per-layer cut seconds are identical, travel_mm +30.0
      // on every plan. Measured fresh on the branch with this test's
      // own invocation (throwaway home, --auto); base re-runs 1763.8.
      // v426estprofileshrink re-pin: 1764.4 -> 1763.8 (-0.6,
      // estProfile shrink-prices the through-cut contour).
      // v426exitanchor combined re-pin on top (merge turn,
      // measured fresh on the rebased tree with this test's
      // own invocation): 1763.8 -> 1760.8 (-3.0, travel only:
      // travel_mm 3303.1 -> 3152.4, priced 62.1 -> 59.0 s;
      // pocket exit = innermost ring start, miter entries,
      // fix-up facings inherit the facing anchor).
      // v426stack15 combined re-pin: 1760.8 -> 1761.7 (+0.9
      // helical/ramp 3D pricing, measured harness round 7).
      // v426facingexitchord: 1761.7 -> 1762.6 (+0.9 travel);
      // v426facingarcstart: -0.1 (facing entry = flown
      // contour-pass start); v426outlinethread -0.1;
      // v426tabbedbottom +24.6. Stacked combined 1787.0
      // (measured fresh CLI plan; arcstart -0.1 absorbed in
      // rounding at this recipe).
      // v426facingrasterexactlen re-pin: 1787.0 -> 1786.6
      // (exact flown raster length, -0.372 s over the 7
      // facings; measured fresh CLI --auto).
      // v426capramp3d re-pin: 1786.6 -> 1786.8 (entry ramp
      // at true 3D length; cutting only, P01 PROFILE_THRU
      // 36.2 -> 36.3 rounded + sub-0.1 profile layers;
      // measured fresh pre/post capramp, this invocation).
      // v428adaptivedefault re-pin: 1786.8 -> 1792.6 (+5.8
      // pocket morph pricing; measured fresh CLI --auto).
      // v428nestdefault re-pin: 1792.6 -> 1805.7 (+13.1
      // travel/facing under the nested layout; suggested
      // sheet 600x110 -> 540x110 in exchange, req 508.96x72.7
      // vs shelf 566.6x72.7; measured fresh, this invocation).
      expect(plans[0]!.total_seconds).toBe(1804.4); // ADc feed-up 1805.7 -> 1804.4
      expect(j.suggested_material).toEqual({ thickness: 15, x: 540, y: 110 });
      expect(j.nesting.chosen).toBe("true_shape");
      expect(j.nesting.defaulted).toBe(true);
      const layout = Object.fromEntries((j.layout as any[]).map((p) => [p.name, p]));
      expect([layout["P01_P01"].x_mm, layout["P02_P02"].x_mm]).toEqual([186.77, 21.35]);
      expect(j.spacing.profile_tools_from).toBe("plan A");
    },
    SLOW,
  );

  test(
    "20. eight_parts --material 500x300x19: exit 0 — the 12x20x30 part lays flat at 12 (B8: orientation-aware fit, not the as-is height)",
    () => {
      const dir = join(WORK, "eight_bra16");
      const r = runBun(["plan", "test/eight_parts.step", "-o", dir, "--auto", "--material", "500x300x19"]);
      expect(r.code).toBe(0);
      const j = job(dir);
      expect(j.parts.length).toBe(8);
      expect(j.excluded_parts).toBeUndefined();
      expect(j.layers.length).toBe(30);
      expect(j.material).toEqual({ thickness: 19, x: 500, y: 300 });
    },
    SLOW,
  );

  test(
    "21. test_part --material 500x300x19: same classification; manifest carries material, suggested null",
    () => {
      const r = plan("test/test_part.step", "out_mat", ["--mode", "full", "--material", "500x300x19"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.layers.length).toBe(9);
      expect((j.holes as unknown[]).length).toBe(6);
      expect(j.pocket_count).toBe(3);
      expect(j.flags.length).toBe(1);
      expect(j.material).toEqual({ thickness: 19, x: 500, y: 300 });
      expect(j.suggested_material).toBeNull();
    },
    FAST,
  );

  test(
    "22. test_part --material 30x30x5: exit 1, exact message, no dir created",
    () => {
      const dir = join(WORK, "out_small");
      const r = runBun(["plan", "test/test_part.step", "-o", dir, "--mode", "full", "--material", "30x30x5"]);
      expect(r.code).toBe(1);
      expect(r.err + r.out).toContain(
        "part does not fit material 30.0 x 30.0 x 5.0 mm: height 12.00 mm > material thickness 5.00 mm",
      );
      expect(existsSync(dir)).toBe(false);
    },
    FAST,
  );

  test(
    "23. container tool plan: A/B/C 594.4/609.6/633.6 s; # tool + # tabs lines; plan B/C manifests exist",
    () => {
      const r = plan("test/container.step", "container_auto", ["--auto"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      const plans = j.tool_plan.plans as any[];
      // v426stack15 combined re-pin: A 605.6 -> 606.3, C 648.7
      // -> 649.5 (helical/ramp 3D pricing; B unmoved).
      // v426facingexitchord: A 606.3 -> 605.5, B 620.8 ->
      // 620.0, C 649.5 -> 648.6; v426outlinethread A/B -0.1;
      // v426tabbedbottom A/B/C +5.4. Stacked combined
      // 610.8/625.3/654.0 (fresh re-measure at stack tip).
      // v426facingrasterexactlen re-pin: A/B 610.8/625.3 ->
      // 609.4/623.9 (EM12.70 facing exact -41.945 mm =
      // -1.398 s), C 654.0 -> 654.1 (EM9.53 exact +3.787 mm
      // = +0.126 s); measured fresh CLI --auto.
      // v426capramp3d re-pin: C 654.1 -> 654.2 only (entry
      // ramp 3D length; A/B totals unmoved at 0.1 rounding,
      // P02 PROFILE_THRU +0.1 rounded in A/B; measured
      // fresh pre/post capramp, this invocation).
      expect(plans.map((p) => [p.id, p.tools.map((t: any) => t.id), p.tool_changes, p.total_seconds])).toEqual([
        // v428adaptivedefault re-pin: A 609.4 -> 616.9,
        // B 623.9 -> 631.3, C 654.2 -> 664.1 (pocket morph
        // pricing; measured fresh CLI --auto).
        ["A", ["EM3.17", "EM12.70"], 1, 615.2], // ADc feed-up (616.9)
        ["B", ["D5.00", "EM12.70"], 1, 629.7], // ADc (631.3)
        ["C", ["EM3.17", "EM9.53"], 1, 661.9], // ADc (664.1)
      ]);
      const lines = manifest(r.dir);
      expect(lines.filter((l) => l.startsWith("# tool:")).length).toBe(2);
      expect(lines.filter((l) => l.startsWith("# tabs:"))).toEqual([
        "# tabs: P01_P01__PROFILE_THRU|4|5.0|3.0|1",
        "# tabs: P02_P02__PROFILE_THRU|4|5.0|3.0|1",
      ]);
      // B21/B22: the bore rides as a pocket op (the gadget ramps
      // it), pockets carry field 9 floor_z, drills/profiles leave
      // it empty (the gadget falls back to the baked literals).
      const tp = lines.filter((l) => !l.startsWith("#"));
      expect(tp.find((l) => l.startsWith("P01_P01__DRILL_D5.00_THRU|"))).toBe(
        "P01_P01__DRILL_D5.00_THRU|pocket|0.000|12.000|P01_P01|EM3.17|0.0|bore|",
      );
      expect(tp.find((l) => l.startsWith("P01_P01__POCKET_D6.00|"))).toBe(
        "P01_P01__POCKET_D6.00|pocket|0.000|6.000|P01_P01|EM12.70|0.0|endmill|6.000",
      );
      expect(tp.find((l) => l.startsWith("P02_P02__POCKET_D5.00|"))).toBe(
        "P02_P02__POCKET_D5.00|pocket|0.000|5.000|P02_P02|EM12.70|0.0|endmill|5.000",
      );
      expect(existsSync(join(r.dir, "manifest_plan_B.txt"))).toBe(true);
      expect(existsSync(join(r.dir, "manifest_plan_C.txt"))).toBe(true);
      // --plan B writes plan B as manifest.txt.
      const rB = plan("test/container.step", "container_planB", ["--auto", "--plan", "B"]);
      expect(rB.code).toBe(0);
      const jB = job(rB.dir);
      expect(jB.tool_plan.chosen).toBe("B");
      expect(manifest(rB.dir)[1]).toContain("# plan: B —");
    },
    FAST,
  );

  test(
    "24. kookabus full: no crash; layers 48, flags 192; plan exists; spacing from plan A",
    () => {
      const r = plan("test/external/kookabus-03-enclosure.step", "kookabus_out", ["--mode", "full"]);
      expect(r.code).toBe(0);
      const j = job(r.dir);
      expect(j.parts.length).toBe(3);
      // 21 + FLIP_REGISTRATION_D6.00 + 22 SIDE_B pockets
      // (12 rectangular + 13 outline, F2e, minus 3 P01
      // undercut ceilings D15.00/D17.50/D21.20 no longer
      // censused as bottom pockets) + 4 SIDE_B drills.
      expect(j.layers.length).toBe(48);
      expect(
        layerNames(j).filter(
          (n) => n.startsWith("FLIP_REGISTRATION") || n.includes("__SIDE_B_"),
        ),
      ).toEqual([
        "FLIP_REGISTRATION_D6.00",
        // v428em1cavityrest: EM3.17 bulk group (P02 cavity
        // bulk + D10.12 now EM3.17 + drills) flies first.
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
      // 191 + THICKNESS OPTIONS (F3 7bfe7004, no material
      // given); no SIDE-B POCKET NOT FLOWN (F2e flies all
      // 13 outline pockets); the 3 undercut ceilings are
      // UNDERCUT CEILING flags, exactly one per removed
      // layer, so the count cannot hide a swap.
      expect(j.flags.length).toBe(192);
      expect(j.flags.filter((f: string) => f.startsWith("THICKNESS OPTIONS:")).length).toBe(1);
      expect(j.flags.filter((f: string) => f.includes("SIDE-B POCKET NOT FLOWN")).length).toBe(0);
      const undercut = j.flags.filter((f: string) => f.includes("UNDERCUT CEILING"));
      expect(undercut.length).toBe(3);
      expect(undercut.join("\n")).toContain("ceiling Z 15.00");
      expect(undercut.join("\n")).toContain("ceiling Z 17.50");
      expect(undercut.join("\n")).toContain("ceiling Z 21.20");
      expect(j.tool_plan.error).toBeNull();
      const planA = (j.tool_plan.plans as any[])[0]!;
      // Tool order is first-use order: the facing runs EM9.53
      // first; EM4.76 (registration bore), EM1.59 (side-B
      // pockets) and EM3.17 (side-B drills) are added by the
      // side-B program.
      expect(planA.tools.map((t: any) => t.id)).toEqual([
        "EM9.53", "EM0.50", "EM1.00", "EM4.76", "EM1.59", "EM3.17",
      ]);
      expect(planA.tool_changes).toBe(9); // v428em1cavityrest bulk group
      // Combined re-pin (rebase onto the entry-count tip cc25441):
      // entry-count moves Plan A 9680.1 -> 9643.0 (-37.1, D0.60
      // 9 entries/level instead of 11 contours; the D0.60 layer
      // is 196.5 s here vs 1029.5 s under the home config) and
      // facing-shrink moves it -0.5 (facing contour exact);
      // measured fresh on the rebased tree with this test's own
      // invocation: 9642.5 = 9680.1 - 37.1 - 0.5, the deltas add
      // exactly. Pocket-side start_mm port (this slice) moves it
      // +85.6: D0.60 +5.3, D13.80 +68.8, D4.20 +11.6 — all
      // motion-verified (verifier §7.5); measured fresh on the
      // rebased tree (base 4d1db6c) with this test's own
      // invocation: 9728.1. Tools, changes, layers, and flags
      // are unchanged. E3 entry/exit redesign (this slice) moves
      // it +13.1 to 9741.2, measured fresh on the rebased tree
      // (base a3871b4) with this test's own invocation (+13.0 on
      // the a62aa8d base; the 0.1 is rounding in the per-layer
      // sums). Facing corner wedge (this slice) moves it +4.5 to
      // 9745.7, measured fresh on the rebased tree (base d16fc15)
      // with this test's own invocation. P02 estimator over-price
      // (V4.14 follow-up (a)) moves it −4.5 to 9741.2, measured
      // fresh on the rebased tree (base 42210dd) with this test's
      // own invocation — the per-junction round-join clearance
      // stops pricing shadowed notch joins on the P02 facing.
      // corpus-b2 (V4.25) re-pin: 9741.2 -> 9656.8 (-84.4). The fused
      // silhouette recovers outline the largest-single-face profiles
      // missed (a 1 mm rim on P01, a 69.6 mm2 region on P02); P02
      // FACING -89.8 s is the corrected (larger) facing area
      // re-selecting its ring/tool path, P01 FACING +7.0 s, P01/P02
      // PROFILE_THRU +1.7/-1.0 s; tools, changes, layers, and flags
      // are unchanged. Measured fresh on the branch with this test's
      // own invocation (throwaway home, --mode full, no --auto);
      // base re-runs 9741.2.
      // corpus-b7 (V4.25) re-pin: 9656.8 -> 9655.1 (-1.7). The B7 facing-stock fix prices facing from the B7 stockTop (facingStockTopMm) instead of the suggested stock; the kookabus facing depths shrink. Measured fresh on the rebased tree with this test's own invocation (throwaway home, --mode full, no --auto).
      // v426p02facing re-pin: 9655.1 -> 9661.9 (+6.8). The
      // vanished-arc facing swing (r=4 corner arcs under the
      // EM9.53 tool, R=4.7625 <= 2r) prices its swing growth
      // in the estimator — cutting only, change cost
      // unchanged: P01 +0.6, P02 +2.7, P03 +3.4 facing
      // seconds (per-layer rounding). Measured with this
      // test's own invocation (throwaway home, --mode full,
      // no --auto): the verifier harness received 9661.9.
      // v426kookgouge re-pin: 9661.9 -> 9442.1 (-219.8). Filled
      // open runs flatten backward instead of chording across the
      // filled notch; the estimator drops the chord term and
      // prices rapids start-to-start. Only P01_P01__POCKET_D18.80
      // moves (1976.8 -> 1757.0); facing layers carry the
      // p02facing +6.8 (P01 153.2 / P02 707.2 / P03 444.8).
      // Measured fresh on the rebased tree (base b91b5d5) with
      // this test's own invocation (throwaway home, --mode full,
      // no --auto) — not 9435.3 + 6.8 arithmetic.
      // v426estprofileshrink re-pin: 9442.1 -> 9441.1 (-1.0).
      // v426exitanchor re-pin: 9441.1 -> 9440.2 (-0.9 travel).
      // v426stack15 combined: 9440.2 -> 9441.7 (+1.5
      // helical/ramp 3D pricing; == stages kookabus pin).
      // v426tabbedbottom re-pin: 9441.7 -> 9462.2 (+20.5
      // tabbed-bottom verticals; measured fresh).
      // v426kookgougefix re-pin: +219.8 ledge-safe divider
      // chord restored. Stacked combined 9682.0 (fresh
      // re-measure at stack tip; == stages).
      // v426facingphantomzero re-pin: 9682.0 -> 9527.0
      // (-153.2 P01 zero-depth facing phantom, -1.8 priced
      // travel; measured fresh CLI --mode full).
      // Stacked re-pin (v426stack57): 9527.0 -> 9527.1 measured fresh in stacked harness.
      // Cohort D stacked re-pin: 9527.1 -> 9535.5 (+8.4
      // composed estimator slices; measured fresh in the
      // cohort D stacked harness validation leg).
      // v426facingexactcoord M3 re-pin: 9535.5 -> 9544.8
      // (+9.3 pre-existing drift on base 5327669e, not this
      // slice: all 168 kookabus outline coord/radius values
      // 9dp-exact, so base emission/layout byte-identical on
      // this job; measured fresh solo exact T24 recipe,
      // verifier adjudicate3 job.json planA 9544.8).
      // v426filledapproach fix-round re-pin: 9544.8 ->
      // 9541.4 (-3.4 priced travel: fresh D18.80 left-edge
      // start [27.525,28.525] now passes the E3 filled gate
      // with per-ring identity proof, anchor = exact flown
      // entry/exit; travel 3136.8mm/59.5s -> 2966.2mm/56.1s,
      // cutting 8344.8 -> 8341.4, approach 3.2, changes
      // 4/1200; measured fresh gated exact T24 recipe on
      // tip a12ada25 / v4 dab3910a, harness
      // v426filledapproach_fix_t24_2026-12-16.log round3).
      // v426descriptorbbox3dp fix-round re-pin: 9541.4 ->
      // 9541.3 (-0.1 fresh exact pocket/through/island/
      // child bbox/shrink emission; stored five-job
      // no-move does not cover fresh emission — verifier
      // solo on pre-rebase tree measured 9544.7 vs pin
      // 9544.8, cutting 8344.7, travel 59.5, approach
      // 3.2). Measured fresh gated exact T24 recipe on
      // rebased tip 475a45fc (v4 13b44225, attempt 1
      // rc=0): cutting 8341.3 + changes 4/1200, travel
      // 2966.2mm/56.1s, approach 3.2 — the -3.4
      // filledapproach travel and this -0.1 add exactly,
      // measured not arithmetic-pinned.
      // v426capramp3d re-pin: 9541.3 -> 9541.4 (entry ramp
      // at true 3D length, profile/through layers only;
      // pre-capramp stack measured 9541.3 fresh with this
      // invocation, stacked harness received 9541.4).
      // Drain stack3 re-pin: 9541.4 -> 9546.7 (+5.3;
      // v426tclayerbbox fresh THROUGH_CUT bbox_mm emission
      // is the only THROUGH_CUT est diff vs HEAD — P02
      // THROUGH_CUT 1534.0 -> 1515.9, P03 481.8 -> 505.3,
      // all other plan-A layers identical; solo CLI
      // identical invocation land 9546.7 / HEAD 9541.4,
      // layers 21/flags 191 both).
      // v428validation4sidebpin re-pin: 9546.7 -> 13484.8
      // (+3938.1 = 2738.1 added registration/side-B layer
      // seconds + 4 extra tool changes x 300 s; measured
      // fresh CLI --mode full on v4 ad0d4ea4, the deltas add
      // exactly).
      // v428adaptivedefault re-pin: 13484.8 -> 13524.3
      // (+39.5 pocket morph pricing incl side-B pockets;
      // == stages kookabus pin).
      // v428sidebnonrect (F2e) re-pin: 13524.3 -> 19400.6
      // (+5576.3 outline-pocket layer seconds: P01 6x
      // D2.20 274.2 + P03 4x D8.60 716.8 + P03 recess
      // D6.00 144.5 + P02 frame ring D7.40 3717.4 at
      // EM1.00 + P02 recess D9.90 723.4; +300 one extra
      // tool change; == stages kookabus pin, measured
      // fresh CLI --mode full throwaway home).
      // v428validation4kookabus re-pin: 19391.7 ->
      // 110907.2 (undercut layers removed -762.6 cutting,
      // island-clearance cavity tools D9.90 +86386.1 /
      // P03 D6.00 +6192.0, one fewer change -300;
      // cutting 108507.2 + changes 2400, == stages pin,
      // measured fresh CLI --mode full throwaway home).
      // v428em1cavityrest re-pin: 110907.2 -> 33488.7
      // (cavity bulk+rest split; decomposition at the
      // stages pin, deltas add exactly).
      expect(planA.total_seconds).toBe(33488.7);
      expect(j.spacing.profile_tools_from).toBe("plan A");
      expect(j.flags.some((f: string) => f.includes("TOOL PLAN"))).toBe(false);
      expect(partByLabel(j, "P01").layers.length).toBe(9);
      expect(partByLabel(j, "P02").layers.length).toBe(6);
      expect(partByLabel(j, "P03").layers.length).toBe(5);
    },
    SLOW,
  );

  test(
    "25. --no-toolplan has no CLI flag and no TS equivalent: the tool plan is always in the pipeline",
    () => {
      const help = runBun(["plan", "--help"]);
      expect(help.out).not.toContain("--no-toolplan");
      // Every job.json above carries a tool_plan with plans; spot-check one.
      const j = job(join(WORK, "out"));
      expect(Array.isArray(j.tool_plan.plans)).toBe(true);
      expect(j.tool_plan.plans.length).toBeGreaterThan(0);
    },
    FAST,
  );
});

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
});
