// estPocketIsland assigns a parent island in a circular
// child's bbox corner to the child ring set
// (islandnotchattrib §4.3, v426islandnotchcircularassign).
//
// Ring-set assignment is smallest-containing-BBOX. For a
// circular child the bbox corners are outside the circle: a
// single island sitting in a corner (bbox inside the child
// bbox, disc disjoint from the child disc) hosts on the
// child set, so the OUTER rings price unclipped and the
// island contour rides after the child rings. The
// generator's parent rule is point-in-loop
// (pocketGeometry): that island's parent is the outer loop,
// its rings clip into runs, and the child rings fly
// unclipped. Measured §0 (probe
// ~/workspace/tmp-scratch/v426islandnotchcircularassign/,
// outer R40 / child R25 concentric at (50,50), island R3 at
// (71,71) bbox 68..74 inside the child bbox 25..75, centre
// distance 29.698 > 25+3 disjoint, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, depth 3 one level, gap 5):
// base est 101.815 — ADDING the child ring set LOWERS the
// price from the no-child 110.129, because the stolen outer
// clipping outweighs the child rings. Flown decomposition
// (generator toolpathsEnvelope, outer+corner-island layer
// 1764 moves nominal 109.924 + child-alone layer 21 moves
// 27.897, no skips): 137.821. Circle-containment assignment
// prices 138.460 (depth 8: base 284.482, assigned-outer
// 400.665).
//
// Census: the classifier cannot emit this single-island
// form — a child_outer exists only when a host island
// contains the child centre (classify.ts childRecs gate),
// and a second corner island makes island_count 2, which
// the branch refuses (single island only); the host alone
// contains the centre, so it is never corner-disjoint. The
// form is stored/hand-record only; production delta on the
// five jobs is zero (replan pins unchanged, battery §3).
// The guard is containment by the child's CIRCLE where the
// child is proven circular (square bbox + perimeter = pi*w
// within 0.05 — a square rect child's perimeter 4w is far
// outside that band): island centre distance + island disc
// radius (max bbox half-extent, the classify model) <=
// child radius + 0.01 (generator islandKeep tolerance /
// 3dp rounding). Non-circular children and the outer set
// keep bbox containment exactly as today, so rect-child
// corner islands and every unchanged form price
// byte-identical. A circular child whose recorded perimeter
// misses pi*w by more than the band is not proven circular
// and keeps bbox assignment (bound pin below).
//
// Run: bun test lib/pipeline/est_pocket_island_circular_assign.test.ts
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
const childCirc = (cx: number, cy: number, r: number, perim?: number) => ({
  bbox_mm: [cx - r, cy - r, cx + r, cy + r] as B,
  perimeter_mm: perim ?? Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [cx + r, cy] as [number, number],
  collapse_mm: r + 0.001,
});
const childRect = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 2 * (b[2] - b[0] + (b[3] - b[1])),
  shrink: 8,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});

// Outer R40 at (50,50), circular outer (corner_angles []).
function layer(
  island: ReturnType<typeof isl>,
  children: object[] = [],
  depth = 3,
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
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    } as PlanInputLayer["est"],
  };
}

const corner = (depth = 3) =>
  layer(isl([68, 68, 74, 74]), [childCirc(50, 50, 25)], depth);

describe("estPocketIsland: circular child contains by circle, not bbox", () => {
  test("corner island hosts on the outer set: outer rings clip", () => {
    // Base 101.815 (child-hosted, outer unclipped); flown
    // decomposition 137.821. Adding a ring set must not
    // lower the price below the no-child form.
    expect(estPocket(corner(), tool, st)).toBeCloseTo(138.46, 3);
    expect(estPocket(corner(), tool, st)).toBeGreaterThan(
      estPocket(layer(isl([68, 68, 74, 74])), tool, st),
    );
  });

  test("corner island at depth 8 (3 passes)", () => {
    // Base 284.482.
    expect(estPocket(corner(8), tool, st)).toBeCloseTo(400.665, 3);
  });

  test("corner island with allowance 0.5", () => {
    // Base 99.317; wallOff 3.675 moves every ring.
    expect(estPocket(corner(), tool, st, null, 0.5)).toBeCloseTo(134.372, 3);
  });

  test("straddling island (disc crosses the child wall) hosts outer", () => {
    // Island R3 at (67,67): centre distance 24.042, disc
    // reaches 27.042 > R25 — not contained by the circle.
    // Base bbox-hosts it on the child: 109.610.
    const L = layer(isl([64, 64, 70, 70]), [childCirc(50, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(139.468, 3); // islanddiscassign straddle clip, measured on stack (was 131.671);
  });

  test("rect island in the circular child's corner hosts outer", () => {
    // Island bbox 66..74 x 68..74 (perim 24): disc radius
    // max half-extent 4, centre (70,71) distance 29.732.
    // Base 102.158.
    const L = layer(isl([66, 68, 74, 74], 24), [childCirc(50, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(137.981, 3);
  });

  test("two circular children: corner island hosts outer, not the big child", () => {
    // Base 107.355 (big-child-hosted).
    const L = layer(isl([68, 68, 74, 74]), [
      childCirc(50, 50, 25),
      childCirc(50, 50, 10),
    ]);
    expect(estPocket(L, tool, st)).toBeCloseTo(143.521, 3);
  });

  test("genuine child island inside the circle still hosts on the child", () => {
    // Island R3 at (60,60): 14.142+3 <= 25. Base = pin.
    const L = layer(isl([57, 57, 63, 63]), [childCirc(50, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(118.78, 3);
  });

  test("internally tangent child island still hosts on the child", () => {
    // Island R3 at (72,50): 22+3 = 25 exactly. Base = pin.
    const L = layer(isl([69, 47, 75, 53]), [childCirc(50, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(112.235, 3);
  });

  test("two children: island inside the small circle hosts on the small set", () => {
    // Island R3 at (55,50): 5+3 <= 10 <= 25, smallest wins.
    // Base = pin.
    const L = layer(isl([52, 47, 58, 53]), [
      childCirc(50, 50, 25),
      childCirc(50, 50, 10),
    ]);
    expect(estPocket(L, tool, st)).toBeCloseTo(106.776, 3);
  });

  test("host island larger than its child hosts outer as today", () => {
    // Annulus form: island R25, child R10 concentric.
    // Base = pin.
    const L = layer(isl([25, 25, 75, 75]), [childCirc(50, 50, 10)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(54.351, 3);
  });

  test("rect child: corner island keeps bbox assignment as today", () => {
    // Square rect child 25..75 (perim 200, shrink 8): the
    // corner is inside the rect loop, bbox containment is
    // the true containment. Base = pin.
    const L = layer(isl([68, 68, 74, 74]), [childRect([25, 25, 75, 75])]);
    expect(estPocket(L, tool, st)).toBeCloseTo(109.071, 3);
  });

  test("square child with rect perimeter is not proven circular", () => {
    // Same bbox as the circular child but perim 200 (the
    // rect value) with circular shrink: inconsistent
    // record, bbox assignment stands. Base = pin.
    const L = layer(isl([68, 68, 74, 74]), [childCirc(50, 50, 25, 200)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(116.122, 3);
  });

  test("circular perimeter within the proof band still proves the circle", () => {
    // Perim 157.12 vs pi*50 = 157.080 (off 0.04 <= 0.05):
    // hand-rounded circular record, circle containment.
    // Base 101.829.
    const L = layer(isl([68, 68, 74, 74]), [childCirc(50, 50, 25, 157.12)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(138.474, 3);
  });

  test("circular perimeter outside the proof band: bbox bound pin", () => {
    // Perim 157.14 (off 0.06 > 0.05): not proven circular,
    // bbox assignment stands — the bound is the corner
    // form's under-price on such a record. Base = pin.
    const L = layer(isl([68, 68, 74, 74]), [childCirc(50, 50, 25, 157.14)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(101.835, 3);
  });

  test("no child: corner island prices as today", () => {
    expect(estPocket(layer(isl([68, 68, 74, 74])), tool, st)).toBeCloseTo(
      110.129,
      3,
    );
  });

  test("island outside the outer bbox but inside a protruding child", () => {
    // Hand record: child R25 at (80,50) protrudes past the
    // outer bbox; island R3 at (95,50) is circle-contained
    // by the child (15+3 <= 25) and hosts there. Base = pin.
    const L = layer(isl([92, 47, 98, 53]), [childCirc(80, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(119.162, 3);
  });

  test("degenerate island bbox: branch refuses, MRR fallback as today", () => {
    const L = layer(
      {
        perim_mm: 18.85,
        bbox_mm: [Number.NaN, 68, 74, 74] as B,
        start_mm: [74, 71] as [number, number],
        outward_mm: [1, 0] as [number, number],
      },
      [childCirc(50, 50, 25)],
    );
    expect(estPocket(L, tool, st)).toBeCloseTo(74.538, 3);
  });
});

// Generator-level hostile (§0 first-hand): the flown ring
// sets are outer rings clipped by the corner island plus
// unclipped child rings — priced as two layers (outer +
// island; child alone), 1764 + 21 moves, no skips, flown
// nominal 109.924 + 27.897 = 137.821 s. The base est
// 101.815 under-prices the flown sets by 36.006.
const SCRATCH = join(
  process.env.HOME!,
  "workspace/tmp-scratch/v426islandnotchcircularassign-fix",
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

describe("generator hostile: corner island clips the outer rings", () => {
  test("flown decomposition 137.822, est prices the flown sets", () => {
    // Batch4 fullpass repin (clipringclosingarc): clipRing arc
    // sampling at the clip step subdivides the island-clipped
    // rings — 1764 -> 1874 moves (+110 feed, arcs/rapids
    // same), feed 3081.480 -> 3081.496 mm, flown nominal
    // 137.821 -> 137.822. Segmentation only; est unchanged.
    const dir = mkdtempSync(join(SCRATCH, "corner-"));
    DIRS.push(dir);
    const circle = (layerName: string, cx: number, cy: number, r: number) =>
      `  0\nCIRCLE\n  8\n${layerName}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
    const ents =
      circle("POCKET_D3.00", 50, 50, 40) +
      circle("POCKET_D3.00", 71, 71, 3) +
      circle("CHILD_D3.00", 50, 50, 25);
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
          job_id: "corner",
          config_snapshot: {},
          z_top: 3.0,
          parts: [{ name: "P01", height_mm: 3, z_top: 3, top_z: 3 }],
          material: null,
          suggested_material: { x: 200, y: 200, thickness: 3 },
          layers: [mkLayer("POCKET_D3.00"), mkLayer("CHILD_D3.00")],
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
                    layer: "CHILD_D3.00",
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
    expect(ops.map((o) => o.moves.length)).toEqual([1874, 21]);
    expect(ops.map((o) => o.skipped)).toEqual([[], []]);
    const flown = ops.reduce((s, o) => s + nominal(o.moves), 0);
    expect(flown).toBeCloseTo(137.822, 3);
    expect(estPocket(corner(), tool, st)).toBeCloseTo(138.46, 3);
  });
});
