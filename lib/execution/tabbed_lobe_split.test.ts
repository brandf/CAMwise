// Generator pins for lobe-split tabbed contours
// (tabbedbottom §4.3, v426tabbedlobesplit): buildProfile
// distributes tabs over offset lobes, not source loops.
// Dumbbell through-cuts (EM6.35, depth 10, tab thick 1):
// placed count + vertical lift/drop count flown.
//   20+20 neck2 tabs4: lobes 54.635x2 placed 4 vert 8
//     (repositioned lobes, no single-contour start drop)
//   8+8 neck1 tabs2: lobes 6.604x2 fit-cap placed 0
//     vert 0
//   12+12 neck2 tabs4: lobes 22.635x2 placed 4, spacing
//     11.318 <= extended 11.35 full-coverage vert 0
//   20+6 neck2 tabs3: one lobe survives placed 3 vert 7
//     (2n+1, the start drop is real on one contour)
// Estimator side: lib/pipeline/profile_tabbed_lobesplit.test.ts.
//
// Run: bun test lib/execution/tabbed_lobe_split.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tabbedlobesplit");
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
    job_version: 3, job_id: "lobe-split", config_snapshot: {}, z_top: 10,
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
    toolpaths: { operations: { layer: string; tabs: { count: number } | null; moves: { t: string; x: number; y: number; z: number }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths.operations.find((o) => o.layer === "THROUGH_CUT" && o.tabs)!;
  let vert = 0;
  let prev: { x: number; y: number; z: number } | null = null;
  for (const m of op.moves) {
    if (prev && Math.hypot(m.x - prev.x, m.y - prev.y) < 0.001 &&
      Math.abs(Math.abs(m.z - prev.z) - 1) < 0.001 && m.t === "feed") vert++;
    prev = m;
  }
  return { placed: op.tabs!.count, vert };
}

describe("buildProfile: tabs distribute over offset lobes", () => {
  test("big dumbbell tabs4: placed 4, vert 8 (no start drop)", () => {
    expect(flown(dumbbell(20, 2, 20), { count: 4, length_mm: 5, thickness_mm: 1 }))
      .toEqual({ placed: 4, vert: 8 });
  });
  test("small dumbbell tabs2: lobe fit-cap placed 0, vert 0", () => {
    expect(flown(dumbbell(8, 1, 8), { count: 2, length_mm: 5, thickness_mm: 1 }))
      .toEqual({ placed: 0, vert: 0 });
  });
  test("full-coverage lobes tabs4: placed 4, vert 0", () => {
    expect(flown(dumbbell(12, 2, 12), { count: 4, length_mm: 5, thickness_mm: 1 }))
      .toEqual({ placed: 4, vert: 0 });
  });
  test("single surviving lobe tabs3: placed 3, vert 7 (start drop)", () => {
    expect(flown(UNEQ, { count: 3, length_mm: 5, thickness_mm: 1 }))
      .toEqual({ placed: 3, vert: 7 });
  });
});
