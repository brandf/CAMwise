// estPocketIsland island start outside the child outline
// (squarechildring §4.2 / edgevanishringlen §4.3,
// v426childwallband): the generator's nesting depth counts
// loops containing the island loop's FIRST point, so an
// island whose start_mm sits outside (or on) the child
// outline is not the child's island — it becomes its own
// outer loop, skipped tool_too_large at this size, and the
// child rings fly unclipped with no island contour. Bbox
// hosting priced clipped runs + contour instead.
//
// Measured §0 (probes ~/workspace/tmp-scratch/
// v426childwallband/probe2.ts, outer R40 at (50,50), square
// children 50x50, island R3, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, depth 3; flownHost = outer
// alone 69.390 + child+island flown):
//   hexagon isl(66,66) start(69,66): base 112.163, flown
//     97.762 (child+isl 28.371 = hexagon alone, 64 moves,
//     island loop skipped tool_too_large).
//   octagon cut-15 isl(66,66) start on the slant edge:
//     base 113.299, flown 98.521 (29.131 = octagon alone).
//   diamond isl(62,62): base 110.784, flown 87.562.
//   rotated hexagon isl(71,71) / isl(72,50) start on the
//     right edge: base 102.170 / 112.121, flown 97.762.
//   octagon cut-5 isl(71,71), rounded r10 isl(71,71),
//     rounded r5 isl(72,72) start on the corner arc: base
//     110.827 / 110.399 / 113.289, flown 90.850 / 90.317 /
//     81.475 (residual over-price is the linear ring-length
//     regime, edgevanishringlen territory).
//   rect island 62..70 start(70,66) vs hexagon: base
//     112.536, flown 97.762, island loop skipped.
// The disc crossing the outline is not the condition:
// hexagon isl(65,67) and octagon isl(65,66) discs cross a
// slant edge but their starts sit inside — the generator
// assigns the island, rings clip (787 / 816 moves, no
// skip), est already close. Those forms, centre/near
// forms, rect/circular children (circular straddle is
// v426islanddiscassign's host-outer model), absent
// collapse, bogus shrink, and a child start that proves
// no orientation are bound pins, byte-identical.
// Census: single-island child forms stored/hand-record
// only; no child_outers in the five stored jobs, five-job
// delta zero (battery §3).
//
// Run: bun test lib/pipeline/est_pocket_island_child_wall_band.test.ts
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
const isl = (cx: number, cy: number) => ({
  perim_mm: 18.85,
  bbox_mm: [cx - 3, cy - 3, cx + 3, cy + 3] as B,
  start_mm: [cx + 3, cy] as [number, number],
  outward_mm: [1, 0] as [number, number],
});
const SQ: B = [25, 25, 75, 75];
const sqhex = {
  bbox_mm: SQ, perimeter_mm: 167.703, shrink: 7.016,
  start_mm: [75, 50] as [number, number], collapse_mm: 23.213,
};
const sqhexrot = { ...sqhex, start_mm: [50, 75] as [number, number] };
const oct15 = {
  bbox_mm: SQ, perimeter_mm: 164.853, shrink: 6.627,
  start_mm: [75, 40] as [number, number], collapse_mm: 24.749,
};
const oct5 = {
  bbox_mm: SQ, perimeter_mm: 188.284, shrink: 6.627,
  start_mm: [75, 30] as [number, number], collapse_mm: 25.001,
};
const diamond = {
  bbox_mm: SQ, perimeter_mm: 141.421, shrink: 8,
  start_mm: [75, 50] as [number, number], collapse_mm: 17.678,
};
const rounded10 = {
  bbox_mm: SQ, perimeter_mm: 182.832, shrink: 6.283,
  start_mm: [75, 50] as [number, number], collapse_mm: 25.001,
};
const rounded5 = { ...rounded10, perimeter_mm: 191.416 };
const circ = {
  bbox_mm: SQ, perimeter_mm: 157.08, shrink: 6.283,
  start_mm: [75, 50] as [number, number], collapse_mm: 25.001,
};
const rectsq = {
  bbox_mm: SQ, perimeter_mm: 200, shrink: 8,
  start_mm: [25, 25] as [number, number], collapse_mm: 25.026,
};

function layer(island: object, children: object[] = [], depth = 3): PlanInputLayer {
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

describe("estPocketIsland: island start outside the child outline", () => {
  test("hexagon wall-band island drops: child rings unclipped, no contour", () => {
    // Base 112.163 / 102.128 / 111.705; flownHost 97.762.
    expect(estPocket(layer(isl(66, 66), [sqhex]), tool, st)).toBeCloseTo(98.252, 3);
    expect(estPocket(layer(isl(71, 71), [sqhex]), tool, st)).toBeCloseTo(98.252, 3);
    // Start exactly on the vertex (75,50) counts outside.
    expect(estPocket(layer(isl(72, 50), [sqhex]), tool, st)).toBeCloseTo(98.252, 3);
  });

  test("rotated hexagon: orientation from the child start vertex", () => {
    // Base 102.170 / 112.121; flownHost 97.762.
    expect(estPocket(layer(isl(71, 71), [sqhexrot]), tool, st)).toBeCloseTo(98.278, 3);
    expect(estPocket(layer(isl(72, 50), [sqhexrot]), tool, st)).toBeCloseTo(98.278, 3);
    // Same island start inside the rotated outline: assigned.
    expect(estPocket(layer(isl(66, 66), [sqhexrot]), tool, st)).toBeCloseTo(112.13, 3);
  });

  test("octagon wall-band island drops (cut-15 start on slant, cut-5 corner)", () => {
    // Base 113.299 / 110.827; flownHost 98.521 / 90.850.
    expect(estPocket(layer(isl(66, 66), [oct15]), tool, st)).toBeCloseTo(99.082, 3);
    expect(estPocket(layer(isl(71, 71), [oct15]), tool, st)).toBeCloseTo(99.082, 3);
    expect(estPocket(layer(isl(71, 71), [oct5]), tool, st)).toBeCloseTo(106.896, 3);
  });

  test("diamond wall-band island drops", () => {
    // Base 110.784; flownHost 87.562.
    expect(estPocket(layer(isl(62, 62), [diamond]), tool, st)).toBeCloseTo(87.999, 3);
  });

  test("rounded square corner-arc island drops", () => {
    // Base 110.399 / 113.289; flownHost 90.317 / 81.475.
    expect(estPocket(layer(isl(71, 71), [rounded10]), tool, st)).toBeCloseTo(106.485, 3);
    expect(estPocket(layer(isl(72, 72), [rounded5]), tool, st)).toBeCloseTo(109.347, 3);
  });

  test("rect island start outside the hexagon drops", () => {
    const rectIsl = {
      perim_mm: 32, bbox_mm: [62, 62, 70, 70] as B,
      start_mm: [70, 66] as [number, number], outward_mm: [1, 0] as [number, number],
    };
    // Base 112.536; flownHost 97.762.
    expect(estPocket(layer(rectIsl, [sqhex]), tool, st)).toBeCloseTo(98.252, 3);
    const rectIn = { ...rectIsl, bbox_mm: [60, 60, 68, 68] as B, start_mm: [68, 64] as [number, number] };
    expect(estPocket(layer(rectIn, [sqhex]), tool, st)).toBeCloseTo(116.056, 3) /* stale HEAD control */;
  });

  test("allowance and depth forms", () => {
    // Base 109.296 / 327.391 / 330.799.
    expect(estPocket(layer(isl(66, 66), [sqhex]), tool, st, null, 0.5)).toBeCloseTo(95.525, 3);
    expect(estPocket(layer(isl(66, 66), [sqhex], 8), tool, st)).toBeCloseTo(272.667, 3);
    expect(estPocket(layer(isl(66, 66), [oct15], 8), tool, st)).toBeCloseTo(275.369, 3);
  });

  test("disc crossing with start inside still assigns (bound pins)", () => {
    expect(estPocket(layer(isl(65, 67), [sqhex]), tool, st)).toBeCloseTo(112.203, 3);
    expect(estPocket(layer(isl(65, 66), [oct15]), tool, st)).toBeCloseTo(113.041, 3);
    expect(estPocket(layer(isl(59, 62), [diamond]), tool, st)).toBeCloseTo(112.527, 3);
    expect(estPocket(layer(isl(66, 66), [rounded10]), tool, st)).toBeCloseTo(118.689, 3);
  });

  test("centre and near forms unchanged", () => {
    expect(estPocket(layer(isl(50, 50), [sqhex]), tool, st)).toBeCloseTo(100.737, 3);
    expect(estPocket(layer(isl(64, 64), [sqhex]), tool, st)).toBeCloseTo(114.062, 3);
    expect(estPocket(layer(isl(64, 64), [oct15]), tool, st)).toBeCloseTo(115.168, 3);
  });

  test("rect and circular children keep their models (bound pins)", () => {
    expect(estPocket(layer(isl(71, 71), [rectsq]), tool, st)).toBeCloseTo(124.010, 3) /* stale HEAD control */;
    // Circular straddle: discassign host-outer + clip stands.
    expect(estPocket(layer(isl(67, 67), [circ]), tool, st)).toBeCloseTo(139.468, 3);
    // Perim 157.14 (circular record off its proof band, or a
    // rounded square with r within 1 of the half-width):
    // indistinguishable, bbox bound pin stands.
    expect(
      estPocket(layer(isl(71, 71), [{ ...circ, perimeter_mm: 157.14 }]), tool, st),
    ).toBeCloseTo(101.835, 3);
  });

  test("unproven family records keep bbox hosting (bound pins)", () => {
    const noCollapse = {
      bbox_mm: SQ, perimeter_mm: 167.703, shrink: 7.016,
      start_mm: [75, 50] as [number, number],
    };
    expect(estPocket(layer(isl(66, 66), [noCollapse]), tool, st)).toBeCloseTo(112.382, 3);
    expect(
      estPocket(layer(isl(66, 66), [{ ...sqhex, shrink: 6.283 }]), tool, st),
    ).toBeCloseTo(114.366, 3);
    // Child start at a flat-edge midpoint proves no orientation.
    expect(
      estPocket(
        layer(isl(66, 66), [{ ...sqhex, start_mm: [65, 75] as [number, number] }]),
        tool,
        st,
      ),
    ).toBeCloseTo(111.954, 3);
  });

  test("hostile records: MRR fallback unchanged in kind", () => {
    expect(
      estPocket(layer(isl(66, 66), [{ ...sqhex, perimeter_mm: Number.NaN }]), tool, st),
    ).toBeCloseTo(75.398, 3);
    expect(
      estPocket(layer(isl(66, 66), [{ ...sqhex, perimeter_mm: 1e9 }]), tool, st),
    ).toBeCloseTo(75.398, 3);
    expect(
      estPocket(
        layer(isl(66, 66), [{ ...sqhex, bbox_mm: [75, 75, 25, 25] as B }]),
        tool,
        st,
      ),
    ).toBeCloseTo(75.398, 3);
  });

  test("cross-shift determinism: translated form prices identically", () => {
    const shifted = layer(
      {
        perim_mm: 18.85, bbox_mm: [1063, 1063, 1069, 1069] as B,
        start_mm: [1069, 1066] as [number, number], outward_mm: [1, 0] as [number, number],
      },
      [{
        bbox_mm: [1025, 1025, 1075, 1075] as B, perimeter_mm: 167.703, shrink: 7.016,
        start_mm: [1075, 1050] as [number, number], collapse_mm: 23.213,
      }],
    );
    (shifted.est as { bbox_mm: B }).bbox_mm = [1010, 1010, 1090, 1090];
    (shifted.est as { start_mm: [number, number] }).start_mm = [1090, 1050];
    const roundTripped = JSON.parse(JSON.stringify(shifted)) as PlanInputLayer;
    expect(estPocket(roundTripped, tool, st)).toBeCloseTo(98.252, 3);
    expect(estPocket(roundTripped, tool, st)).toBe(
      estPocket(layer(isl(66, 66), [sqhex]), tool, st),
    );
  });
});

// Generator-level hostile (§0 first-hand): hexagon +
// island R3@(66,66) flies the hexagon alone (64 moves,
// 28.371 nominal, island loop skipped tool_too_large);
// island R3@(65,67) — disc crossing, start inside — is
// assigned and clips (787 moves, 43.726, no skip).
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childwallband-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
function nominal(moves: Move[]): number {
  let feed = 0, plunge = 0, rapid = 0, prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      if (m.t === "arc") {
        const cx = prev.x + (m.i ?? 0), cy = prev.y + (m.j ?? 0);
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

describe("generator hostile: island start outside the hexagon", () => {
  test("wall-band island skipped, hexagon flies alone; start-inside island clips", () => {
    const C = "CHILD_D3.00";
    const circle = (cx: number, cy: number, r: number) =>
      `  0\nCIRCLE\n  8\n${C}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
    const hexPts: [number, number][] = [[35, 25], [65, 25], [75, 50], [65, 75], [35, 75], [25, 50]];
    const poly =
      `  0\nLWPOLYLINE\n  8\n${C}\n 90\n6\n 70\n1\n` +
      hexPts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
    const run = (name: string, ents: string) => {
      const dir = mkdtempSync(join(SCRATCH, "j-"));
      DIRS.push(dir);
      writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
      writeFileSync(
        join(dir, "job.json"),
        JSON.stringify({
          job_version: 3, job_id: name, config_snapshot: {}, z_top: 3,
          parts: [{ name: "P01", height_mm: 3, z_top: 3, top_z: 3 }],
          material: null, suggested_material: { x: 200, y: 200, thickness: 3 },
          layers: [{
            layer: C, operation: "pocket", part: "P01", start_depth: 0,
            cut_depth: 3, floor_z: 0,
            est: { perimeter_mm: 251.327, depth_mm: 3, loop_count: 1 },
          }],
          tool_plan: {
            chosen: "A",
            plans: [{
              id: "A",
              tools: [{
                id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
                plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
              }],
              layers: [{
                operation: "pocket", kind: "rough", layer: C,
                tool_id: "EM6.35", allowance_mm: 0, tabs: null,
              }],
            }],
          },
          cut_order: ["drill", "pocket", "profile"],
        }),
      );
      const env = toolpathsEnvelope(dir) as {
        toolpaths: { operations: { moves: Move[]; skipped: { reason: string }[] }[] };
      };
      const op = env.toolpaths.operations[0]!;
      return { moves: op.moves.length, t: nominal(op.moves), skipped: op.skipped };
    };
    const wallBand = run("hex66", poly + circle(66, 66, 3));
    expect(wallBand.moves).toBe(64);
    expect(wallBand.t).toBeCloseTo(28.371, 3);
    expect(wallBand.skipped.map((s) => s.reason)).toEqual(["tool_too_large"]);
    const startInside = run("hex65-67", poly + circle(65, 67, 3));
    expect(startInside.moves).toBe(949); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe island-contour clip segmentation
    expect(startInside.t).toBeCloseTo(42.167, 3); // v428fullpassh2pins: disc-safe clip trims contour
    expect(startInside.skipped).toEqual([]);
  });
});
