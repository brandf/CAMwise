// Generator pins for per-lobe entry/reposition
// (tabbedlobesplit §4.1, v426tabbedlobeentry): buildProfile
// flies every offset lobe as its own contour — entry
// plunge + retract per lobe per level, bottom reposition
// plunge per lobe (to tabHeight on a full-coverage lobe,
// to zBot on a placed-0 lobe, no diagonal), none when a
// single lobe survives. Dumbbell through-cuts (EM6.35,
// depth 10, tab thick 1, clearance gap 5):
//   BIG 20+20 tabs4: entry plunge-feed 9/16 mm levels0/1
//     (2 lobes x 4.5/8), bottom level 56 = entries 22 +
//     reposition plunges 2x15 + vert drops 4
//   SMALL 8+8 tabs2 placed0: bottom 52 = 22 + 2x15
//   FULL 12+12 tabs3 placed[1,2]: bottom 52 = 22 +
//     plunges 15+14 (full-coverage to tabHeight) + drop 1
//   UNEQ 20+6 tabs3 single lobe: bottom 15 = entry 11 +
//     vert drops 4, no reposition plunge
// Estimator side: lib/pipeline/profile_tabbed_lobe_entry.test.ts.
//
// Run: bun test lib/execution/tabbed_lobe_entry.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tabbedlobeentry");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lw(layer: string, pts: [number, number][]): string {
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
}
function dumbbell(S: number, w: number, g: number): [number, number][] {
  const y0 = (S - w) / 2, y1 = (S + w) / 2, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const UNEQ: [number, number][] = [[0, 0], [20, 0], [20, 9], [40, 9], [40, 7], [46, 7], [46, 13], [40, 13], [40, 11], [20, 11], [20, 20], [0, 20]];

function flown(pts: [number, number][], tabs: { count: number; length_mm: number; thickness_mm: number }) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[-30, -30], [110, -30], [110, 70], [-30, 70]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw("PROFILE", outer)}${lw("THROUGH_CUT", pts)}  0\nENDSEC\n  0\nEOF\n`);
  const L = (layer: string, perim: number) => ({
    layer, operation: "profile", part: "P01", start_depth: 0, cut_depth: 10,
    floor_z: 0, est: { depth_mm: 10, perimeter_mm: perim, loop_count: 1, min_width_mm: 2 },
  });
  const P = (layer: string, t: typeof tabs) => ({
    operation: "profile", kind: "rough", layer, tool_id: "EM6.35", allowance_mm: 0, tabs: t,
  });
  const job = {
    job_version: 3, job_id: "lobe-entry", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 160, y: 120, thickness: 10 },
    layers: [L("PROFILE", 480), L("THROUGH_CUT", 196)],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
        layers: [P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }), P("THROUGH_CUT", tabs)],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean; error?: string;
    toolpaths: { operations: { layer: string; moves: { t: string; x: number; y: number; z: number }[] }[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths.operations
    .filter((o) => o.layer === "THROUGH_CUT")
    .map((op) => {
      let plungeFeed = 0;
      let prev: { x: number; y: number; z: number } | null = null;
      for (const m of op.moves) {
        if (prev && m.t === "feed" && Math.hypot(m.x - prev.x, m.y - prev.y) < 0.001 && m.z < prev.z) {
          plungeFeed += prev.z - m.z;
        }
        prev = m;
      }
      return Math.round(plungeFeed * 1000) / 1000;
    });
}

describe("buildProfile: entry/reposition per lobe, not per wire", () => {
  test("big dumbbell tabs4: plunge-feed 9/16/56 (2 lobes + 2 bottom plunges)", () => {
    expect(flown(dumbbell(20, 2, 20), { count: 4, length_mm: 5, thickness_mm: 1 }))
      .toEqual([9, 16, 56]);
  });
  test("small dumbbell tabs2 placed-0: 9/16/52 (repositioned to zBot)", () => {
    expect(flown(dumbbell(8, 1, 8), { count: 2, length_mm: 5, thickness_mm: 1 }))
      .toEqual([9, 16, 52]);
  });
  test("full-coverage lobe tabs3: 9/16/52 (one bottom plunge to tabHeight)", () => {
    expect(flown(dumbbell(12, 2, 12), { count: 3, length_mm: 5, thickness_mm: 1 }))
      .toEqual([9, 16, 52]);
  });
  test("single surviving lobe tabs3: 4.5/8/15 (no reposition)", () => {
    expect(flown(UNEQ, { count: 3, length_mm: 5, thickness_mm: 1 }))
      .toEqual([4.5, 8, 15]);
  });
});
