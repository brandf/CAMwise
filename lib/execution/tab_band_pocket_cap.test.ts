// v428tabbandplacement — tab band capped by an overlapping
// pocket floor (Round 8, kookabus residual).
//
// Verify-first on base v4 e765093c: fresh kookabus plan ->
// guides -> toolpaths (plan 148 s, toolpaths 24.6 s under
// sibling load; 452 ops). The 240 check-A gouge columns
// (F=12.90, h=11.90) and 2 failed tab probes are the P02
// THROUGH_CUT tabs (loops 1/3, EM0.50, floor 9.90, tab
// thickness 3, tabZ 12.90, atom mids (251.85,64.21) and
// (170.26,73.63) in the B frame). Attribution by segment
// distance over every same-side move below tabZ: the only
// cutter at either atom mid is P02 SIDE_B_POCKET_D9.90
// (EM1.00 raster, floor 21.8-9.9=11.90) — 30 covering
// moves per mid, nearest 0.019/0.069 mm. No same-layer
// move cuts either mid. The through slots' bbox
// (225.1..322.0, 54.4..74.1) lies entirely inside that
// pocket's footprint (187.6..326.6, 24.5..130.0), so no
// tab placement avoids the pocket: the tab band
// 9.90..12.90 straddles the cavity floor 11.90, and the
// tab that can physically exist is 9.90..11.90 (2 mm,
// flush with the cavity floor). The generator's lift to
// 12.90 rides in cavity air and cuts no part material.
//
// Root cause is the verifier's tab-band model, not tab
// placement: sim_verify's cutBelowTab mask (which stops
// the F tab-raise where a move already cut below tabZ)
// only rasterised THIS layer's entries, on the stated
// assumption that "pockets and drills cut inside the part
// and cannot reach the profile kerf" — false for a
// through-cut slot inside a pocket footprint, whose kerf
// is inside the part. So F raised to 12.90 over columns
// the pocket legitimately cleared to 11.90 (240 gouge
// columns), and the two-sided tab probe demanded exactly
// 12.90 at mids capped at 11.90. Fix: the mask covers
// every same-frame move below tabZ (bbox-filtered to the
// tab atoms, each op's own tool radius), and the probe's
// expected height is capped by the lowest OTHER-layer
// cut covering the atom mid — but only while that cap
// stays above the profile floor (a tab remains). A cap
// at/below the floor is a destroyed tab and still fails;
// a same-layer cutter never caps the probe.
//
// Legs: slot inside a pocket footprint whose floor sits
// between the through floor and tabZ -> sim gouge 0, tab
// probes pass at the capped height, cap named in the
// layer note. Hostile: pocket floor at the through floor
// (tab destroyed) -> planner refuses by name
// (v428cappedtabplanner; originally tab probes failed).
//
// Run: bun test lib/execution/tab_band_pocket_cap.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { simVerifyEnvelope } from "./sim_verify.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/tab-band-cap");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

type Obj = Record<string, any>;

function buildJob(pocketDepth: number): { dir: string; env: Obj } {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[0, 0], [80, 0], [80, 60], [0, 60]];
  const pocket: [number, number][] = [[10, 15], [70, 15], [70, 45], [10, 45]];
  const slot: [number, number][] = [[25, 25], [55, 25], [55, 35], [25, 35]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("POCKET", pocket)}${lwpolyline("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
  const job: Obj = {
    job_version: 3, job_id: "tab-band-cap", config_snapshot: {}, z_top: 9,
    parts: [{ name: "P01", height_mm: 9, z_top: 9, top_z: 9 }],
    material: null, suggested_material: { x: 80, y: 60, thickness: 9 },
    layers: [
      { layer: "POCKET", operation: "pocket", part: "P01", start_depth: 0,
        cut_depth: pocketDepth, floor_z: 9 - pocketDepth,
        est: { depth_mm: pocketDepth, area_mm2: 1800, min_width_mm: 30, perimeter_mm: 180 } },
      { layer: "THROUGH_CUT", operation: "profile", part: "P01", start_depth: 0,
        cut_depth: 9, floor_z: 0,
        est: { depth_mm: 9, area_mm2: 300, min_width_mm: 10, perimeter_mm: 80 } },
      { layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0,
        cut_depth: 9, floor_z: 0,
        est: { depth_mm: 9, area_mm2: 4800, min_width_mm: 60, perimeter_mm: 280 } },
    ],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 },
        { id: "EM3.17", kind: "endmill", dia_mm: 3.175, feed_mm_s: 10, plunge_mm_s: 3.3, spindle_rpm: 20000, stepdown_mm: 1, stepover_mm: 1.27 },
      ],
      layers: [
        { operation: "pocket", kind: "rough", layer: "POCKET", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
        { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM3.17", allowance_mm: 0,
          tabs: { count: 2, length_mm: 5, thickness_mm: 3 } },
        { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: 0,
          tabs: { count: 4, length_mm: 5, thickness_mm: 3 } },
      ] }] },
    cut_order: ["pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  const env = toolpathsEnvelope(dir) as Obj;
  if (env.ok) {
    job["toolpaths"] = env.toolpaths;
    const blob = JSON.stringify(job);
    writeFileSync(join(dir, "job.json"), blob);
    writeFileSync(join(dir, "manifest.json"), blob);
  }
  return { dir, env };
}

describe("tab band capped by overlapping pocket floor", () => {
  test("pocket floor between through floor and tabZ: gouge 0, tab probes pass capped", () => {
    // Pocket floor z=2, through floor 0, tabZ 3: the tab
    // that exists is 0..2, flush with the pocket floor.
    const { dir, env } = buildJob(7);
    expect(env.ok).toBe(true);
    const body = simVerifyEnvelope(dir) as Obj;
    const through = body.layers.find((l: Obj) => l.layer === "THROUGH_CUT");
    expect(body.global.gouge_columns).toBe(0);
    expect(through.failed).toBe(0);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.ok).toBe(true);
    expect(through.note).toContain("capped");
  }, 120_000);

  test("hostile: pocket floor at the through floor destroys the tab — planner refuses by name", () => {
    // v428cappedtabplanner supersedes the probe-failure
    // expectation: generation itself refuses a destroyed
    // tab (physical thickness 0) instead of emitting
    // toolpaths the sim then fails.
    const { env } = buildJob(9);
    expect(env.ok).toBe(false);
    expect(env.error).toBe("tab_destroyed_by_overlapping_cut");
    expect(env.message).toContain("THROUGH_CUT");
    expect(env.message).toContain("remedy");
  }, 120_000);
});
