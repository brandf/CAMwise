// estPocketIsland hexagon / non-square rounded-rect child
// ring formation stops at the first edge-vanish offset,
// not at collapse (v426hexnonsqvanish,
// edgevanishringlen §4.2).
//
// The linear ring length perim - shrink*dK is exact only
// while every edge survives the offset. Past the first
// edge-vanish distance the generator flies NO deeper
// ring: offsetLoop rejects the topology-changed offset
// and pocketRings breaks. The collapse cap alone priced
// those rings at linear length. Census (probe
// ~/workspace/tmp-scratch/v426hexnonsqvanish/, outer R40
// at (50,50), island R3, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, depth 3; flown host = outer
// alone 69.390 + child+island generator envelope):
// rounded rect 60x50 r10 centre base 116.509 vs flown
// 96.660 (rings stop at dK 8.255, vanish = corner r 10,
// collapse 25); r5 119.370 vs 86.631; r2 121.087 vs
// 69.390 (no ring fits, loop skipped whole incl. island
// contour); hexagon 50x50 a5 centre 95.598 vs 88.824
// (vanish 10.403, collapse 19.522); hexagon a1 93.279
// vs 69.390 (vanish 2.346 inside wallOff, whole-loop
// skip); rotated hexagon 60x30 centre 94.572 vs 89.660
// (vanish 9.607); hexagon a15 vanish 22.157 is past the
// last EM6.35 ring (centre unchanged) but inside the
// EM3.175/EM1.59 near-top ring sets.
// Candidate: non-square rounded rect (shrink 2*pi,
// collapse = min half extent) caps at the corner radius
// r = (2(cw+ch)-perim)/(8-2*pi); hexagon (flat-edge
// half length a solved from perim, predicted shrink and
// collapse verified) caps at d_v = (m*collapse-perim)/
// (m-shrink) with terminal-diamond slope
// m = 4*(hh/(hw-a) + (hw-a)/hh). Centre errors after:
// -1.09..+0.79 on the rounded-rect sweep, +0.58 hexagon
// a5. Square rounded/octagon (edgevanishringlen's gate),
// stadium, ellipse-like, chamfered rect, wide hexagon
// (segment collapse first), diamond/rect/circle,
// absent/hostile collapse stay byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_island_hex_nonsq_vanish.test.ts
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
const rec = (
  perimeter_mm: number,
  shrink: number,
  collapse_mm: number,
  start_mm: [number, number] = [75, 50],
  bbox_mm: B = SQ,
) => ({ bbox_mm, perimeter_mm, shrink, start_mm, collapse_mm });

const rr10 = rec(202.832, 6.283, 25.001, [80, 50], [20, 25, 80, 75]);
const rr5 = rec(211.416, 6.283, 25.001, [80, 50], [20, 25, 80, 75]);
const rr15 = rec(194.248, 6.283, 25.001, [80, 50], [20, 25, 80, 75]);
const rr2 = rec(216.566, 6.283, 25.001, [80, 50], [20, 25, 80, 75]);
const rrTall10 = rec(202.832, 6.283, 25.001, [75, 50], [25, 20, 75, 80]);
const rr80x40r10 = rec(222.832, 6.283, 20.001, [90, 50], [10, 30, 90, 70]);
const hex5 = rec(148.062, 7.045, 19.522, [55, 75]);
const hex10 = rec(156.619, 6.93, 21.438, [60, 75]);
const hex15 = rec(167.703, 7.016, 23.213, [65, 75]);
const hex1 = rec(142.622, 7.25, 18.035, [51, 75]);
const hex40x80 = rec(204.924, 7.246, 19.403, [60, 90], [30, 10, 70, 90]);
const rotHex = rec(153.693, 7.246, 14.553, [80, 57.5], [20, 35, 80, 65]);

function layer(
  island: object,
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
const est = (child: object, x = 50, y = 50, dia = 6.35, depth = 3) =>
  estPocket(layer(isl(x, y), [child], depth), makeEndmill(dia, st), st);

describe("estPocketIsland: hexagon / non-square rounded child rings stop at edge vanish", () => {
  test("non-square rounded rect centre forms (base -> pin, flown host)", () => {
    expect(est(rr10)).toBeCloseTo(97.284, 3); // 116.509, flown 96.660
    expect(est(rr5)).toBeCloseTo(87.192, 3); // 119.370, flown 86.631
    expect(est(rr15)).toBeCloseTo(104.103, 3); // 113.648, flown 103.404
    expect(est(rrTall10)).toBeCloseTo(97.084, 3); // 112.028, flown 96.679
    expect(est(rr80x40r10)).toBeCloseTo(98.513, 3); // 116.327, flown 99.446
  });

  test("rounded r2: vanish inside wall offset, loop skipped whole", () => {
    expect(est(rr2)).toBeCloseTo(69.592, 3); // base 121.087, flown 69.390
    expect(est(rr2, 50, 68)).toBeCloseTo(69.592, 3);
  });

  test("hexagon centre forms (base -> pin, flown host)", () => {
    expect(est(hex5)).toBeCloseTo(89.408, 3); // 95.598, flown 88.824
    expect(est(hex10)).toBeCloseTo(97.142, 3); // 98.159, flown 100.195
    expect(est(hex40x80)).toBeCloseTo(100.922, 3); // 104.580, flown 100.866
    expect(est(rotHex)).toBeCloseTo(90.086, 3); // 94.572, flown 89.660
  });

  test("hexagon a1: vanish inside wall offset, loop skipped whole", () => {
    expect(est(hex1)).toBeCloseTo(69.592, 3); // base 93.279, flown 69.390
  });

  test("hexagon a15: vanish past last EM6.35 ring, inside smaller tools", () => {
    expect(est(hex15)).toBeCloseTo(100.868, 3); // unchanged at EM6.35
    expect(est(hex15, 50, 68, 3.175)).toBeCloseTo(821.053, 3); // base 821.902
    expect(est(hex15, 50, 68, 1.59)).toBeCloseTo(6253.221, 3); // base 6262.131
  });

  test("near-top forms drop the vanished rings", () => {
    // Disc classify still prices the surviving runs.
    expect(est(rr10, 50, 68)).toBeCloseTo(101.871, 3); // base 134.171
    expect(est(rr10, 64, 64)).toBeCloseTo(106.131, 3); // base 138.757
    expect(est(hex5, 50, 68)).toBeCloseTo(97.531, 3); // base 110.022
    expect(est(rotHex, 68, 50)).toBeCloseTo(95.78, 3); // base 110.709
  });

  test("allowance and depth forms", () => {
    expect(
      estPocket(layer(isl(50, 50), [rr10]), tool, st, null, 0.5),
    ).toBeCloseTo(95.379, 3); // base 112.206
    expect(est(rr10, 50, 50, 6.35, 8)).toBeCloseTo(268.139, 3); // base 325.815
    expect(
      estPocket(layer(isl(50, 50), [hex5]), tool, st, null, 0.5),
    ).toBeCloseTo(87.457, 3); // base 92.640
    expect(est(hex5, 50, 50, 6.35, 8)).toBeCloseTo(248.325, 3); // base 266.895
  });

  test("rect island form", () => {
    const rectIsl = {
      perim_mm: 32,
      bbox_mm: [60, 60, 68, 68] as B,
      start_mm: [68, 64] as [number, number],
      outward_mm: [1, 0] as [number, number],
    };
    expect(estPocket(layer(rectIsl, [rr10]), tool, st)).toBeCloseTo(
      105.158,
      3,
    ); // base 137.278
  });

  test("bound forms byte-identical", () => {
    // Square rounded rect: edgevanishringlen's gate, not this one.
    expect(est(rec(182.832, 6.283, 25.001))).toBeCloseTo(106.695, 3);
    // Stadium (r = min half extent): vanish = collapse.
    expect(est(rec(177.08, 6.283, 25.001, [80, 50], [20, 25, 80, 75]))).toBeCloseTo(107.925, 3);
    // Ellipse-like: inferred r overshoots the min half extent.
    expect(est(rec(173.4, 6.283, 25.001, [80, 50], [20, 25, 80, 75]))).toBeCloseTo(106.698, 3);
    // Chamfered rect: shrink proof fails (its own residual).
    expect(est(rec(196.569, 6.627, 25.001, [80, 40], [20, 25, 80, 75]))).toBeCloseTo(113.045, 3);
    // Wide hexagon: terminal segment collapse comes first.
    expect(est(rec(144.853, 7.314, 15.001, [65, 65], [20, 35, 80, 65]))).toBeCloseTo(92.756, 3);
    // Diamond / circle / rect: vanish = collapse.
    expect(est(rec(141.421, 8, 17.678))).toBeCloseTo(91.309, 3);
    expect(est(rec(157.08, 6.283, 25.001))).toBeCloseTo(99.828, 3);
    expect(est(rec(220, 8, 25.001, [20, 25], [20, 25, 80, 75]))).toBeCloseTo(115.911, 3);
    // Absent collapse: no stored-field proof, bound stands.
    expect(
      est({
        bbox_mm: [20, 25, 80, 75] as B,
        perimeter_mm: 202.832,
        shrink: 6.283,
        start_mm: [80, 50] as [number, number],
      }),
    ).toBeCloseTo(116.509, 3);
    expect(
      est({
        bbox_mm: SQ,
        perimeter_mm: 148.062,
        shrink: 7.045,
        start_mm: [55, 75] as [number, number],
      }),
    ).toBeCloseTo(95.598, 3);
  });

  test("hostile records finite and byte-identical", () => {
    expect(est(rec(NaN, 6.283, 25.001, [80, 50], [20, 25, 80, 75]))).toBeCloseTo(75.398, 3);
    expect(est(rec(202.832, NaN, 25.001, [80, 50], [20, 25, 80, 75]))).toBeCloseTo(116.508, 3);
    expect(est(rec(202.832, 6.283, NaN, [80, 50], [20, 25, 80, 75]))).toBeCloseTo(116.509, 3);
    expect(est(rec(148.062, 7.045, NaN, [55, 75]))).toBeCloseTo(95.598, 3);
    expect(
      est({
        bbox_mm: [80, 75, 20, 25] as B,
        perimeter_mm: 202.832,
        shrink: 6.283,
        start_mm: [80, 50] as [number, number],
        collapse_mm: 25.001,
      }),
    ).toBeCloseTo(75.398, 3);
    expect(Number.isFinite(est(rec(1e6, 6.283, 25.001, [80, 50], [20, 25, 80, 75])))).toBe(true);
  });

  test("cross-shift determinism: same layer re-priced, no state", () => {
    const L = layer(isl(50, 50), [rr10]);
    const a = estPocket(L, tool, st);
    est(hex5, 50, 68);
    expect(estPocket(L, tool, st)).toBe(a);
    expect(a).toBeCloseTo(97.284, 3);
  });
});

// Generator ground truth: child+island flown nominal
// (feed/30 + plunge/10 + rapid/50), stepped decomposition.
const SCRATCH = join(
  process.env.HOME!,
  "workspace/tmp-scratch/v426hexnonsqvanish/gen-test",
);
mkdirSync(SCRATCH, { recursive: true });
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
function flownChild(pts: [number, number][]): { moves: number; t: number } {
  const C = "CHILD_D3.00";
  const poly =
    `  0\nLWPOLYLINE\n  8\n${C}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const circle = `  0\nCIRCLE\n  8\n${C}\n 10\n50\n 20\n50\n 40\n3\n`;
  const dir = mkdtempSync(join(SCRATCH, "j-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${poly}${circle}  0\nENDSEC\n  0\nEOF\n`,
  );
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      job_version: 3,
      job_id: "hexnonsqvanish",
      config_snapshot: {},
      z_top: 3,
      parts: [{ name: "P01", height_mm: 3, z_top: 3, top_z: 3 }],
      material: null,
      suggested_material: { x: 200, y: 200, thickness: 3 },
      layers: [
        {
          layer: C,
          operation: "pocket",
          part: "P01",
          start_depth: 0,
          cut_depth: 3,
          floor_z: 0,
          est: { perimeter_mm: 251.327, depth_mm: 3, loop_count: 1 },
        },
      ],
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
                stepdown_mm: 3,
                stepover_mm: 2.54,
              },
            ],
            layers: [
              {
                operation: "pocket",
                kind: "rough",
                layer: C,
                tool_id: "EM6.35",
                allowance_mm: 0,
                tabs: null,
              },
            ],
          },
        ],
      },
      cut_order: ["drill", "pocket", "profile"],
    }),
  );
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: Move[] }[] };
  };
  const moves = env.toolpaths!.operations[0]!.moves;
  let feed = 0,
    plunge = 0,
    rapid = 0,
    prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      let d: number;
      if (m.t === "arc") {
        const cx = prev.x + (m.i ?? 0),
          cy = prev.y + (m.j ?? 0);
        const r = Math.hypot(m.i ?? 0, m.j ?? 0);
        let sweep = m.cw
          ? Math.atan2(prev.y - cy, prev.x - cx) -
            Math.atan2(m.y - cy, m.x - cx)
          : Math.atan2(m.y - cy, m.x - cx) -
            Math.atan2(prev.y - cy, prev.x - cx);
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
        d = Math.hypot(r * sweep, m.z - prev.z);
      } else {
        d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
      }
      if (m.t === "rapid") rapid += d;
      else if (m.t !== "arc" && m.z < prev.z && m.x === prev.x && m.y === prev.y)
        plunge += d;
      else feed += d;
    }
    prev = m;
  }
  return { moves: moves.length, t: feed / 30 + plunge / 10 + rapid / 50 };
}

describe("generator: rings stop at edge vanish", () => {
  test("rounded rect 60x50 r10 centre child+island flown", () => {
    const pts: [number, number][] = [];
    for (const [ccx, ccy, a0] of [
      [70, 65, 0],
      [30, 65, 90],
      [30, 35, 180],
      [70, 35, 270],
    ] as [number, number, number][])
      for (let i = 0; i <= 8; i++) {
        const a = ((a0 + i * 11.25) * Math.PI) / 180;
        pts.push([ccx + 10 * Math.cos(a), ccy + 10 * Math.sin(a)]);
      }
    const f = flownChild(pts);
    expect(f.moves).toBe(154);
    expect(f.t).toBeCloseTo(27.27, 3);
  });

  test("hexagon a5 centre child+island flown", () => {
    const f = flownChild([
      [45, 25],
      [55, 25],
      [75, 50],
      [55, 75],
      [45, 75],
      [25, 50],
    ]);
    expect(f.moves).toBe(34);
    expect(f.t).toBeCloseTo(19.434, 3);
  });

  test("rounded r2 / hexagon a1: generator skips loop whole", () => {
    const pts: [number, number][] = [];
    for (const [ccx, ccy, a0] of [
      [78, 73, 0],
      [22, 73, 90],
      [22, 27, 180],
      [78, 27, 270],
    ] as [number, number, number][])
      for (let i = 0; i <= 8; i++) {
        const a = ((a0 + i * 11.25) * Math.PI) / 180;
        pts.push([ccx + 2 * Math.cos(a), ccy + 2 * Math.sin(a)]);
      }
    expect(flownChild(pts).moves).toBe(0);
    expect(
      flownChild([
        [49, 25],
        [51, 25],
        [75, 50],
        [51, 75],
        [49, 75],
        [25, 50],
      ]).moves,
    ).toBe(0);
  });
});
