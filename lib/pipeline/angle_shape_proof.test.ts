// Cross-field shape proof at island admission
// (v426angleshapeproof, ringfeedangles §4.2 residual).
//
// estPocketIsland admits two outer shapes by
// corner_angles_deg: four 90s (rectangular — proven against
// perim == 2(W+H), shrink == 8, corner start) and []
// (circular — proven against NOTHING). A [] on a rectangular
// record prices the circular ring model (67.849 on the
// 80x60 / island-R15 record whose rectangular price is
// 84.865 and whose absent-field MRR fallback is 63.922 on
// this base): the caps guard bogus angle FORMS, not
// geometry. Census (battery log §0): every single-field
// falsification of a circular record still admits today
// (rect perim 42.893, shrink 8 32.529, corner start 34.980,
// centre start 35.167, 60x40 bbox 34.309 byte-identical to
// the legit circle), and NaN start prices NaN. The
// rectangular side already refuses every single-field
// falsification to the absent-field twin.
//
// M2: the circular admission proves the shape from the
// record the way the rectangular one does — square bbox,
// perim ~= pi*W, shrink ~= 2*pi, start on the bbox circle —
// refusing impossible forms to the absent-field (MRR)
// model. Tolerances are wide against the rect/circle gaps
// (perim 4W vs pi*W, shrink 8 vs 2*pi, corner start at
// R*sqrt2) so hand-rounded legit records (integer perim,
// 3dp bbox) stay admitted byte-identical. A record falsified
// consistently in ALL named fields ([90x4] + rect
// perim/shrink/start on a square bbox, circle area) is
// indistinguishable from a square rectangle in those fields
// and still admits — pinned below as the decision record;
// the area / loop_rings witness is the filed residual.
//
// Run: bun test lib/pipeline/angle_shape_proof.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  ringFeedFactor,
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
const tool = makeEndmill(6.35, st);
const price = (l: PlanInputLayer) => estPocket(l, tool, st, null, 0, 0);
// The absent-field twin: the safe model an impossible form
// must refuse to, byte-identical.
const twin = (l: PlanInputLayer) => {
  const c = structuredClone(l);
  delete c.est.corner_angles_deg;
  return price(c);
};

// Rect 80x60 / island circle R15, classifier-consistent.
function rect(): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 80 * 60 - Math.PI * 225,
      perimeter_mm: 280,
      min_width_mm: 60,
      depth_mm: 3,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [10, 20, 90, 80],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        { perim_mm: 94.248, bbox_mm: [35, 35, 65, 65], start_mm: [65, 50], outward_mm: [1, 0] },
      ],
      start_mm: [10, 20],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

// Circle R30 / island circle R15, classifier-consistent
// (3dp perim/shrink, east start).
function circle(): PlanInputLayer {
  const l = rect();
  l.est.corner_angles_deg = [];
  l.est.bbox_mm = [20, 20, 80, 80];
  l.est.perimeter_mm = 188.496;
  l.est.shrink = 6.283;
  l.est.area_mm2 = Math.PI * (900 - 225);
  l.est.start_mm = [80, 50];
  return l;
}

describe("angle shape proof (v426angleshapeproof)", () => {
  test("legit rect / circle admitted byte-identical", () => {
    expect(price(rect())).toBeCloseTo(84.864907, 6);
    expect(price(circle())).toBeCloseTo(34.309426, 6);
  });

  test("legit circle variants stay admitted (hand rounding, start anywhere on circle)", () => {
    const cases: [string, (l: PlanInputLayer) => void, number][] = [
      ["perim integer-rounded 188", (l) => (l.est.perimeter_mm = 188), 34.226762],
      ["shrink 6.28", (l) => (l.est.shrink = 6.28), 34.312537],
      // Legacy stored form: pre-slice-6 loopShrink read a
      // circle's 12-gon per-vertex sum 6.431 (the real
      // annulus record); current emission is 2*pi.
      ["legacy shrink 6.431", (l) => (l.est.shrink = 6.431), 34.155928],
      ["bbox 3dp H 60.001", (l) => (l.est.bbox_mm = [20, 20, 80, 80.001]), 34.309426],
      ["north start", (l) => (l.est.start_mm = [50, 80]), 34.81766],
      [
        "diagonal start on circle",
        (l) => (l.est.start_mm = [50 + 30 / Math.SQRT2, 50 + 30 / Math.SQRT2]),
        34.575552,
      ],
      ["classifier densified area 2700", (l) => (l.est.area_mm2 = 2700), 34.309426],
      ["area absent", (l) => delete l.est.area_mm2, 34.309426],
    ];
    for (const [name, mut, pin] of cases) {
      const l = circle();
      mut(l);
      expect(price(l), name).toBeCloseTo(pin, 6);
    }
  });

  // RED on base: each impossible [] form prices the circular
  // model (or NaN) instead of refusing to the twin.
  const impossible: [string, () => PlanInputLayer][] = [
    ["[] on rect record", () => { const l = rect(); l.est.corner_angles_deg = []; return l; }],
    ["[] square-rect fields", () => { const l = circle(); l.est.perimeter_mm = 240; l.est.shrink = 8; l.est.start_mm = [20, 20]; return l; }],
    ["[] rect perim only", () => { const l = circle(); l.est.perimeter_mm = 240; return l; }],
    ["[] shrink 8 only", () => { const l = circle(); l.est.shrink = 8; return l; }],
    ["[] corner start only", () => { const l = circle(); l.est.start_mm = [20, 20]; return l; }],
    ["[] centre start only", () => { const l = circle(); l.est.start_mm = [50, 50]; return l; }],
    ["[] bbox 60x40", () => { const l = circle(); l.est.bbox_mm = [20, 30, 80, 70]; return l; }],
    ["[] ellipse perim/bbox", () => { const l = circle(); l.est.bbox_mm = [20, 30, 80, 70]; l.est.perimeter_mm = 158.7; l.est.start_mm = [80, 50]; return l; }],
    ["{length:0} on rect fields", () => { const l = rect(); l.est.corner_angles_deg = { length: 0 } as never; return l; }],
    ["[] NaN start", () => { const l = circle(); l.est.start_mm = [NaN, 50]; return l; }],
    ["[] NaN bbox", () => { const l = circle(); l.est.bbox_mm = [NaN, 20, 80, 80]; return l; }],
    ["[] NaN perim", () => { const l = circle(); l.est.perimeter_mm = NaN; return l; }],
    ["[] huge perim", () => { const l = circle(); l.est.perimeter_mm = 1e9; return l; }],
    ["[] triangle shrink 10.392", () => { const l = circle(); l.est.shrink = 10.392; return l; }],
    ["[] shrink 4 below 2pi", () => { const l = circle(); l.est.shrink = 4; return l; }],
    ["[] shrink 0", () => { const l = circle(); l.est.shrink = 0; return l; }],
  ];
  for (const [name, make] of impossible) {
    test(`impossible ${name}: refuses to absent-field twin`, () => {
      const l = make();
      expect(Number.isFinite(price(l))).toBe(true);
      expect(price(l)).toBe(twin(l));
    });
  }

  test("absent-field twins pinned on this base (rect 63.922 / circle 35.167)", () => {
    expect(twin(rect())).toBeCloseTo(63.922436, 6);
    expect(twin(circle())).toBeCloseTo(35.167318, 6);
  });

  // The rectangular proof already refuses single-field
  // falsifications; pinned so the circular proof lands
  // symmetric, not by weakening the rect side.
  const rectFalsified: [string, (l: PlanInputLayer) => void][] = [
    ["perim circular", (l) => (l.est.perimeter_mm = 251.327)],
    ["shrink circular", (l) => (l.est.shrink = 6.283)],
    ["start edge-midpoint", (l) => (l.est.start_mm = [50, 20])],
    ["three corners", (l) => (l.est.corner_angles_deg = [90, 90, 90])],
    ["parallelogram angles", (l) => (l.est.corner_angles_deg = [80, 100, 80, 100])],
    ["NaN angles", (l) => (l.est.corner_angles_deg = [NaN, NaN, NaN, NaN])],
    ["5000-entry angle array", (l) => (l.est.corner_angles_deg = Array(5000).fill(90))],
  ];
  for (const [name, mut] of rectFalsified) {
    test(`rect falsified ${name}: twin`, () => {
      const l = rect();
      mut(l);
      expect(price(l)).toBe(twin(l));
    });
  }

  // Decision pin superseded (suite-debt chunk L): the area
  // witness (v426areawitnessproof, angleshapeproof §4.1)
  // landed after this pin — both fully-falsified forms now
  // refuse to the absent-field twin exactly.
  test("decision: [90x4] + rect perim/shrink/start, circle area refuses to twin", () => {
    const l = circle();
    l.est.corner_angles_deg = [90, 90, 90, 90];
    l.est.perimeter_mm = 240;
    l.est.shrink = 8;
    l.est.start_mm = [20, 20];
    expect(price(l)).toBe(twin(l));
    expect(price(l)).toBeCloseTo(36.702402, 6);
  });
  test("decision: [] + circle perim/shrink/start, rect area refuses to twin", () => {
    const l = circle();
    l.est.area_mm2 = 3600 - Math.PI * 225;
    expect(price(l)).toBe(twin(l));
    expect(price(l)).toBeCloseTo(45.305987, 6);
  });

  // Composition pin: degenerate / large-plausible shrink is
  // shrinkguard's domain (Steiner / trimmed-Steiner pricing
  // on the island model, byte-identical to base) — the shape
  // proof does not pre-empt it. Shrink 20 (sharp-corner
  // polygon band above the proof's cap, below the trimmed
  // threshold for this tool) still prices as-is: residual
  // filed in the battery log §4.
  test("standing: degenerate/large shrink keeps shrinkguard pricing", () => {
    for (const [s, pin] of [
      [NaN, 34.309234],
      [-6.283, 34.309234],
      [124.066, 34.309234],
      [20, 20.996387],
    ] as [number, number][]) {
      const l = circle();
      l.est.shrink = s;
      expect(price(l)).toBeCloseTo(pin, 6);
    }
  });

  test("poly outline legit angles: island twin, ring feed factor stands", () => {
    const l = circle();
    l.est.corner_angles_deg = [120, 120, 120, 120, 120, 120];
    l.est.shrink = 6.928;
    expect(price(l)).toBe(twin(l));
    expect(ringFeedFactor(l)).toBeCloseTo(1.154701, 6);
    expect(ringFeedFactor(rect())).toBeCloseTo(Math.SQRT2, 9);
    expect(ringFeedFactor(circle())).toBe(1.0);
  });

  // Cross-shift: a stored record carried across runs (JSON
  // round-trip) and a merged two-loop record price the same
  // safe model on every read; no state rides between calls.
  test("cross-shift: JSON round-trip + repeat reads + merged loops", () => {
    const l = rect();
    l.est.corner_angles_deg = [];
    const stored = JSON.parse(JSON.stringify(l)) as PlanInputLayer;
    expect(price(stored)).toBe(twin(stored));
    expect(price(stored)).toBe(price(stored));
    const merged = circle();
    merged.est.loop_count = 2;
    expect(price(merged)).toBe(twin(merged));
  });
});
