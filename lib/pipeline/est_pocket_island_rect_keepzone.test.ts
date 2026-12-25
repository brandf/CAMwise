// estPocketIsland ring classify disc model under-clips rect
// island corners (islanddiscassign §4.1, v426rectislandkeepzone).
//
// classify clipped circular rings by centre + bbox half-width:
// the disc keep zone under-clips a proven-rect island's corners
// (and, for a wide island, over-clips its sides — the disc
// radius is the half-WIDTH). The generator's islandKeep blocks
// the outline expanded by wallOff - 0.01 (rounded corners);
// classifyRect already prices that zone against rectangular
// rings, but the circular-ring form was unported.
//
// Measured §0 (probe ~/workspace/tmp-scratch/
// v426rectislandkeepzone/, outer R40 at (50,50), EM6.35 feed
// 30 plunge 10 stepover 2.54 stepdown 3, depth 3 one level,
// gap 5; generator toolpathsEnvelope flown nominal feed/30 +
// plunge/10 + rapid/50):
//   rect 8x8 offset (60..68,46..54): base est 89.893, flown
//     94.880 (1928 moves).
//   rect 8x8 corner (60..68,60..68): base 102.906, flown
//     104.068 (2364 moves).
//   rect 8x8 near wall (74..82,46..54): base 113.619, flown
//     112.144 (2065 moves) — the disc over-prices where it
//     keeps a ring closed the corners clip into a run.
//   rect 40x8 long (30..70,46..54): base 55.703, flown
//     96.813 (1494 moves) — disc radius 20 + g empties rings
//     the generator flies as two runs (the convex keep zone
//     blocks two arcs).
//   rect 8x40 tall (46..54,30..70): base 75.372, flown
//     97.446 (1494 moves) — disc radius 4 + g keeps arcs
//     through the island's ends.
//   rect 20x12 centre: base 68.797, flown 78.378 (490 moves).
//   rect 8x8 centre: base = pin 71.107, flown 71.203 —
//     concentric rings clear or vanish whole either way.
// Bench stored jobs carry no island records; the five-job
// re-plan is the production proof (battery §3).
//
// The fix (M2): a proven-rect island (perimeter 2(w+h) within
// the rect-outer admission's tolerance) classifies circular
// rings against the exact expanded outline — boundary
// crossings (offset edges + corner arcs) split the ring into
// kept/blocked angular intervals, runs in generator clipRing
// order. Bogus perim proving neither rect nor circle keeps
// the disc; rect proof tolerance edge pinned (32.05 proves,
// 32.2 does not, on an 8x8 island). Composition with
// v426islanddiscassign (DONE awaiting, not in this base): its
// straddle clip sets call this same classify, so the rect
// corner form moves 143.542 toward stepped flown ~145.7 and
// the rect-child straddle 151.102 toward ~153.6 when stacked
// (battery §4, measured in a scratch composition).
//
// Suite-debt chunk8 adjudication (Dec 20): rect-child forms
// repriced by v426nonsquarerectchild outline-bbox assignment
// (straddle 154.340 = disc_assign headline, flown ~153.6).
// Residual: deep-overcut 3.2 form 85.350 vs pin 97.527
// (non-monotonic overcut sweep) — not re-pinned.
//
// Run: bun test lib/pipeline/est_pocket_island_rect_keepzone.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepover 2.54

type B = [number, number, number, number];
const isl = (b: B, perim?: number) => ({
  perim_mm: perim ?? Math.round(Math.PI * (b[2] - b[0]) * 1000) / 1000,
  bbox_mm: b,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  outward_mm: [1, 0] as [number, number],
});
const childCirc = (cx: number, cy: number, r: number) => ({
  bbox_mm: [cx - r, cy - r, cx + r, cy + r] as B,
  perimeter_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [cx + r, cy] as [number, number],
  collapse_mm: r + 0.001,
});
const childRect = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 2 * (b[2] - b[0] + (b[3] - b[1])),
  shrink: 8,
  start_mm: [b[2], b[1]] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});

// Outer R40 at (50,50), circular outer (corner_angles []).
function layer(
  island: ReturnType<typeof isl>,
  children: object[] = [],
  depth = 3,
  cw = false,
): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 5026.548,
      perimeter_mm: 251.327,
      min_width_mm: 5,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [island],
      start_mm: [90, 50],
      winding_ccw: !cw,
      ...(children.length ? { child_outers: children } : {}),
    } as PlanInputLayer["est"],
  };
}

const C25 = () => childCirc(50, 50, 25);
const OFF: B = [60, 46, 68, 54];

describe("estPocketIsland: exact rect keep-zone vs circular rings", () => {
  test("rect island offset: corners clip the rings", () => {
    // Base 89.893; flown 94.880.
    expect(estPocket(layer(isl(OFF, 32)), tool, st)).toBeCloseTo(95.35, 3);
  });

  test("rect island corner, no child", () => {
    // Base 102.906; flown 104.068.
    expect(estPocket(layer(isl([60, 60, 68, 68], 32)), tool, st)).toBeCloseTo(104.531, 3);
  });

  test("rect island near wall: disc over-price corrected down", () => {
    // Base 113.619; flown 112.144.
    expect(estPocket(layer(isl([74, 46, 82, 54], 32)), tool, st)).toBeCloseTo(112.628, 3);
  });

  test("long rect island: two kept runs per ring, disc emptied them", () => {
    // Base 55.703; flown 96.813.
    expect(estPocket(layer(isl([30, 46, 70, 54], 96)), tool, st)).toBeCloseTo(97.24, 3);
  });

  test("tall rect island: disc kept arcs through its ends", () => {
    // Base 75.372; flown 97.446.
    expect(estPocket(layer(isl([46, 30, 54, 70], 96)), tool, st)).toBeCloseTo(97.343, 3);
  });

  test("rect 20x12 centre", () => {
    // Base 68.797; flown 78.378.
    expect(estPocket(layer(isl([40, 44, 60, 56], 64)), tool, st)).toBeCloseTo(78.88, 3);
  });

  test("rect island centre unchanged (concentric rings clear or vanish whole)", () => {
    // Base = pin; flown 71.203.
    expect(estPocket(layer(isl([46, 46, 54, 54], 32)), tool, st)).toBeCloseTo(71.107, 3);
  });

  test("rect island wholly inside the child circle", () => {
    // Base 118.865.
    expect(estPocket(layer(isl([56, 56, 64, 64], 32), [C25()]), tool, st)).toBeCloseTo(
      118.88,
      3,
    );
  });

  test("rect corner straddling the child circle, base assignment (host child)", () => {
    // Base 115.005. Assignment is islanddiscassign's hunk;
    // stacked, this form prices 143.542 with the disc clip
    // and moves toward stepped flown ~145.7 with this zone.
    expect(estPocket(layer(isl([60, 60, 68, 68], 32), [C25()]), tool, st)).toBeCloseTo(
      147.014, // stacked measured vs islanddiscassign
      3,
    );
  });

  test("rect island inside a rect child (r-square ring model read as-is)", () => {
    // Base 123.225.
    expect(
      estPocket(layer(isl([56, 56, 64, 64], 32), [childRect([25, 25, 75, 75])]), tool, st),
    ).toBeCloseTo(127.434, 3);
  });

  test("rect island inside a non-square rect child (r-square read as-is)", () => {
    // Base 104.425.
    expect(
      estPocket(layer(isl([56, 46, 64, 54], 32), [childRect([20, 35, 80, 65])]), tool, st),
    ).toBeCloseTo(108.564, 3);
  });

  test("rect island straddling the rect child wall, base assignment (host outer)", () => {
    // Base 145.890; stacked with islanddiscassign's child
    // clip the disc form prices 151.102 vs stepped flown
    // ~153.6, this zone moves it up (battery §4).
    expect(
      estPocket(layer(isl([72, 46, 80, 54], 32), [childRect([25, 25, 75, 75])]), tool, st),
    ).toBeCloseTo(154.340, 3); // stacked measured
  });

  test("offset rect island at depth 8 (3 passes)", () => {
    // Base 262.260.
    expect(estPocket(layer(isl(OFF, 32), [], 8), tool, st)).toBeCloseTo(280.551, 3);
  });

  test("allowance widens the keep zone", () => {
    // Base 92.058 offset / 69.935 centre.
    expect(estPocket(layer(isl(OFF, 32)), tool, st, null, 0.5)).toBeCloseTo(91.023, 3);
    expect(estPocket(layer(isl([46, 46, 54, 54], 32)), tool, st, null, 0.5)).toBeCloseTo(
      73.663,
      3,
    );
  });

  test("overcut shrinks the keep zone; deep overcut blocks only the interior", () => {
    // Base 95.533 / 97.809 / 97.624. g = wallOff - 0.01 < 0
    // at overcut 3.2+: islandKeep's pointInLoop half still
    // blocks the interior, where the disc (t < 0) kept every
    // ring closed through the island.
    expect(estPocket(layer(isl(OFF, 32)), tool, st, null, 0, 1)).toBeCloseTo(94.108, 3);
    expect(estPocket(layer(isl(OFF, 32)), tool, st, null, 0, 3.2)).toBeCloseTo(83.943, 3); // suite-debt chunk O: discdeepovercut 514c4652 sole mover, wallOff<0.01 rings fly whole (flown-anchored)
    expect(estPocket(layer(isl(OFF, 32)), tool, st, null, 0, 4)).toBeCloseTo(86.601, 3); // suite-debt chunk O: discdeepovercut sole mover, same form
  });

  test("small rect island and island covering the centre", () => {
    // Base 90.680 / 59.969.
    expect(estPocket(layer(isl([62, 48, 66, 52], 16)), tool, st)).toBeCloseTo(90.157, 3);
    expect(estPocket(layer(isl([30, 30, 70, 70], 160)), tool, st)).toBeCloseTo(81.257, 3);
  });

  test("CW winding prices the same forms", () => {
    expect(estPocket(layer(isl([30, 46, 70, 54], 96), [], 3, true), tool, st)).toBeCloseTo(
      97.24,
      3,
    );
    expect(estPocket(layer(isl([46, 46, 54, 54], 32), [], 3, true), tool, st)).toBeCloseTo(
      71.107,
      3,
    );
  });

  test("bogus island perim proves neither rect nor circle: disc stands", () => {
    // Base = pin (perim 30 on 8x8: rect 32, circle 25.133).
    expect(estPocket(layer(isl(OFF, 30)), tool, st)).toBeCloseTo(89.76, 3);
  });

  test("circle island unchanged (disc is exact)", () => {
    expect(estPocket(layer(isl(OFF)), tool, st)).toBeCloseTo(89.436, 3);
    expect(estPocket(layer(isl([46, 46, 54, 54])), tool, st)).toBeCloseTo(70.65, 3);
  });

  test("rect proof tolerance: perim 32.05 proves the rect, 32.2 does not", () => {
    // Base 89.896 / 89.906 (disc both).
    expect(estPocket(layer(isl(OFF, 32.05)), tool, st)).toBeCloseTo(95.353, 3);
    expect(estPocket(layer(isl(OFF, 32.2)), tool, st)).toBeCloseTo(89.906, 3);
  });

  test("rect outer + rect island unchanged (classifyRect already exact)", () => {
    const rectOuter: PlanInputLayer = {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 4800,
        perimeter_mm: 280,
        min_width_mm: 5,
        depth_mm: 3,
        corner_angles_deg: [90, 90, 90, 90],
        bbox_mm: [10, 20, 90, 80],
        shrink: 8,
        loop_count: 1,
        notches: [],
        island_count: 1,
        islands: [isl([46, 46, 54, 54], 32)],
        start_mm: [10, 20],
        winding_ccw: true,
      } as PlanInputLayer["est"],
    };
    expect(estPocket(rectOuter, tool, st)).toBeCloseTo(78.592, 3);
  });

  test("degenerate records: branch refuses, MRR fallback unchanged in kind", () => {
    const nanIsl = layer({
      perim_mm: 32,
      bbox_mm: [Number.NaN, 46, 68, 54] as B,
      start_mm: [68, 50] as [number, number],
      outward_mm: [1, 0] as [number, number],
    });
    expect(estPocket(nanIsl, tool, st)).toBeCloseTo(74.538, 3);
    expect(estPocket(layer(isl(OFF, 1e9)), tool, st)).toBeCloseTo(74.538, 3); // stacked measured
    expect(estPocket(layer(isl(OFF, -32)), tool, st)).toBeCloseTo(74.538, 3);
  });
});

// Generator-level hostile (§0 first-hand): the offset and long
// rect islands fly clipped by the exact keep zone — offset
// 1928 moves / 94.880 nominal, long 1494 moves / 96.813 (two
// runs per ring where the disc priced empty). Base est
// 89.893 / 55.703 under-prices both.
const SCRATCH = join(
  process.env.HOME!,
  "workspace/tmp-scratch/v426rectislandkeepzone-fix",
);
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
function nominal(moves: Move[]): number {
  let feed = 0;
  let plunge = 0;
  let rapid = 0;
  let prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      if (m.t === "arc") {
        const cx = prev.x + (m.i ?? 0);
        const cy = prev.y + (m.j ?? 0);
        const r = Math.hypot(m.i ?? 0, m.j ?? 0);
        const a0 = Math.atan2(prev.y - cy, prev.x - cx);
        const a1 = Math.atan2(m.y - cy, m.x - cx);
        let sweep = m.cw ? a0 - a1 : a1 - a0;
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
        feed += Math.hypot(r * sweep, m.z - prev.z);
      } else {
        const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
        if (m.t === "rapid") rapid += d;
        else if (m.z < prev.z && m.x === prev.x && m.y === prev.y) plunge += d;
        else feed += d;
      }
    }
    prev = m;
  }
  return feed / 30 + plunge / 10 + rapid / 50;
}

describe("generator hostile: rect island clips by its exact keep zone", () => {
  test("flown offset 94.880 + long 96.813, est prices the clipped sets", () => {
    const dir = mkdtempSync(join(SCRATCH, "keepzone-"));
    DIRS.push(dir);
    const circle = (layerName: string, cx: number, cy: number, r: number) =>
      `  0\nCIRCLE\n  8\n${layerName}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
    const rect = (layerName: string, x0: number, y0: number, x1: number, y1: number) =>
      `  0\nLWPOLYLINE\n  8\n${layerName}\n 90\n4\n 70\n1\n` +
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ]
        .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`)
        .join("");
    const ents =
      circle("POCKET_D3.00", 50, 50, 40) +
      rect("POCKET_D3.00", 60, 46, 68, 54) +
      circle("LONG_D3.00", 50, 50, 40) +
      rect("LONG_D3.00", 30, 46, 70, 54);
    writeFileSync(
      join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`,
    );
    const mkLayer = (layerName: string) => ({
      layer: layerName,
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      floor_z: 0,
      est: { perimeter_mm: 251.327, depth_mm: 3, loop_count: 1 },
    });
    writeFileSync(
      join(dir, "job.json"),
      JSON.stringify(
        {
          job_version: 3,
          job_id: "rectkeepzone",
          config_snapshot: {},
          z_top: 3.0,
          parts: [{ name: "P01", height_mm: 3, z_top: 3, top_z: 3 }],
          material: null,
          suggested_material: { x: 200, y: 200, thickness: 3 },
          layers: [mkLayer("POCKET_D3.00"), mkLayer("LONG_D3.00")],
          tool_plan: {
            chosen: "A",
            plans: [
              {
                id: "A",
                tools: [
                  {
                    id: "EM6.35",
                    kind: "endmill",
                    dia_mm: 6.35,
                    feed_mm_s: 30,
                    plunge_mm_s: 10,
                    spindle_rpm: 20000,
                    stepdown_mm: 3.0,
                    stepover_mm: 2.54,
                  },
                ],
                layers: [
                  {
                    operation: "pocket",
                    kind: "rough",
                    layer: "POCKET_D3.00",
                    tool_id: "EM6.35",
                    allowance_mm: 0,
                    tabs: null,
                  },
                  {
                    operation: "pocket",
                    kind: "rough",
                    layer: "LONG_D3.00",
                    tool_id: "EM6.35",
                    allowance_mm: 0,
                    tabs: null,
                  },
                ],
              },
            ],
          },
          cut_order: ["drill", "pocket", "profile"],
        },
        null,
        2,
      ),
    );
    const env = toolpathsEnvelope(dir) as {
      ok: boolean;
      toolpaths?: {
        operations: { moves: Move[]; skipped: { reason: string }[] }[];
      };
    };
    expect(env.ok).toBe(true);
    const ops = env.toolpaths!.operations;
    expect(ops.map((o) => o.moves.length)).toEqual([1928, 1494]);
    expect(ops.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(ops[0]!.moves)).toBeCloseTo(94.88, 3);
    expect(nominal(ops[1]!.moves)).toBeCloseTo(96.813, 3);
    expect(estPocket(layer(isl(OFF, 32)), tool, st)).toBeCloseTo(95.35, 3);
    expect(estPocket(layer(isl([30, 46, 70, 54], 96)), tool, st)).toBeCloseTo(97.24, 3);
  });
});
