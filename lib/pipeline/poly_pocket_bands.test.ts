// v426polypocketbands — poly pocket collapse bands (inward).
// Source: battery_v426polyislandbands §4.5: loopFormBandsMm
// supports dir=-1 but no poly pocket collapse emission/consumer
// wired; island contour only.
//
// Census first-hand on base fbc6db86 (scratch
// v426polypocketbands/census.log, probe2-4; offsetLoop /
// pocketRings on the DXF chord loop the generator flies):
// - classSegsToGeomSegs refuses poly, so every poly pocket /
//   child loop_rings record reads collapse_mm 9999 today.
// - Production spline edge (60x40 pocket, top edge 25-pt poly
//   bow 0.5): chord collapse 2.566 (densification-driven, chord
//   2.5), pocketRings flies 0 rings at wall 3.175/3.675/6.35,
//   1 ring at 2.381. Estimator with 9999 prices finish 12.608 s
//   phantom; finite collapse prices 0 (vanishing loop).
// - Coarse poly V-notch pocket 40x30 w14 dep24 (notch edges
//   3 chords each): forms [0,1.31], null gap, wide band
//   [3.51,4.68] containing standard wall 3.675 (pocketRings
//   1 ring), null at 4.763. Guard-raised collapse 4.688.
// - Spike tip edges as collinear poly chords: raw chord
//   collapse 1.005 but generator mergeCollinear (fillNarrowSlots)
//   merges them and flies 2 rings at 1.588 / 1 at 3.175 —
//   emission must merge collinear chords identically, collapse
//   3.316 (the geom spike value).
// - Densified forms monotone above collapse in census
//   (narrow rect, dumbbell, blob/dent/waist, U/V n25): no bands,
//   records byte-identical apart from finite collapse.
// - Stored bench records carry no bands / collapse 9999 for
//   poly: absent bands price as today (cross-shift pin below).
//
// Run: bun test lib/pipeline/poly_pocket_bands.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { polyPocketCollapseFields } from "./classify.ts";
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
const tool = makeEndmill(6.35, st); // toolR 3.175

function splineTop(bow: number): { segs: ClassSeg[]; poly: Pt[] } {
  const pts: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    pts.push({ x: 60 - (60 * i) / 24, y: 40 + bow * Math.sin((Math.PI * i) / 24) });
  }
  const segs: ClassSeg[] = [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
    { kind: "line", p1: { x: 60, y: 0 }, p2: { x: 60, y: 40 } },
    { kind: "poly", pts },
    { kind: "line", p1: { x: 0, y: 40 }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [{ x: 0, y: 0 }, { x: 60, y: 0 }, ...pts.slice(0, -1), { x: 0, y: 40 }];
  return { segs, poly };
}

function vNotch(): { segs: ClassSeg[]; poly: Pt[] } {
  const W = 40, H = 30, w = 14, dep = 24, n = 3;
  const left: Pt[] = [{ x: W / 2 + w / 2, y: H }];
  for (let i = 1; i <= n; i++) left.push({ x: W / 2 + w / 2 - (w / 2) * (i / n), y: H - dep * (i / n) });
  const right: Pt[] = [{ x: W / 2, y: H - dep }];
  for (let i = 1; i <= n; i++) right.push({ x: W / 2 - (w / 2) * (i / n), y: H - dep + dep * (i / n) });
  const segs: ClassSeg[] = [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: W, y: 0 } },
    { kind: "line", p1: { x: W, y: 0 }, p2: { x: W, y: H } },
    { kind: "line", p1: { x: W, y: H }, p2: { x: W / 2 + w / 2, y: H } },
    { kind: "poly", pts: left },
    { kind: "poly", pts: right },
    { kind: "line", p1: { x: W / 2 - w / 2, y: H }, p2: { x: 0, y: H } },
    { kind: "line", p1: { x: 0, y: H }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    { x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, ...left, ...right.slice(1),
    { x: 0, y: H },
  ];
  return { segs, poly };
}

function spike(): { segs: ClassSeg[]; poly: Pt[] } {
  const w = 3, n = 3;
  const tip1: Pt[] = [{ x: 30 + w, y: 40 }];
  for (let i = 1; i <= n; i++) tip1.push({ x: 30 + w - w * (i / n), y: 40 + 30 * (i / n) });
  const tip2: Pt[] = [{ x: 30, y: 70 }];
  for (let i = 1; i <= n; i++) tip2.push({ x: 30 - w * (i / n), y: 70 - 30 * (i / n) });
  const segs: ClassSeg[] = [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
    { kind: "line", p1: { x: 60, y: 0 }, p2: { x: 60, y: 40 } },
    { kind: "line", p1: { x: 60, y: 40 }, p2: { x: 30 + w, y: 40 } },
    { kind: "poly", pts: tip1 },
    { kind: "poly", pts: tip2 },
    { kind: "line", p1: { x: 30 - w, y: 40 }, p2: { x: 0, y: 40 } },
    { kind: "line", p1: { x: 0, y: 40 }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 30 + w, y: 40 },
    ...tip1.slice(1), ...tip2.slice(1), { x: 0, y: 40 },
  ];
  return { segs, poly };
}

describe("polyPocketCollapseFields emission", () => {
  test("spline-top pocket: finite collapse 2.566, monotone no bands", () => {
    const s = splineTop(0.5);
    const f = polyPocketCollapseFields(s.segs, s.poly);
    expect(f).not.toBeNull();
    expect(f!.collapse_mm).toBeCloseTo(2.567, 3);
    expect(f!.collapse_bands_mm).toBeUndefined();
  }, 60000);
  test("coarse V-notch pocket: collapse 4.688, band covers wall 3.675", () => {
    const v = vNotch();
    const f = polyPocketCollapseFields(v.segs, v.poly);
    expect(f).not.toBeNull();
    expect(f!.collapse_mm).toBeCloseTo(4.688, 3);
    const bands = f!.collapse_bands_mm ?? [];
    expect(bands.length).toBeGreaterThan(0);
    expect(bands.some(([lo, hi]) => lo <= 3.675 && 3.675 <= hi)).toBe(true);
    expect(bands.every(([lo, hi]) => lo >= 0 && hi >= lo && hi <= 9999)).toBe(true);
  }, 60000);
  test("collinear poly spike chords merge like generator: collapse 3.316", () => {
    const s = spike();
    const f = polyPocketCollapseFields(s.segs, s.poly);
    expect(f).not.toBeNull();
    expect(f!.collapse_mm).toBeCloseTo(3.316, 3);
  }, 60000);
  test("no poly seg: null (geom path prices as today)", () => {
    const segs: ClassSeg[] = [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { kind: "line", p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
      { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    ];
    const poly = segs.map((s) => (s.kind === "line" ? s.p1 : { x: 0, y: 0 }));
    expect(polyPocketCollapseFields(segs, poly)).toBeNull();
  });
  test("hostile poly: 9999, no bands, never skip on no proof", () => {
    expect(
      polyPocketCollapseFields(
        [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 0 }] }],
        [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
      ),
    ).toEqual({ collapse_mm: 9999 });
    expect(
      polyPocketCollapseFields(
        [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }],
        [{ x: 0, y: 0 }, { x: 10, y: 0 }],
      ),
    ).toEqual({ collapse_mm: 9999 });
  });
});

// --- consumers: band at plan offset charges, gap/absent skips ---

function childLayer(collapse: number, bands?: unknown): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      perimeter_mm: 188.496, depth_mm: 8, loop_count: 1, island_count: 1,
      islands: [{
        perim_mm: 62.832, bbox_mm: [40, 40, 60, 60],
        start_mm: [60, 50], outward_mm: [1, 0],
      }],
      child_outers: [{
        bbox_mm: [42, 42, 58, 58], perimeter_mm: 50.265, shrink: 6.283,
        start_mm: [58, 50], collapse_mm: collapse,
        ...(bands !== undefined ? { collapse_bands_mm: bands as [number, number][] } : {}),
      }],
    },
  } as PlanInputLayer;
}

function multiLayer(collapse: number, bands?: unknown): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 4800, perimeter_mm: 400, min_width_mm: 40, depth_mm: 8,
      bbox_mm: [0, 0, 140, 40], shrink: 16, loop_count: 2, notches: [],
      loop_rings: [
        {
          perim_mm: 200, shrink: 8, notches: [], collapse_mm: collapse,
          ...(bands !== undefined ? { collapse_bands_mm: bands as [number, number][] } : {}),
        },
        { perim_mm: 200, shrink: 8, notches: [], collapse_mm: 20 },
      ],
    },
  } as PlanInputLayer;
}

describe("band consumers", () => {
  test("finish child: collapse 1.0 band [3,3.5] charges at toolR 3.175", () => {
    const skipped = estFinish(childLayer(1.0), tool, st);
    const banded = estFinish(childLayer(1.0, [[3, 3.5]]), tool, st);
    expect(banded).toBeGreaterThan(skipped + 1);
    expect(banded).toBeCloseTo(estFinish(childLayer(9999), tool, st), 6);
  });
  test("finish multi-loop: vanishing loop in band charges", () => {
    // Banded prices the normal two-loop contour (== both
    // loops collapse 20); the unbanded vanishing loop
    // prices the vanish-step-edge rescue bound instead
    // (F composition), which stands above it here.
    const banded = estFinish(multiLayer(1.0, [[3, 3.5]]), tool, st);
    expect(banded).toBeCloseTo(estFinish(multiLayer(20), tool, st), 6);
    expect(estFinish(multiLayer(1.0), tool, st)).toBeGreaterThan(banded);
  });
  test("pocket multi-loop tail/entry: band at genWallOff charges", () => {
    const skipped = estPocket(multiLayer(1.0), tool, st, null, 0);
    const banded = estPocket(multiLayer(1.0, [[3, 3.5]]), tool, st, null, 0);
    expect(banded).toBeGreaterThan(skipped + 1);
  });
  test("hostile bands ignored: price as absent, bounded finite", () => {
    const absent = estFinish(childLayer(1.0), tool, st);
    for (const bands of [
      "bogus", 42, null, [[NaN, 9]], [[-1, 9]], [[9, 3]], [[3, Infinity]],
      [[3]], [["3", 3.5]], Array.from({ length: 500 }, () => [100, 101]),
    ]) {
      const v = estFinish(childLayer(1.0, bands), tool, st);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(absent, 6);
    }
  });
  test("cross-shift: stored pre-fix record (9999, no bands) unchanged, repeat identical", () => {
    const stored = childLayer(9999);
    const a = estFinish(stored, tool, st);
    const b = estFinish(JSON.parse(JSON.stringify(stored)), tool, st);
    expect(a).toBeCloseTo(21.710, 3);
    expect(b).toBe(a);
    const storedMulti = multiLayer(9999);
    expect(estPocket(storedMulti, tool, st, null, 0))
      .toBe(estPocket(JSON.parse(JSON.stringify(storedMulti)), tool, st, null, 0));
  });
});
