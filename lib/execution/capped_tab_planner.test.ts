// v428cappedtabplanner — planner must never silently ship a
// tab thinner than nominal (Round 12 residual of
// v428tabbandplacement).
//
// Verify-first on base v4 43a0dd81: fresh kookabus
// (bench home copied read-only, clamp margin 20 remedy)
// plan->guides->toolpaths->gcode both setups->sim. The P02
// THROUGH_CUT tabs (2, nominal thickness 3 mm, length 5)
// sit entirely inside the SIDE_B_POCKET_D9.90 footprint;
// part top 11.9, bottom pocket depth 9.9, so the material
// web the tab can physically occupy is 11.9-9.9 = 2.00 mm.
// v428tabbandplacement made the verifier honest about the
// cap (named in the sim layer note, gouge 0), but the
// PLANNER still placed the tabs blind: nothing at
// generation time prices the remaining material under the
// tab slot, relocates to a full-thickness site when one
// exists, or flags the thin tab by name before cutting.
//
// Fix contract pinned here:
// - tab placement scores remaining material thickness at
//   the tab centre (and centre +/- length/4) against every
//   other same-part cut that can cap the tab band (top
//   pocket/profile/drill floors, side-B bottom pockets);
//   a capped even centre relocates by the smallest shift
//   to a full-thickness site (deterministic, bounded so
//   spans cannot cross neighbours, same-layer disc clear
//   rule still applies), noted by name.
// - no full-thickness site: the thickest available site
//   is kept and flagged by name on the entry with measured
//   physical vs nominal thickness, the capping layer, and
//   the remedy — never shipped silently.
// - hostile: cap at/below the profile floor (physical
//   thickness 0, tab destroyed) refuses by name.
// - uncapped jobs and tabs-disabled configs are unchanged
//   (no relocation, no flag; byte-identical placement).
//
// Run: bun test lib/execution/capped_tab_planner.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { simVerifyEnvelope } from "./sim_verify.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/capped-tab-planner");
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

// 80x60x9 part, pocket over part of the 30x10 through slot,
// slot tabs count 2 / length 5 / thickness 3 (tabZ 3).
function buildJob(opts: {
  pocketDepth: number;
  pocket: [number, number][];
  throughTabs?: { count: number; length_mm: number; thickness_mm: number } | null;
}): { dir: string; env: Obj } {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[0, 0], [80, 0], [80, 60], [0, 60]];
  const slot: [number, number][] = [[25, 25], [55, 25], [55, 35], [25, 35]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("POCKET", opts.pocket)}${lwpolyline("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
  const job: Obj = {
    job_version: 3, job_id: "capped-tab-planner", config_snapshot: {}, z_top: 9,
    parts: [{ name: "P01", height_mm: 9, z_top: 9, top_z: 9 }],
    material: null, suggested_material: { x: 80, y: 60, thickness: 9 },
    layers: [
      { layer: "POCKET", operation: "pocket", part: "P01", start_depth: 0,
        cut_depth: opts.pocketDepth, floor_z: 9 - opts.pocketDepth,
        est: { depth_mm: opts.pocketDepth, area_mm2: 1800, min_width_mm: 30, perimeter_mm: 180 } },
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
          tabs: opts.throughTabs === undefined
            ? { count: 2, length_mm: 5, thickness_mm: 3 }
            : opts.throughTabs },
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

function throughEntry(env: Obj): Obj {
  return env.toolpaths.operations.find(
    (e: Obj) => e.layer === "THROUGH_CUT" && e.tabs);
}
function notesOf(env: Obj, layer: string): string {
  return env.toolpaths.operations
    .filter((e: Obj) => e.layer === layer)
    .flatMap((e: Obj) => e.notes as string[]).join("\n");
}

describe("capped-tab planner (relocate / flag / refuse)", () => {
  test("partial overlap: capped even centre relocates to full-thickness material", () => {
    // Pocket floor z=2 covers the slot's left portion; a
    // full-thickness site exists on the right. Nominal tab
    // thickness 3 must be physically real at both tabs.
    const { dir, env } = buildJob({
      pocketDepth: 7,
      pocket: [[10, 15], [42, 15], [42, 45], [10, 45]],
    });
    expect(env.ok).toBe(true);
    const notes = notesOf(env, "THROUGH_CUT");
    expect(notes).toContain("tab relocated");
    expect(notes).toContain("POCKET");
    expect(notes).not.toContain("capped tab:");
    expect(throughEntry(env).tabs.count).toBe(2);
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.global.gouge_columns).toBe(0);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.ok).toBe(true);
  }, 120_000);

  test("slot entirely over pocket floor: thin tab flagged by name with numbers + remedy, sim still clean", () => {
    // Pocket floor z=2 everywhere over the slot: physical
    // tab 2.00 mm vs nominal 3 mm, no relocation exists.
    const { dir, env } = buildJob({
      pocketDepth: 7,
      pocket: [[10, 15], [70, 15], [70, 45], [10, 45]],
    });
    expect(env.ok).toBe(true);
    const notes = notesOf(env, "THROUGH_CUT");
    expect(notes).toContain("capped tab:");
    expect(notes).toContain("2.00 mm");
    expect(notes).toContain("nominal 3");
    expect(notes).toContain("POCKET");
    expect(notes).toContain("remedy");
    expect(throughEntry(env).tabs.count).toBe(2);
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.global.gouge_columns).toBe(0);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.ok).toBe(true);
  }, 120_000);

  test("hostile: pocket floor at the through floor destroys the tab — refused by name", () => {
    const { env } = buildJob({
      pocketDepth: 9,
      pocket: [[10, 15], [70, 15], [70, 45], [10, 45]],
    });
    expect(env.ok).toBe(false);
    expect(env.error).toBe("tab_destroyed_by_overlapping_cut");
    expect(env.message).toContain("THROUGH_CUT");
    expect(env.message).toContain("POCKET");
    expect(env.message).toContain("remedy");
  }, 120_000);

  test("uncapped control: pocket floor above tabZ — no relocation, no flag", () => {
    const { env } = buildJob({
      pocketDepth: 5,
      pocket: [[10, 15], [70, 15], [70, 45], [10, 45]],
    });
    expect(env.ok).toBe(true);
    const notes = notesOf(env, "THROUGH_CUT");
    expect(notes).not.toContain("tab relocated");
    expect(notes).not.toContain("capped tab:");
    expect(throughEntry(env).tabs.count).toBe(2);
  }, 120_000);

  test("tabs-disabled config unchanged over a destroyed-tab pocket", () => {
    const { env } = buildJob({
      pocketDepth: 9,
      pocket: [[10, 15], [70, 15], [70, 45], [10, 45]],
      throughTabs: null,
    });
    expect(env.ok).toBe(true);
    expect(notesOf(env, "THROUGH_CUT")).not.toContain("capped tab:");
  }, 120_000);
});
