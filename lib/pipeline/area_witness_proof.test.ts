// Area-witness shape proof at island admission
// (v426areawitnessproof, angleshapeproof §4.1 residual).
//
// estPocketIsland admits a rectangular outer proven by
// [90x4] + perim == 2(W+H) + shrink == 8 + corner start,
// and a circular outer by [] (the circular cross-field
// proof is the angleshapeproof slice, not in this tree).
// A record falsified consistently in every one of those
// fields still admits the wrong ring model: [90x4] + rect
// perim/shrink/start on a square bbox with a circle's area
// prices the rectangle 57.964447, and [] + circle fields
// with a rectangle's area prices the circle 34.309426.
// Only area_mm2 disagrees — the island branch never reads
// it (census: every area value prices byte-identical on
// base, NaN/huge included via the descriptor guard).
//
// Census of legit area conventions (battery log §0):
// classifier area is the OUTER densified poly area, island
// NOT subtracted (rect W*H exact; lone circle a 12-gon,
// wireSamplePoints perEdge=12, area 3R^2 = 0.75*bbox — the
// container Ø60 record's 2700); hand/stored fixtures carry
// outer-minus-island true area (rect 4800-pi*225, circle
// pi*(900-225)); merged child pockets sum their outer area
// in. Absent area and area 0 (the classifier's empty-poly
// value) carry no witness. The witness interval therefore
// spans [outerMin - islandArea, outerMax + childBboxSum]
// with outer rect [W*H, W*H], circle [0.75*W*H, pi/4*W*H],
// island area shape-proven from its perim/bbox (circle
// pi*(iw/2)^2, rect iw*ih, unknown iw*ih), 1% tolerance
// (hand rounding). Separation holds while the island is
// small against the bbox (here islA/W*H = 0.196 < 0.215);
// a bbox-filling island makes the conventions overlap and
// the witness is silent — pinned as a decision below.
//
// Run: bun test lib/pipeline/area_witness_proof.test.ts
import { describe, test, expect } from "bun:test";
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
const tool = makeEndmill(6.35, st);
const price = (l: PlanInputLayer) => estPocket(l, tool, st, null, 0, 0);
// The absent-field twin: the safe model a witness-refused
// form must refuse to, byte-identical (same area, so the
// MRR twin reads the same descriptor).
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

// Circle R30 / island circle R15, classifier-consistent.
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

// Square-rect claim on the circle's bbox/island.
function squareRect(area: number): PlanInputLayer {
  const l = circle();
  l.est.corner_angles_deg = [90, 90, 90, 90];
  l.est.perimeter_mm = 240;
  l.est.shrink = 8;
  l.est.start_mm = [20, 20];
  l.est.area_mm2 = area;
  return l;
}

describe("area witness proof (v426areawitnessproof)", () => {
  test("legit rect area conventions admitted byte-identical", () => {
    const cases: [string, (l: PlanInputLayer) => void][] = [
      ["hand outer-island 4093.142", () => {}],
      ["classifier outer 4800", (l) => (l.est.area_mm2 = 4800)],
      ["densified-island subtracted 4125", (l) => (l.est.area_mm2 = 4800 - 675)],
      ["integer-rounded 4093", (l) => (l.est.area_mm2 = 4093)],
      ["area absent", (l) => delete l.est.area_mm2],
      ["area 0 (empty-poly value)", (l) => (l.est.area_mm2 = 0)],
    ];
    for (const [name, mut] of cases) {
      const l = rect();
      mut(l);
      expect(price(l), name).toBeCloseTo(84.864907, 6);
    }
  });

  test("legit circle area conventions admitted byte-identical", () => {
    const cases: [string, (l: PlanInputLayer) => void][] = [
      ["hand outer-island pi*675", () => {}],
      // The container Ø60 classifier record: 12-gon area.
      ["classifier densified 2700", (l) => (l.est.area_mm2 = 2700)],
      ["true outer pi*900", (l) => (l.est.area_mm2 = Math.PI * 900)],
      ["densified both 2025", (l) => (l.est.area_mm2 = 2700 - 675)],
      ["integer-rounded 2121", (l) => (l.est.area_mm2 = 2121)],
      ["area absent", (l) => delete l.est.area_mm2],
      ["area 0 (empty-poly value)", (l) => (l.est.area_mm2 = 0)],
    ];
    for (const [name, mut] of cases) {
      const l = circle();
      mut(l);
      expect(price(l), name).toBeCloseTo(34.309426, 6);
    }
  });

  test("legit square rect / rect island / child forms admitted", () => {
    expect(price(squareRect(3600 - Math.PI * 225))).toBeCloseTo(57.964447, 6);
    expect(price(squareRect(3600))).toBeCloseTo(57.964447, 6);
    const islRect = rect();
    islRect.est.islands = [
      { perim_mm: 100, bbox_mm: [35, 40, 65, 60], start_mm: [65, 50], outward_mm: [1, 0] },
    ];
    islRect.est.area_mm2 = 4800 - 600;
    expect(price(islRect)).toBeCloseTo(72.865162, 6);
    islRect.est.area_mm2 = 4800;
    expect(price(islRect)).toBeCloseTo(72.865162, 6);
    // Classifier merged area sums the child pocket's outer
    // area in (densified circle child 300 on the 2700).
    const child = circle();
    child.est.child_outers = [
      { bbox_mm: [40, 40, 60, 60], perimeter_mm: 62.832, shrink: 6.283, start_mm: [60, 50], collapse_mm: 10.001 },
    ];
    child.est.area_mm2 = 2700 + 300;
    expect(price(child)).toBeCloseTo(39.491167, 6);
  });

  // RED on base: the all-fields-consistent falsifications
  // admit the wrong ring model instead of refusing.
  const falsified: [string, () => PlanInputLayer][] = [
    ["rect claim, circle hand area pi*675", () => squareRect(Math.PI * 675)],
    ["rect claim, densified circle area 2700", () => squareRect(2700)],
    ["rect 80x60 claim, circle area 2700", () => { const l = rect(); l.est.area_mm2 = 2700; return l; }],
    ["circle claim, rect hand area 3600-pi*225", () => { const l = circle(); l.est.area_mm2 = 3600 - Math.PI * 225; return l; }],
    ["circle claim, rect classifier area 3600", () => { const l = circle(); l.est.area_mm2 = 3600; return l; }],
    ["circle claim + child, rect area 3600", () => {
      const l = circle();
      l.est.child_outers = [
        { bbox_mm: [40, 40, 60, 60], perimeter_mm: 62.832, shrink: 6.283, start_mm: [60, 50], collapse_mm: 10.001 },
      ];
      l.est.area_mm2 = 3600;
      return l;
    }],
    ["rect claim, tiny area 100", () => squareRect(100)],
    ["circle claim, tiny area 100", () => { const l = circle(); l.est.area_mm2 = 100; return l; }],
  ];
  for (const [name, make] of falsified) {
    test(`falsified ${name}: refuses to absent-field twin`, () => {
      const l = make();
      expect(Number.isFinite(price(l))).toBe(true);
      expect(price(l)).toBe(twin(l));
    });
  }

  test("tolerance boundary: 1% band admits, outside refuses", () => {
    // Circle upper bound pi/4*3600 = 2827.433; +1% = 2855.7.
    const inC = circle();
    inC.est.area_mm2 = 2855;
    expect(price(inC)).toBeCloseTo(34.309426, 6);
    const outC = circle();
    outC.est.area_mm2 = 2860;
    expect(price(outC)).toBe(twin(outC));
    // Rect lower bound 3600-pi*225 = 2893.142; -1% = 2864.2.
    expect(price(squareRect(2865))).toBeCloseTo(57.964447, 6);
    const outR = squareRect(2860);
    expect(price(outR)).toBe(twin(outR));
  });

  test("hostile area bounded: NaN/huge/negative via descriptor guard", () => {
    // The guard replaces implausible area with the bbox area:
    // rect claim reads its classifier area (admitted, legit
    // pin); circle claim reads 3600, witness-refused to the
    // twin. Finite either way, never invented.
    for (const a of [NaN, Infinity, -Infinity, -5, 1e9]) {
      const c = circle();
      c.est.area_mm2 = a;
      expect(Number.isFinite(price(c)), `circle area ${a}`).toBe(true);
      expect(price(c), `circle area ${a}`).toBe(twin(c));
      const r = rect();
      r.est.area_mm2 = a;
      expect(price(r), `rect area ${a}`).toBeCloseTo(84.864907, 6);
    }
  });

  // Decision pin: a bbox-filling island (R28 in R30) makes
  // the hand/classifier conventions overlap the other
  // shape's area — the witness cannot separate and stays
  // silent rather than false-refusing legit records.
  test("decision: big-island overlap admits (witness silent)", () => {
    const big = (l: PlanInputLayer) => {
      l.est.islands = [
        { perim_mm: 175.929, bbox_mm: [22, 22, 78, 78], start_mm: [78, 50], outward_mm: [1, 0] },
      ];
      return l;
    };
    const c = big(circle());
    c.est.area_mm2 = Math.PI * (900 - 784);
    expect(price(c)).toBeCloseTo(13.919307, 6);
    c.est.area_mm2 = 2700;
    expect(price(c)).toBeCloseTo(13.919307, 6);
    const r = big(squareRect(2700));
    expect(price(r)).toBe(price(big(squareRect(3600))));
  });

  // Cross-shift: a stored falsified record carried across
  // runs (JSON round-trip) refuses on every read; a merged
  // two-loop record keeps the twin; no state between calls.
  test("cross-shift: JSON round-trip + repeat reads + merged loops", () => {
    const stored = JSON.parse(JSON.stringify(squareRect(2700))) as PlanInputLayer;
    expect(price(stored)).toBe(twin(stored));
    expect(price(stored)).toBe(price(stored));
    const legit = JSON.parse(JSON.stringify(circle())) as PlanInputLayer;
    legit.est.area_mm2 = 2700;
    expect(price(legit)).toBeCloseTo(34.309426, 6);
    const merged = circle();
    merged.est.loop_count = 2;
    merged.est.area_mm2 = 3600;
    expect(price(merged)).toBe(twin(merged));
  });
});
