// Reversed first-segment record vs flown geometry
// (v426grainfirstseg, tabbedfirstseg §4.1).
//
// profileFirstSegRevRecord measures the flipped traversal
// (grain-aligned conventional / conventional default):
// through = inward offset reversed (first seg = climb
// contour's last), outer = outward offset unreversed +
// farthest-point rotation. This pin holds the geometry
// mirror to buildProfile's flown first bottom segment
// under grain_direction x (placed-0, tabs thick 1 count 0,
// EM6.35 d = 3.175, feed 30).
//
// Measured base 19d97c2 (probe
// ~/workspace/tmp-scratch/v426grainfirstseg/probe.ts):
// through 40x8 grain-x seg 1.650 (climb 33.650), through
// L 60x30 grain-x 23.650 (climb 53.650), outer 100x80
// 2.772 arc both ways, outer L 100x60 grain-x ~1.69 (climb
// 3.175).
//
// Run: bun test lib/execution/grain_firstseg.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { profileFirstSegRevRecord } from "../geometry/offset.ts";
import type { Loop, Seg } from "../geometry/loops.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426grainfirstseg-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function loopOf(pts: [number, number][]): Loop {
  const segs: Seg[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    segs.push({
      kind: "line",
      p1: { x: pts[i]![0], y: pts[i]![1] },
      p2: { x: pts[i + 1]![0], y: pts[i + 1]![1] },
    });
  }
  return { layer: "", segs, closed: true };
}
const segAt = (rec: [number, number, number] | null, d: number) =>
  rec === null ? null : rec[0] + rec[1] * d;

const lw = (layer: string, pts: [number, number][]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number };
type Op = {
  layer: string;
  tabs: { count: number } | null;
  moves: Move[];
};

function flownFirstSeg(entities: string, layer: string, perim: number): number {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${entities}  0\nENDSEC\n  0\nEOF\n`,
  );
  const layers = [
    ...(layer === "PROFILE"
      ? []
      : [{
          layer: "PROFILE", operation: "profile", part: "P01",
          start_depth: 0, cut_depth: 10, floor_z: 0,
          est: { depth_mm: 10, perimeter_mm: 800, min_width_mm: 8 },
        }]),
    {
      layer, operation: "profile", part: "P01",
      start_depth: 0, cut_depth: 10, floor_z: 0,
      est: { depth_mm: 10, perimeter_mm: perim, min_width_mm: 8 },
    },
  ];
  const planLayers = layers.map((l) => ({
    operation: "profile", kind: "rough", layer: l.layer,
    tool_id: "EM6.35", allowance_mm: 0,
    tabs: { count: 0, length_mm: 5, thickness_mm: 1 },
  }));
  const job = {
    job_version: 3, job_id: "grain-firstseg", config_snapshot: {},
    z_top: 10, grain_direction: "x",
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null,
    suggested_material: { x: 300, y: 300, thickness: 10 },
    layers,
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [{
          id: "EM6.35", kind: "endmill", dia_mm: 6.35,
          feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
          stepdown_mm: 3, stepover_mm: 2.54,
        }],
        layers: planLayers,
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string; toolpaths?: { operations: Op[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations
    .filter((o) => o.layer === layer && o.tabs !== null).at(-1)!;
  expect(op.tabs!.count).toBe(0);
  const i = op.moves.findIndex(
    (m, k) =>
      k > 0 && m.z === 0 && op.moves[k - 1]!.z === 1 &&
      Math.hypot(m.x - op.moves[k - 1]!.x, m.y - op.moves[k - 1]!.y) > 0,
  );
  expect(i).toBeGreaterThan(0);
  const a = op.moves[i - 1]!, b = op.moves[i]!;
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  // Arc first segment (outer join arc): flown length is
  // the arc, not the chord (2.772 vs 2.683 on 100x80).
  if (b.i !== undefined || b.j !== undefined) {
    const r = Math.hypot(b.i ?? 0, b.j ?? 0);
    if (r > 0 && chord > 0) return r * 2 * Math.asin(Math.min(1, chord / (2 * r)));
  }
  return chord;
}

const OUTER: [number, number][] = [[-20, -20], [180, -20], [180, 180], [-20, 180], [-20, -20]];

describe("reversed first-segment record", () => {
  test("through 40x8: record [8,-2] seg 1.650 == flown grain-x", () => {
    const pts: [number, number][] = [[0, 0], [40, 0], [40, 8], [0, 8], [0, 0]];
    const rec = profileFirstSegRevRecord(loopOf(pts), false);
    expect(rec).not.toBeNull();
    expect(rec![0]).toBeCloseTo(8, 3);
    expect(rec![1]).toBeCloseTo(-2, 3);
    expect(segAt(rec, 3.175)).toBeCloseTo(1.65, 3);
    const flown = flownFirstSeg(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", pts), "THROUGH_CUT", 96,
    );
    expect(flown).toBeCloseTo(segAt(rec, 3.175)!, 3);
  });

  test("through L 60x30: record seg 23.650 == flown grain-x", () => {
    const pts: [number, number][] = [[0, 0], [60, 0], [60, 10], [10, 10], [10, 30], [0, 30], [0, 0]];
    const rec = profileFirstSegRevRecord(loopOf(pts), false);
    expect(segAt(rec, 3.175)).toBeCloseTo(23.65, 3);
    const flown = flownFirstSeg(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", pts), "THROUGH_CUT", 180,
    );
    expect(flown).toBeCloseTo(segAt(rec, 3.175)!, 3);
  });

  test("outer L 100x60: regime break caps window (dMax 1 < 3.175, bound at production d)", () => {
    // The reversed farthest point jumps corners as d grows:
    // seg(d) is linear only to d = 1, so the record window
    // caps there and estProfile prices the bound at
    // d = 3.175 (flown seg ~1.69 arc) — correct, not exact
    // (tabbedfirstseg §4.2 window-cap form).
    const pts: [number, number][] = [[0, 0], [100, 0], [100, 20], [30, 20], [30, 60], [0, 60], [0, 0]];
    const rec = profileFirstSegRevRecord(loopOf(pts), true);
    expect(rec).not.toBeNull();
    expect(rec![2]).toBe(1);
    const flown = flownFirstSeg(lw("PROFILE", pts), "PROFILE", 320);
    expect(flown).toBeGreaterThan(1.6);
    expect(flown).toBeLessThan(1.75);
  });

  test("outer rect 100x80: reversed seg 2.772 == flown arc (symmetric join arc)", () => {
    const pts: [number, number][] = [[0, 0], [100, 0], [100, 80], [0, 80], [0, 0]];
    const rec = profileFirstSegRevRecord(loopOf(pts), true);
    expect(segAt(rec, 3.175)).toBeCloseTo(2.772, 2);
    const flown = flownFirstSeg(lw("PROFILE", pts), "PROFILE", 360);
    expect(flown).toBeCloseTo(segAt(rec, 3.175)!, 2);
  });

  test("tiny loop vanishing at d=0.25: null record (bound stands)", () => {
    const pts: [number, number][] = [[0, 0], [0.4, 0], [0.4, 0.4], [0, 0.4], [0, 0]];
    expect(profileFirstSegRevRecord(loopOf(pts), false)).toBeNull();
  });
});
