// v426islandconcavepolyvanish (islandsteinerconcave §4.2): a
// poly (spline) island reads contour_max_mm 9999 — vanish
// unmodelled. The classifier's classSegsToGeomSegs returns
// null for a poly seg, so the stacked islandContourFields
// cannot bisect the outward offset; but the generator flies
// the island contour as the DXF LWPOLYLINE chord loop
// (segmentsToDxfEntities: poly -> LWPOLYLINE pts;
// appendLwplSegs: chords, no simplification) and skips it
// whole (island_too_small) when offsetLoop(chords, +d) is
// null. The estimator prices the full Steiner contour +
// entry regardless — a phantom on every vanished poly island.
//
// Census (probe3/probe4, scratch v426islandconcavepolyvanish;
// offsetLoop on the chord loop, scan d 0.1..30 step 0.1, all
// monotone — no form-after-null):
//   U 60x60, notch walls+floor one 25-pt poly seg, rest lines:
//     notch4  last form 2.0, bisect max 2.001 (geometric w/2)
//     notch8  last form 3.5, bisect max 3.509 (< w/2 = 4)
//     notch20 last form 3.5, bisect max 3.586 (<< w/2 = 10)
//   all-poly U densified x6: notch4 max ~0.7-0.8,
//     notch20 max ~3.3-3.4 — the threshold is densification-
//     driven (short chords break the offsetter's joins well
//     below the geometric notch bound), so only bisection on
//     the flown chord loop measures it; a geometric bound
//     would keep pricing the phantom at EM6.35 + allowance
//     (d 3.675) on notch8/20 and at finish d 3.175 on
//     notch4 / the dent below.
//   convex spline blob (48-pt ellipse): forms to d 30,
//     bisect Infinity -> 9999, flown 121.996 vs Steiner
//     121.984 at d 3.175 (factor price exact while it forms).
//   concave dent spline (64 pt): max 0.986 — the whole
//     finish contour (perim 141.364, Steiner 161.313 mm) is
//     phantom at EM6.35.
//   Flown == factor price while forming (mixed notch4 d 1:
//     flown 323.925 == perim 318 + F 5.925).
// No island records in any stored bench job (grep
// docs-v4/bench/runs/jobs/*/job.json), so five-job
// branch==base by construction, to confirm by replan.
//
// Scope (poly form only; STACK AFTER v426islandsteinerconcave,
// whose contour_factor/contour_max_mm for line/arc islands is
// not on this base): the classifier emits contour_max_mm
// (smallest proven-null outward offset by bisection on the
// chord loop, ceil 3 dp, 9999 never-vanishes — the
// collapse_mm convention) only for islands carrying a poly
// seg; absent (line/arc/circle here, stored records) prices
// as today. The estimator drops contour + entry at
// d >= contour_max_mm at all four island sites
// (estPocketFilled / estPocketIsland d = toolR + allowance,
// estFinish attributed + main d = toolR). On stack rebase,
// islandContourFields must keep the poly chord expansion
// (islandContourMaxMm) instead of reading 9999 for poly.
//
// Run: bun test lib/pipeline/island_contour_poly_vanish.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourMaxMm } from "./classify.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175

// U island 60x60, notch width w depth 40: notch walls+floor
// as one 25-pt poly seg (the spline-edge form edgeSegments
// emits), the rest lines. Returns segs + sampled poly.
function uMixed(w: number): { segs: ClassSeg[]; poly: Pt[] } {
  const x0 = 30 - w / 2;
  const x1 = 30 + w / 2;
  const path: [number, number][] = [[x1, 60], [x1, 20], [x0, 20], [x0, 60]];
  const lens = [40, w, 40];
  const tot = 80 + w;
  const polyPts: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    let s = (tot * i) / 24;
    let j = 0;
    while (j < 2 && s > lens[j]!) { s -= lens[j]!; j++; }
    const a = path[j]!;
    const b = path[j + 1]!;
    polyPts.push({
      x: a[0] + ((b[0] - a[0]) * s) / lens[j]!,
      y: a[1] + ((b[1] - a[1]) * s) / lens[j]!,
    });
  }
  const segs: ClassSeg[] = [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
    { kind: "line", p1: { x: 60, y: 0 }, p2: { x: 60, y: 60 } },
    { kind: "line", p1: { x: 60, y: 60 }, p2: { x: x1, y: 60 } },
    { kind: "poly", pts: polyPts },
    { kind: "line", p1: { x: x0, y: 60 }, p2: { x: 0, y: 60 } },
    { kind: "line", p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: x1, y: 60 },
    ...polyPts.slice(1), { x: 0, y: 60 },
  ];
  return { segs, poly };
}

function blob(): { segs: ClassSeg[]; poly: Pt[] } {
  const pts: Pt[] = [];
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    pts.push({ x: 30 + 20 * Math.cos(a), y: 30 + 12 * Math.sin(a) });
  }
  return { segs: [{ kind: "poly", pts: [...pts, pts[0]!] }], poly: pts };
}

function dent(): { segs: ClassSeg[]; poly: Pt[] } {
  const pts: Pt[] = [];
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * 2 * Math.PI;
    const r = 20 - 14 * Math.exp(-Math.pow((a - Math.PI / 2) / 0.18, 2));
    pts.push({ x: 30 + r * Math.cos(a), y: 30 + r * Math.sin(a) });
  }
  return { segs: [{ kind: "poly", pts: [...pts, pts[0]!] }], poly: pts };
}

describe("islandContourMaxMm: poly island vanish threshold", () => {
  test("mixed U notch4: 2.001 (vanishes at finish d 3.175)", () => {
    const u = uMixed(4);
    expect(islandContourMaxMm(u.segs, u.poly)).toBeCloseTo(2.001, 3);
  });
  test("mixed U notch8: 3.509 (forms at finish, vanishes at rough+allowance)", () => {
    const u = uMixed(8);
    expect(islandContourMaxMm(u.segs, u.poly)).toBeCloseTo(3.509, 3);
  });
  test("mixed U notch20: 3.586 (densification, not geometric 10)", () => {
    const u = uMixed(20);
    expect(islandContourMaxMm(u.segs, u.poly)).toBeCloseTo(3.586, 3);
  });
  test("convex spline blob: 9999 never-vanishes", () => {
    const b = blob();
    expect(islandContourMaxMm(b.segs, b.poly)).toBe(9999);
  });
  test("concave dent spline: 0.986", () => {
    const d = dent();
    expect(islandContourMaxMm(d.segs, d.poly)).toBeCloseTo(0.986, 3);
  });
  test("no poly seg: null (line/arc/circle price as today here)", () => {
    const segs: ClassSeg[] = [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { kind: "line", p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
      { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    ];
    const poly = segs.map((s) => (s.kind === "line" ? s.p1 : { x: 0, y: 0 }));
    expect(islandContourMaxMm(segs, poly)).toBeNull();
    expect(
      islandContourMaxMm(
        [{ kind: "circle", c: { x: 0, y: 0 }, r: 10 }],
        [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }, { x: 0, y: -10 }],
      ),
    ).toBeNull();
  });
  test("degenerate / hostile poly: 9999, never skip on no proof", () => {
    expect(
      islandContourMaxMm(
        [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }],
        [{ x: 0, y: 0 }, { x: 10, y: 0 }],
      ),
    ).toBe(9999);
    expect(
      islandContourMaxMm(
        [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 0 }] }],
        [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
      ),
    ).toBe(9999);
    expect(islandContourMaxMm([], [])).toBeNull();
  });
});

// --- estimator: contour + entry dropped at d >= contour_max_mm ---

function island(perim: number, extra: Record<string, unknown> = {}) {
  return {
    perim_mm: perim,
    bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
    start_mm: [60, 50] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, est,
  };
}
const CIRCLE = { perimeter_mm: 188.496, depth_mm: 8, loop_count: 1 };
// Finish island increment (est_finish_island form): contour
// helical + flat, plunge 5/10, inter-contour rapid 23/50.
function finishIncr(perim: number): number {
  const c = perim + 2 * Math.PI * 3.175;
  return (c + Math.hypot(c, 8)) / 30 + 0.5 + 0.46;
}

describe("estFinish: vanished poly island contour prices nothing", () => {
  test("notch4 max 2.001 < toolR: increment 0 (base: phantom 23.5 s)", () => {
    const withIsl = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(318, { contour_max_mm: 2.001 })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(withIsl, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(0, 6);
  });
  test("notch8 max 3.509 > toolR: contour still priced", () => {
    const withIsl = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(319.367, { contour_max_mm: 3.509 })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(withIsl, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(finishIncr(319.367), 3);
  });
  test("absent / 9999 / bogus max: price as today (stored records)", () => {
    const without = pocket({ ...CIRCLE });
    for (const extra of [
      {},
      { contour_max_mm: 9999 },
      { contour_max_mm: 0 },
      { contour_max_mm: -1 },
      { contour_max_mm: NaN },
      { contour_max_mm: Infinity },
    ]) {
      const withIsl = pocket({
        ...CIRCLE, island_count: 1, islands: [island(318, extra)],
      });
      expect(estFinish(withIsl, tool, st) - estFinish(without, tool, st))
        .toBeCloseTo(finishIncr(318), 3);
    }
  });
  test("attributed path: vanished island on the clean loop drops too", () => {
    type Bbox = [number, number, number, number];
    const ring = (perim: number, shrink: number, bbox: Bbox) => ({
      perim_mm: perim, shrink, notches: [], collapse_mm: 30, bbox_mm: bbox,
    });
    const isl = (bbox: Bbox, extra: Record<string, unknown>) => ({
      perim_mm: 62.832, bbox_mm: bbox,
      start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
      outward_mm: [1, 0] as [number, number], ...extra,
    });
    const base = {
      perimeter_mm: 376.992, depth_mm: 8, loop_count: 2, shrink: 12.566,
      bbox_mm: [20, 20, 200, 80] as Bbox,
      loop_rings: [
        ring(188.496, 6.283, [20, 20, 80, 80]),
        ring(188.496, 6.283, [140, 20, 200, 80]),
      ],
      island_count: 2,
    };
    // Loop 0 island clips its loop (wall_gap 5); loop 1 island
    // is wide of its wall but its contour vanishes.
    const vanished = pocket({
      ...base,
      islands: [
        isl([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 }),
        isl([165, 40, 185, 60], { loop_index: 1, contour_max_mm: 2.001 }),
      ],
    });
    const priced = pocket({
      ...base,
      islands: [
        isl([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 }),
        isl([165, 40, 185, 60], { loop_index: 1 }),
      ],
    });
    // Clean loop alone is 12.203 (est_finish_loop_island_attr);
    // the priced island adds its contour term on top.
    expect(estFinish(vanished, tool, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(priced, tool, st, [])).toBeGreaterThan(12.203 + 5);
  });
});

describe("estPocket filled/island branches: vanished contour drops", () => {
  const FILLED: PlanInputLayer["est"] = {
    area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40, depth_mm: 6,
    bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
    notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
  };
  const filledLayer = (est: PlanInputLayer["est"]): PlanInputLayer => ({
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6, est,
  });
  const ISL = {
    perim_mm: 12 * Math.PI,
    bbox_mm: [8, 8, 20, 20] as [number, number, number, number],
    start_mm: [20, 14] as [number, number],
    outward_mm: [1, 0] as [number, number],
  };
  test("filled: max 2.001 at d 3.175 — delta 0; absent prices", () => {
    const filledOnly = estPocket(filledLayer(FILLED), tool, st);
    const vanished = estPocket(
      filledLayer({
        ...FILLED, island_count: 1,
        islands: [{ ...ISL, contour_max_mm: 2.001 }],
      }),
      tool, st,
    );
    const priced = estPocket(
      filledLayer({ ...FILLED, island_count: 1, islands: [ISL] }),
      tool, st,
    );
    expect(vanished - filledOnly).toBeCloseTo(-3.546, 3); // stacked interval: vanished island still clips rings, no contour/entry
    expect(priced - filledOnly).toBeGreaterThan(1);
  });
  test("filled: max 3.509 forms at allowance 0, vanishes at 0.5", () => {
    const isl = { ...ISL, contour_max_mm: 3.509 };
    const only0 = estPocket(filledLayer(FILLED), tool, st, null, 0);
    const with0 = estPocket(
      filledLayer({ ...FILLED, island_count: 1, islands: [isl] }),
      tool, st, null, 0,
    );
    const only5 = estPocket(filledLayer(FILLED), tool, st, null, 0.5);
    const with5 = estPocket(
      filledLayer({ ...FILLED, island_count: 1, islands: [isl] }),
      tool, st, null, 0.5,
    );
    expect(with0 - only0).toBeGreaterThan(1);
    expect(with5 - only5).toBeCloseTo(-4.136, 3); // stacked interval clip, measured fresh
  });
  test("island branch (annulus): vanished contour entry drops", () => {
    const annulus = (extra: Record<string, unknown>): PlanInputLayer => ({
      layer: "P01_P01__POCKET_D1.50", part: "P01_P01",
      operation: "pocket", start_depth: 0, cut_depth: 1.5,
      est: {
        area_mm2: 1587, perimeter_mm: 144.513, min_width_mm: 5.03,
        depth_mm: 1.5, corner_angles_deg: [], corner_radius_mm: 23,
        bbox_mm: [26.35, 26.35, 72.35, 72.35], shrink: 6.431,
        loop_count: 1, notches: [], island_count: 1,
        islands: [{
          perim_mm: 112.909,
          bbox_mm: [31.38, 31.38, 67.32, 67.32] as [number, number, number, number],
          start_mm: [67.32, 49.35] as [number, number],
          outward_mm: [1, 0] as [number, number],
          ...extra,
        }],
        start_mm: [72.35, 49.35] as [number, number],
        winding_ccw: true,
        child_outers: [{
          bbox_mm: [34.35, 34.35, 64.35, 64.35] as [number, number, number, number],
          perimeter_mm: 94.248, shrink: 6.431,
          start_mm: [64.35, 49.35] as [number, number],
        }],
      },
    });
    const stTops = toolplanSettings(CFG);
    stTops._part_z_top = { P01_P01: 9.5, P02_P02: 8 };
    const t = makeEndmill(6.35, stTops);
    const priced = estPocket(annulus({}), t, stTops, null, 0.0, 0.66);
    const vanished = estPocket(
      annulus({ contour_max_mm: 2.001 }), t, stTops, null, 0.0, 0.66,
    );
    // Island entry: contour 132.858 ramp+flat /30 alone is
    // 8.86 s; with plunge/retract/horizontal the drop is > 8.
    expect(priced - vanished).toBeGreaterThan(8);
  });
});
