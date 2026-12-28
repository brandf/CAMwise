// estPocketIsland assignment disc model: square rect
// island corners reach the half-diagonal, and a straddling
// island's part inside the child clips the child rings
// (islandnotchcircularassign §4.2-4.3,
// v426islanddiscassign).
//
// Two gaps on the assignment model. (1) Island extent: a
// proven-circular child contains the island by centre +
// max bbox half-extent (the disc model), but a square
// RECT island's corners reach the half-diagonal — an 8x8
// rect island at (64,64) against a circular child R25 at
// (50,50) passes the disc test (19.799 + 4 = 23.799 <=
// 25) while its far corner sits at 25.456, outside the
// child circle. Bbox/disc-hosting it on the child leaves
// the OUTER rings unclipped. (2) Straddle clip: an island
// straddling the child wall hosts outer, but the child
// rings priced unclipped though the island part inside
// the child clips them in a stepped form.
//
// Measured §0 (probe
// ~/workspace/tmp-scratch/v426islanddiscassign/, outer R40
// / child R25 concentric at (50,50), EM6.35 feed 30
// plunge 10 stepover 2.54 stepdown 3, depth 3 one level,
// gap 5; generator toolpathsEnvelope flown nominal
// feed/30 + plunge/10 + rapid/50, stepped decomposition
// outer+island layer + child+island layer less the
// double-counted island contour entry):
//   rect corner 8x8@(64,64): base est 115.005, stepped
//     flown ~145.7 (104.068 + 46.539 - ~4.9 contour).
//   circle straddle R3@(67,67): base 109.610 (bbox-hosted
//     on the child; host-outer alone 131.671), stepped
//     flown ~139.0 (103.227 + 39.430 - ~3.65 contour).
//   rect child 25..75, rect island straddling its wall
//     72..80x46..54: base 145.890, stepped flown ~153.6
//     (108.660 + 49.864 - ~4.9).
//   host island R15, child R10@(62,50) straddling the
//     island wall: base 69.232, stepped flown ~64.9
//     (64.063 + 9.529 - ~8.7) — cross-clip can lower the
//     price where child rings vanish into the island.
// Census: the classifier cannot emit these single-island
// forms (a child_outer needs a host island containing the
// child centre; a second island makes the branch refuse)
// — stored/hand records only, five-job delta zero
// (battery §3).
//
// The fix (M2): a proven-circular child (square bbox +
// perimeter pi*w within 0.05) contains by the island's
// shape-true extent — farthest corner for a proven-rect
// island (perimeter 2(w+h)), disc otherwise — and a
// non-host set the island straddles clips its rings by
// the island (contour rides only with the host). No clip
// where the island is wholly inside the set (genuine /
// nested child island), the set wholly inside the island
// (annulus host), or the discs are disjoint (corner
// island); rect sets read the same conditions off the
// bboxes. A child perimeter off pi*w by >0.05 is not
// proven circular and keeps bbox assignment (bound pin);
// a bogus island perimeter proves neither rect nor
// circle and keeps the disc extent (bound pin).
//
// Suite-debt chunk8 adjudication (Dec 20): rect-island forms
// repriced by v426rectislandkeepzone (exact rect keep-zone,
// flown-verified) + v426nonsquarerectchild outline-bbox
// assignment, both landed after this file's cohort pins.
// Headline vs flown: rect corner 147.014 vs ~145.7 (+0.9%,
// pin was -1.5%); rect-child straddle 154.340 vs ~153.6
// (+0.5%). Circle/bogus/disc bound pins byte-identical.
// Residual: allowance-0.5 form 148.872 > plain 147.014
// (non-monotonic allowance sweep 147.014/146.102/144.733/
// 148.872/144.122) — not re-pinned, composition candidate.
//
// Run: bun test lib/pipeline/est_pocket_island_disc_assign.test.ts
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
  start_mm: [b[2], b[1]] as [number, number],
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

const C25 = () => childCirc(50, 50, 25);
const rectCorner = (depth = 3) =>
  layer(isl([60, 60, 68, 68], 32), [C25()], depth);
const circleStraddle = (depth = 3) =>
  layer(isl([64, 64, 70, 70]), [C25()], depth);

describe("estPocketIsland: rect island corners + straddle clip", () => {
  test("square rect island corner-straddling the child circle hosts outer, child rings clip", () => {
    // Base 115.005 (child-hosted, outer unclipped); stepped
    // flown ~145.7. Adding a ring set must not price below
    // the no-child form.
    expect(estPocket(rectCorner(), tool, st)).toBeCloseTo(147.014, 3);
    expect(estPocket(rectCorner(), tool, st)).toBeGreaterThan(
      estPocket(layer(isl([60, 60, 68, 68], 32)), tool, st),
    );
  });

  test("rect corner with allowance 0.5", () => {
    // Base 111.914. Suite-debt chunk O: ringclip keep-zone
    // composition; flown both-sets allowance 0.5 = 152.635
    // (allow-0 150.607, delta +2.028 vs est +1.858).
    expect(estPocket(rectCorner(), tool, st, null, 0.5)).toBeCloseTo(148.872, 3);
  });

  test("rect island wholly inside the child circle still hosts on the child", () => {
    // 8x8@(60,60): far corner 19.799 <= 25. Base = pin.
    expect(estPocket(layer(isl([56, 56, 64, 64], 32), [C25()]), tool, st)).toBeCloseTo(
      118.880,
      3,
    );
  });

  test("rect island corner exactly on the child circle still hosts on the child", () => {
    // Far corner distance 25.000. Base = pin.
    expect(
      estPocket(layer(isl([59.678, 59.678, 67.678, 67.678], 32), [C25()]), tool, st),
    ).toBeCloseTo(116.624, 3);
  });

  test("small rect island in the child bbox corner outside the circle hosts outer", () => {
    // 4x4@(72,72): corner 33.941, discs disjoint, no child
    // clip. Base 101.638.
    expect(estPocket(layer(isl([70, 70, 74, 74], 16), [C25()]), tool, st)).toBeCloseTo(
      133.245,
      3,
    );
  });

  test("circle island straddling the child wall: hosts outer, child rings clip", () => {
    // Base 109.610; host-outer with unclipped child rings
    // 131.671; stepped flown ~139.0.
    expect(estPocket(circleStraddle(), tool, st)).toBeCloseTo(139.468, 3);
  });

  test("circle straddle at depth 8 (3 passes)", () => {
    // Base 318.777.
    expect(estPocket(circleStraddle(8), tool, st)).toBeCloseTo(414.652, 3);
  });

  test("circle straddle with allowance 0.5", () => {
    // Base 106.845.
    expect(estPocket(circleStraddle(), tool, st, null, 0.5)).toBeCloseTo(135.709, 3);
  });

  test("circle island in the child bbox corner outside the circle hosts outer, no child clip", () => {
    // R3@(71,71), discs disjoint. Base 101.815; flown
    // decomposition 137.821 (islandnotchcircularassign §0).
    expect(estPocket(layer(isl([68, 68, 74, 74]), [C25()]), tool, st)).toBeCloseTo(
      138.46,
      3,
    );
  });

  test("rect child: rect island straddling its wall clips the child rings", () => {
    // Base 145.890 (host outer, child rings unclipped);
    // stepped flown ~153.6.
    expect(
      estPocket(layer(isl([72, 46, 80, 54], 32), [childRect([25, 25, 75, 75])]), tool, st),
    ).toBeCloseTo(154.340, 3);
  });

  test("rect child: circle island straddling its wall clips the child rings", () => {
    // Base 138.851.
    expect(
      estPocket(layer(isl([72, 47, 78, 53]), [childRect([25, 25, 75, 75])]), tool, st),
    ).toBeCloseTo(148.731, 3);
  });

  test("host island, child straddling the island wall: child rings clip into the island", () => {
    // Island R15@(50,50), child R10@(62,50). Base 69.232;
    // stepped flown ~64.9.
    expect(
      estPocket(layer(isl([35, 35, 65, 65]), [childCirc(62, 50, 10)]), tool, st),
    ).toBeCloseTo(65.518, 3);
  });

  test("genuine child island inside the circle unchanged", () => {
    expect(estPocket(layer(isl([57, 57, 63, 63]), [C25()]), tool, st)).toBeCloseTo(
      118.78,
      3,
    );
  });

  test("internally tangent child island unchanged", () => {
    expect(estPocket(layer(isl([69, 47, 75, 53]), [C25()]), tool, st)).toBeCloseTo(
      112.235,
      3,
    );
  });

  test("annulus host island larger than its child unchanged (no cross-clip)", () => {
    expect(
      estPocket(layer(isl([25, 25, 75, 75]), [childCirc(50, 50, 10)]), tool, st),
    ).toBeCloseTo(54.351, 3);
  });

  test("nested children: island in the small circle does not clip the big child", () => {
    expect(
      estPocket(layer(isl([52, 47, 58, 53]), [C25(), childCirc(50, 50, 10)]), tool, st),
    ).toBeCloseTo(106.776, 3);
  });

  test("rect child: corner island keeps bbox assignment unchanged", () => {
    // The rect corner is inside the rect loop. Base = pin.
    expect(
      estPocket(layer(isl([68, 68, 74, 74]), [childRect([25, 25, 75, 75])]), tool, st),
    ).toBeCloseTo(123.712, 3);
  });

  test("child perimeter off pi*w outside the proof band: bbox bound pin stands", () => {
    // Perim 157.14 (off 0.06 > 0.05): not proven circular,
    // rect corner keeps bbox hosting. Base = pin.
    expect(
      estPocket(layer(isl([60, 60, 68, 68], 32), [childCirc(50, 50, 25, 157.14)]), tool, st),
    ).toBeCloseTo(116.827, 3);
  });

  test("child perimeter within the proof band still proves the circle", () => {
    // Perim 157.12 (off 0.04 <= 0.05). Base 115.013.
    expect(
      estPocket(layer(isl([60, 60, 68, 68], 32), [childCirc(50, 50, 25, 157.12)]), tool, st),
    ).toBeCloseTo(147.021, 3);
  });

  test("bogus island perimeter proves neither rect nor circle: disc bound pin", () => {
    // Perim 30 on an 8x8 bbox (rect 32, circle 25.133):
    // disc extent hosts on the child as today. Base = pin.
    expect(estPocket(layer(isl([60, 60, 68, 68], 30), [C25()]), tool, st)).toBeCloseTo(
      114.872,
      3,
    );
  });

  test("rect proof tolerance: perim 32.05 proves the rect, 32.2 does not", () => {
    expect(estPocket(layer(isl([60, 60, 68, 68], 32.05), [C25()]), tool, st)).toBeCloseTo(
      147.018,
      3,
    );
    expect(estPocket(layer(isl([60, 60, 68, 68], 32.2), [C25()]), tool, st)).toBeCloseTo(
      115.018,
      3,
    );
  });

  test("no child: rect corner island prices as today", () => {
    expect(estPocket(layer(isl([60, 60, 68, 68], 32)), tool, st)).toBeCloseTo(104.531, 3);
  });

  test("degenerate records: branch refuses, MRR fallback unchanged in kind", () => {
    // NaN island bbox, NaN child bbox, NaN child perimeter,
    // huge / negative island perimeter: all 74.538 on base.
    const nanIsl = layer(
      {
        perim_mm: 18.85,
        bbox_mm: [Number.NaN, 68, 74, 74] as B,
        start_mm: [74, 71] as [number, number],
        outward_mm: [1, 0] as [number, number],
      },
      [C25()],
    );
    expect(estPocket(nanIsl, tool, st)).toBeCloseTo(74.538, 3);
    const nanChild = layer(isl([68, 68, 74, 74]), [
      {
        bbox_mm: [Number.NaN, 25, 75, 75] as B,
        perimeter_mm: 157.08,
        shrink: 6.283,
        start_mm: [75, 50] as [number, number],
        collapse_mm: 25.001,
      },
    ]);
    // NaN child bbox: 75.398 on the stacked tree (also on
    // base 22204d8 — a landed slice moved this degenerate
    // form after the slice's 19d97c2 base read 74.538;
    // measured fresh, branch refusal unchanged in kind).
    expect(estPocket(nanChild, tool, st)).toBeCloseTo(75.398, 3);
    expect(
      estPocket(layer(isl([60, 60, 68, 68], 32), [childCirc(50, 50, 25, Number.NaN)]), tool, st),
    ).toBeCloseTo(75.398, 3); // as nanChild above, measured fresh chunk8
    expect(estPocket(layer(isl([60, 60, 68, 68], 1e9), [C25()]), tool, st)).toBeCloseTo(
      74.538, // measured on stack, as above
      3,
    );
    expect(estPocket(layer(isl([60, 60, 68, 68], -32), [C25()]), tool, st)).toBeCloseTo(
      74.538,
      3,
    );
  });
});

// Generator-level hostile (§0 first-hand): the stepped
// flown sets are outer rings clipped by the rect island
// plus child rings clipped by it, one island contour —
// priced as two layers (outer + island 2364 moves
// 104.068; child + island 1671 moves 46.539; no skips),
// stepped flown ~145.7 less the double-counted contour
// entry. Base est 115.005 under-prices by ~30.
const SCRATCH = join(
  process.env.HOME!,
  "workspace/tmp-scratch/v426islanddiscassign-fix",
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

describe("generator hostile: rect island clips both ring sets", () => {
  test("flown decomposition 104.068 + 45.015, est prices the stepped sets", () => {
    const dir = mkdtempSync(join(SCRATCH, "rectcorner-"));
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
      rect("POCKET_D3.00", 60, 60, 68, 68) +
      circle("CHILD_D3.00", 50, 50, 25) +
      rect("CHILD_D3.00", 60, 60, 68, 68);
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
          job_id: "rectcorner",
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
    expect(ops.map((o) => o.moves.length)).toEqual([2364, 1877]); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe island-contour clip segmentation
    expect(ops.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(ops[0]!.moves)).toBeCloseTo(104.068, 3);
    expect(nominal(ops[1]!.moves)).toBeCloseTo(45.015, 3); // v428fullpassh2pins: disc-safe clip trims contour
    expect(estPocket(rectCorner(), tool, st)).toBeCloseTo(147.014, 3);
  });
});
