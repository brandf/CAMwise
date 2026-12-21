// Generator pins for exact lobe-start approach rapids
// (tabbedlobeentry §4.4, v426lobestartrecord): buildProfile
// rapids between flown contour starts in offset order —
// level 0 path (first approach from the previous op), later
// levels ret+path, bottom traversal ret+path — where a
// split wire's contours are its offset lobes. Per-op
// horizontal rapid jumps below exclude each op's first
// rapid (the level-boundary return / first approach, which
// starts the op's move list): BIG 20+20 neck20 starts
// (3.175,3.175)/(43.175,9) jump 40.422; SMALL 16.003;
// MIXED small+rect jumps 16.003 then 84.001 (path 100.004,
// return 100 in the bottom traversal); TRIPLE jumps
// 30.560/30.000 (path 60.560, return 60.282). Estimator
// side: lib/pipeline/profile_lobe_start_rapids.test.ts.
//
// Run: bun test lib/execution/lobe_start_rapids.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426lobestartrecord");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Pt = [number, number];
function lw(layer: string, pts: Pt[]): string {
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
}
function dumbbell(S: number, w: number, g: number): Pt[] {
  const y0 = (S - w) / 2, y1 = (S + w) / 2, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const RECT: Pt[] = [[100, 0], [120, 0], [120, 20], [100, 20]];
const TRIPLE: Pt[] = [[0, 0], [20, 0], [20, 9], [30, 9], [30, 0], [50, 0], [50, 9], [60, 9], [60, 0], [80, 0], [80, 20], [60, 20], [60, 11], [50, 11], [50, 20], [30, 20], [30, 11], [20, 11], [20, 20], [0, 20]];

function flownJumps(wires: Pt[][]): number[][] {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: Pt[] = [[-60, -60], [220, -60], [220, 120], [-60, 120]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw("PROFILE", outer)}${wires.map((w) => lw("THROUGH_CUT", w)).join("")}  0\nENDSEC\n  0\nEOF\n`);
  const L = (layer: string, perim: number) => ({
    layer, operation: "profile", part: "P01", start_depth: 0, cut_depth: 10,
    floor_z: 0, est: { depth_mm: 10, perimeter_mm: perim, loop_count: wires.length, min_width_mm: 2 },
  });
  const P = (layer: string) => ({
    operation: "profile", kind: "rough", layer, tool_id: "EM6.35", allowance_mm: 0,
    tabs: { count: 4, length_mm: 5, thickness_mm: 1 },
  });
  const job = {
    job_version: 3, job_id: "lobe-start", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 300, y: 200, thickness: 10 },
    layers: [L("PROFILE", 1000), L("THROUGH_CUT", 196)],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
        layers: [P("PROFILE"), P("THROUGH_CUT")],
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
      const jumps: number[] = [];
      let prev: { x: number; y: number } | null = null;
      for (const m of op.moves) {
        if (prev && m.t === "rapid") {
          const d = Math.hypot(m.x - prev.x, m.y - prev.y);
          if (d > 0.001) jumps.push(Math.round(d * 1000) / 1000);
        }
        prev = m;
      }
      return jumps;
    });
}

describe("buildProfile: horizontal rapids fly lobe-start to lobe-start", () => {
  test("big dumbbell: 40.422 jump per level, bottom ret+path", () => {
    expect(flownJumps([dumbbell(20, 2, 20)])).toEqual([
      [40.418], [40.418], [40.418, 40.418, 40.418],
    ]);
  });
  test("small dumbbell: 16.003 jump per level", () => {
    expect(flownJumps([dumbbell(8, 1, 8)])).toEqual([
      [15.981], [15.981], [15.981, 15.981, 15.981],
    ]);
  });
  test("mixed small+rect: path 16.003+84.001, bottom return 100", () => {
    expect(flownJumps([dumbbell(8, 1, 8), RECT])).toEqual([
      [15.981, 84.044], [15.981, 84.044],
      [15.981, 84.044, 100, 15.981, 84.044],
    ]);
  });
  test("triple lobe: path 30.560+30, bottom return 60.282", () => {
    expect(flownJumps([TRIPLE])).toEqual([
      [30.609, 30], [30.609, 30],
      [30.609, 30, 60.226, 30.609, 30],
    ]);
  });
});
