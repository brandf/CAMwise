// Non-rect slit-band corroboration (pocketslitguard
// §4.2, v426nonrectslitwidth).
//
// Census (battery §0, base fbc6db86, EM6.35 feed 30
// plunge 10): parallel-wall non-rect slit forms fly a
// slit lobe at width 6.34 (rounded rect any corner
// radius, elongated hexagon, trapezoid: offsetLoopAll
// 1 lobe; nothing at 6.329 or exact 6.35), producer
// collapse_mm 3.196 — above wallOff, so producer
// records already stand every collapse proof. The
// over-zero is the hand/inconsistent record: collapse
// in the guard band (wallOff-0.01, wallOff] with no
// rect proof (perim/shrink are not the rect form) and
// no loops[] record — pocket entry/tail, estFinish
// child/vanish/flat/helical terms, island cap all
// drop the flown slit (gaps 12.990 / 2.212 / 1.750 /
// 5.785 / 6.155 / 7.185, cross-shift EM1.5875 8.749).
// Exact corroboration is a min_width_mm field on
// loop_rings / child_outers — but a bare width is not
// enough: a stadium/disc slit (width 6.34, producer
// collapse 3.170 in the guard band) flies NO lobe, so
// width-only corroboration would phantom-price the
// producer stadium slot. The classifier therefore
// emits min_width_mm only when the outline is
// slit-capable: collapse exceeds width/2 by the
// offsetter slit tolerance (parallel-wall forms read
// width/2+0.025; stadium/disc read width/2 exactly,
// no emission). The estimator veto stands a
// guard-band collapse only with min_width in the slit
// band (2*wallOff-0.021, 2*wallOff).
//
// Run: bun test lib/pipeline/est_nonrect_slit_width.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175
const tool159 = makeEndmill(1.5875, st); // toolR 0.79375

const line = (x1: number, y1: number, x2: number, y2: number) => ({
  kind: "line" as const, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
});
const arc = (cx: number, cy: number, r: number, a0: number, a1: number) => ({
  kind: "arc" as const, c: { x: cx, y: cy }, r, a0, a1, ccw: true,
});
function lobes(segs: unknown[]): number {
  return offsetLoopAll(
    { layer: "", segs, closed: true } as Parameters<typeof offsetLoopAll>[0],
    -3.175,
  ).length;
}
function hexSegs(w: number) {
  const pts = [
    { x: 3, y: 0 }, { x: 11, y: 0 }, { x: 14, y: w / 2 },
    { x: 11, y: w }, { x: 3, y: w }, { x: 0, y: w / 2 },
  ];
  return pts.map((p, i) => line(p.x, p.y, pts[(i + 1) % 6]!.x, pts[(i + 1) % 6]!.y));
}
function rrectSegs(w: number, cr: number) {
  return [
    line(cr, 0, 14 - cr, 0), arc(14 - cr, cr, cr, -Math.PI / 2, 0),
    line(14, cr, 14, w - cr), arc(14 - cr, w - cr, cr, 0, Math.PI / 2),
    line(14 - cr, w, cr, w), arc(cr, w - cr, cr, Math.PI / 2, Math.PI),
    line(0, w - cr, 0, cr), arc(cr, cr, cr, Math.PI, (3 * Math.PI) / 2),
  ];
}
function stadiumSegs(w: number) {
  const r = w / 2;
  return [
    line(r, 0, 14 - r, 0), arc(14 - r, r, r, -Math.PI / 2, Math.PI / 2),
    line(14 - r, w, r, w), arc(r, r, r, Math.PI / 2, (3 * Math.PI) / 2),
  ];
}

// Pocket ringfit: BIG 80x80 + hex slit 14x6.34 loop
// (perim 33.458, shrink 7.229).
function pocketA(collapse: number, mw?: number): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 6469.74, perimeter_mm: 353.458, shrink: 15.229, loop_count: 2,
      bbox_mm: [0, 0, 110, 80], depth_mm: 8, notches: [],
      ...(mw !== undefined
        ? { loops: [
            { perimeter_mm: 320, min_width_mm: 80, start_mm: [0, 0] },
            { perimeter_mm: 33.458, min_width_mm: mw, start_mm: [100, 0] },
          ] }
        : {}),
      loop_rings: [
        { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, start_mm: [0, 0] },
        {
          perim_mm: 33.458, shrink: 7.229, notches: [], collapse_mm: collapse,
          start_mm: [100, 0], ...(mw !== undefined ? { min_width_mm: mw } : {}),
        },
      ],
    },
  } as PlanInputLayer;
}

// estFinish child: rounded-rect r1 slit child 14x6.34
// (perim 38.961, shrink 6.627).
function finishB(collapse: number, mw?: number, extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      perimeter_mm: 188.496, depth_mm: 8, loop_count: 1, shrink: 6.283,
      island_count: 1,
      islands: [{ perim_mm: 113.097, bbox_mm: [32, 32, 68, 68], start_mm: [68, 50], outward_mm: [1, 0] }],
      child_outers: [{
        bbox_mm: [43, 46.83, 57, 53.17], perimeter_mm: 38.961, shrink: 6.627,
        start_mm: [57, 50], collapse_mm: collapse,
        ...(mw !== undefined ? { min_width_mm: mw } : {}), ...extra,
      }],
    },
  } as PlanInputLayer;
}

describe("non-rect slit-band min_width corroboration", () => {
  test("generator: parallel-wall non-rect slit flies; stadium/triangle do not", () => {
    expect(lobes(hexSegs(6.34))).toBe(1);
    expect(lobes(hexSegs(6.329))).toBe(0);
    expect(lobes(hexSegs(6.35))).toBe(0);
    expect(lobes(rrectSegs(6.34, 1))).toBe(1);
    expect(lobes(rrectSegs(6.34, 3))).toBe(1);
    expect(lobes(rrectSegs(6.35, 1))).toBe(0);
    // Stadium: width in band, producer collapse in the
    // guard band, but no lobe — width alone must not
    // corroborate (no min_width emission, see below).
    expect(lobes(stadiumSegs(6.34))).toBe(0);
    expect(lobes(stadiumSegs(6.349))).toBe(0);
    const tri = [{ x: 0, y: 0 }, { x: 14, y: 0 }, { x: 7, y: 6.34 }];
    expect(lobes(tri.map((p, i) => line(p.x, p.y, tri[(i + 1) % 3]!.x, tri[(i + 1) % 3]!.y)))).toBe(0);
  });

  test("classifier emission: slit-capable forms carry min_width, stadium/disc/triangle do not", async () => {
    const mod = (await import("./classify.ts")) as Record<string, unknown>;
    const slitMinWidthMm = mod.slitMinWidthMm as
      | ((segs: unknown, poly: unknown, collapseMm: number) => number | null)
      | undefined;
    expect(typeof slitMinWidthMm).toBe("function");
    const hexPoly = [
      { x: 3, y: 0 }, { x: 11, y: 0 }, { x: 14, y: 3.17 },
      { x: 11, y: 6.34 }, { x: 3, y: 6.34 }, { x: 0, y: 3.17 },
    ];
    // Producer collapse 3.196 (ceil of 3.1951) > 6.34/2+0.01.
    expect(slitMinWidthMm!(hexSegs(6.34), hexPoly, 3.196)).toBeCloseTo(6.34, 6);
    const stadPoly = [
      { x: 3.17, y: 0 }, { x: 10.83, y: 0 }, { x: 14, y: 3.17 },
      { x: 10.83, y: 6.34 }, { x: 3.17, y: 6.34 }, { x: 0, y: 3.17 },
    ];
    // Stadium producer collapse 3.170 == width/2: no emission.
    expect(slitMinWidthMm!(stadiumSegs(6.34), stadPoly, 3.17)).toBeNull();
    const triPoly = [{ x: 0, y: 0 }, { x: 14, y: 0 }, { x: 7, y: 6.34 }];
    const triSegs = triPoly.map((p, i) =>
      line(p.x, p.y, triPoly[(i + 1) % 3]!.x, triPoly[(i + 1) % 3]!.y));
    expect(slitMinWidthMm!(triSegs, triPoly, 1.685)).toBeNull();
    // Wide rect: width beyond any slit band, no emission
    // (parity / stored-record byte identity).
    const bigPoly = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 80 }, { x: 0, y: 80 }];
    const bigSegs = bigPoly.map((p, i) =>
      line(p.x, p.y, bigPoly[(i + 1) % 4]!.x, bigPoly[(i + 1) % 4]!.y));
    expect(slitMinWidthMm!(bigSegs, bigPoly, 40.026)).toBeNull();
    // Hostile collapse never emits.
    expect(slitMinWidthMm!(hexSegs(6.34), hexPoly, Number.NaN)).toBeNull();
    expect(slitMinWidthMm!(hexSegs(6.34), hexPoly, 9999)).toBeNull();
  });

  test("pocket ringfit: guard-band collapse + min_width stands (entry + tail)", () => {
    const standing = estPocket(pocketA(3.196, 6.34), tool, st);
    expect(standing).toBeCloseTo(259.632320, 6); // composition absolute
    for (const collapse of [3.166, 3.17, 3.175]) {
      // loops[]-corroborated guard form stands (entry term
      // 1.085 below producer-collapse form).
      expect(estPocket(pocketA(collapse, 6.34), tool, st)).toBeCloseTo(258.547442, 6);
    }
  });

  test("estFinish child: guard-band collapse + min_width stands", () => {
    const standing = estFinish(finishB(3.196, 6.34), tool, st);
    expect(standing).toBeCloseTo(24.25208, 6);
    for (const collapse of [3.166, 3.17, 3.175]) {
      expect(estFinish(finishB(collapse, 6.34), tool, st)).toBeCloseTo(standing, 6);
    }
  });

  test("estFinish flat/helical vanishing map: hex slit + survivor stands", () => {
    const layer = (collapse: number, mw?: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 78.858, depth_mm: 8, loop_count: 2, shrink: 15.229,
        ...(mw !== undefined
          ? { loops: [
              { perimeter_mm: 33.458, min_width_mm: mw, start_mm: [0, 0] },
              { perimeter_mm: 45.4, min_width_mm: 8, start_mm: [20, 0] },
            ] }
          : {}),
        loop_rings: [
          {
            perim_mm: 33.458, shrink: 7.229, notches: [], collapse_mm: collapse,
            ...(mw !== undefined ? { min_width_mm: mw } : {}),
          },
          { perim_mm: 45.4, shrink: 8, notches: [], collapse_mm: 4.026 },
        ],
      },
    } as PlanInputLayer);
    expect(estFinish(layer(3.196, 6.34), tool, st)).toBeCloseTo(4.095056, 6);
    expect(estFinish(layer(3.17, 6.34), tool, st)).toBeCloseTo(4.095056, 6);
    expect(estFinish(layer(3.17), tool, st)).toBeCloseTo(5.566660, 6); // uncorroborated form no longer drops here
  });

  test("estFinish child-hosted island stands with its slit child", () => {
    const layer = (collapse: number, mw?: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
        bbox_mm: [0, 0, 80, 80], island_count: 2,
        islands: [
          { perim_mm: 160, bbox_mm: [20, 20, 60, 60], start_mm: [60, 40], outward_mm: [1, 0] },
          { perim_mm: 18.85, bbox_mm: [37, 38.5, 43, 41.5], start_mm: [43, 40], outward_mm: [1, 0] },
        ],
        child_outers: [{
          bbox_mm: [33, 36.83, 47, 43.17], perimeter_mm: 38.961, shrink: 6.627,
          start_mm: [47, 40], collapse_mm: collapse,
          ...(mw !== undefined ? { min_width_mm: mw } : {}),
        }],
      },
    } as PlanInputLayer);
    expect(estFinish(layer(3.196, 6.34), tool, st)).toBeCloseTo(39.351471, 6);
    expect(estFinish(layer(3.17, 6.34), tool, st)).toBeCloseTo(39.351471, 6);
    expect(estFinish(layer(3.17), tool, st)).toBeCloseTo(37.139966, 6); // drop-form composition
  });

  test("estFinish loop-attributed island stands on the slit loop", () => {
    const layer = (collapse: number, mw?: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 353.458, depth_mm: 8, loop_count: 2, shrink: 15.229,
        bbox_mm: [0, 0, 110, 80],
        ...(mw !== undefined
          ? { loops: [
              { perimeter_mm: 320, min_width_mm: 80, start_mm: [0, 0] },
              { perimeter_mm: 33.458, min_width_mm: mw, start_mm: [100, 0] },
            ] }
          : {}),
        loop_rings: [
          { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, bbox_mm: [0, 0, 80, 80] },
          {
            perim_mm: 33.458, shrink: 7.229, notches: [], collapse_mm: collapse,
            bbox_mm: [93, 0, 107, 6.34], ...(mw !== undefined ? { min_width_mm: mw } : {}),
          },
        ],
        island_count: 1,
        islands: [{ perim_mm: 31.416, bbox_mm: [95, 1, 105, 5], start_mm: [105, 3], outward_mm: [1, 0], loop_index: 1 }],
      },
    } as PlanInputLayer);
    expect(estFinish(layer(3.196, 6.34), tool, st)).toBeCloseTo(26.758970, 6);
    expect(estFinish(layer(3.17, 6.34), tool, st)).toBeCloseTo(26.758970, 6);
    expect(estFinish(layer(3.17), tool, st)).toBeCloseTo(28.230574, 6); // uncorroborated stands here
  });

  test("estPocketIsland child cap: slit child ring 0 stands", () => {
    const layer = (collapse: number, mw?: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        area_mm2: 2827.433, perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
        shrink: 6.283, bbox_mm: [0, 0, 60, 60], start_mm: [60, 30],
        winding_ccw: true, corner_angles_deg: [], notches: [], min_width_mm: 60,
        island_count: 1,
        islands: [{ perim_mm: 113.097, bbox_mm: [12, 12, 48, 48], start_mm: [48, 30], outward_mm: [1, 0] }],
        child_outers: [{
          bbox_mm: [23, 26.83, 37, 33.17], perimeter_mm: 38.961, shrink: 6.627,
          start_mm: [37, 30], collapse_mm: collapse,
          ...(mw !== undefined ? { min_width_mm: mw } : {}),
        }],
      },
    } as PlanInputLayer);
    expect(estPocket(layer(3.196, 6.34), tool, st)).toBeCloseTo(92.142529, 6);
    for (const collapse of [3.166, 3.17, 3.175]) {
      expect(estPocket(layer(collapse, 6.34), tool, st)).toBeCloseTo(92.142529, 6);
    }
    expect(estPocket(layer(3.17), tool, st)).toBeCloseTo(84.957825, 6);
  });

  test("cross-shift EM1.5875: slit child stands in its own band", () => {
    const layer = (collapse: number, mw?: number): PlanInputLayer => {
      const l = finishB(collapse, mw);
      (l.est.child_outers as unknown[])[0] = {
        bbox_mm: [43, 49.21, 57, 50.79], perimeter_mm: 30.302, shrink: 6.627,
        start_mm: [57, 50], collapse_mm: collapse,
        ...(mw !== undefined ? { min_width_mm: mw } : {}),
      };
      return l;
    };
    const standing = estFinish(layer(0.81, 1.58), tool159, st);
    expect(standing).toBeCloseTo(88.868194, 6);
    for (const collapse of [0.784, 0.79, 0.79375]) {
      expect(estFinish(layer(collapse, 1.58), tool159, st)).toBeCloseTo(standing, 6);
    }
    expect(estFinish(layer(0.79), tool159, st)).toBeCloseTo(80.119227, 6);
  });

  test("controls: absent / below-band / exact / hostile min_width still drops", () => {
    // No field: guard band drops (old records byte-identical).
    expect(estPocket(pocketA(3.17), tool, st)).toBeCloseTo(245.557245, 6);
    expect(estFinish(finishB(3.17), tool, st)).toBeCloseTo(22.040574, 6);
    // Collapse at/below wallOff-0.01 drops even corroborated.
    expect(estPocket(pocketA(3.165, 6.34), tool, st)).toBeCloseTo(245.557245, 6);
    expect(estFinish(finishB(3.165, 6.34), tool, st)).toBeCloseTo(22.040574, 6);
    // Below-band / exact / wide / hostile min_width vetoes nothing.
    for (const mw of [6.29, 6.329, 6.35, 8, Number.NaN, -1, 0, Infinity, 1e9]) {
      expect(estPocket(pocketA(3.17, mw), tool, st)).toBeCloseTo(245.557245, 6);
      expect(estFinish(finishB(3.17, mw), tool, st)).toBeCloseTo(22.040574, 6);
    }
    // Stadium producer form (no emission): guard-band
    // collapse drops, exactly as today.
    expect(
      estFinish(finishB(3.17, undefined, { perimeter_mm: 35.23, shrink: 7.314 }), tool, st),
    ).toBeCloseTo(22.040574, 6);
    // Hostile collapse values never invent a contour.
    for (const collapse of [Number.NaN, -1, Infinity]) {
      expect(Number.isFinite(estFinish(finishB(collapse, 6.34), tool, st))).toBe(true);
    }
  });
});
