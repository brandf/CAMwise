// Unproven-shape island circle claim (v426islandunknownshape,
// bigislandoverlap §4.3 / areawitnessproof §4.2 residual).
//
// A rect outer claim already refuses an island whose shape
// the record does not prove (perim/bbox neither circle
// pi*iw nor rect 2(iw+ih)); a circle claim (angles []) admits
// any plausible island and, on base, estPocketIsland never
// reads area_mm2 at all — a rect classifier area 3600, a
// rect hand area, or a continuum area inconsistent with the
// island record all price the circle ring model (diamond
// island 56x56: 12.750249 for every area, twin 54.582344 at
// 3600). The proven-shape witnesses cannot run here: the
// discrete convention points need islA, and an unproven
// shape's area is not a point.
//
// Census (battery log §0): islA is still bounded above by
// the record alone — islA <= iw*ih (bbox) and islA <=
// perim^2/(4*pi) (isoperimetric), the latter inflated 3% for
// a densified-polygon perim reading (12-gon chord/arc
// 0.9886, squared 0.977). No positive lower bound exists:
// a thin diagonal band / cross spans the bbox with area
// -> 0 at comparable perim, so islA ranges over
// (0, islAmax] and the circle claim's legit areas form the
// continuum [0.75*W*H-islAmax, pi/4*W*H+childBboxSum]
// (classifier densified outer, true outer, hand/densified/
// mixed outer-minus-island; merged children add their outer
// areas, bounded by child bbox areas, and only widen the
// top). That interval is the witness: outside it (1%
// tolerance) the claim refuses to the absent-field twin;
// inside it a rect hand area 3600-islA with islA large is
// information-theoretically indistinguishable from a
// circle hand area (both islA readings in (0, islAmax]) and
// stays admitted by decision — a producer area-convention
// flag is the only separator there. Proven circle/rect
// islands are byte-identical (their point/interval gates
// own them at stack); absent area and area 0 carry no
// witness. Hostile area reads the descriptor guard's bbox
// area and refuses like 3600.
//
// Run: bun test lib/pipeline/island_unknown_shape.test.ts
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

type Island = {
  perim_mm: number;
  bbox_mm: [number, number, number, number];
  start_mm: [number, number];
  outward_mm: [number, number];
};
// Diamond s x s: perim 2*sqrt(2)*s, true area s^2/2 —
// neither circle (pi*s) nor rect (4s) perim.
const diamond = (s: number): Island => ({
  perim_mm: Math.round(2 * Math.SQRT2 * s * 1000) / 1000,
  bbox_mm: [50 - s / 2, 50 - s / 2, 50 + s / 2, 50 + s / 2],
  start_mm: [50 + s / 2, 50],
  outward_mm: [Math.SQRT1_2, Math.SQRT1_2],
});
// Ellipse 56x40: perim ~151.87 (Ramanujan), area pi*28*20.
const ellipse: Island = {
  perim_mm: 151.87,
  bbox_mm: [22, 30, 78, 70],
  start_mm: [78, 50],
  outward_mm: [1, 0],
};
// Rounded rect 56x56 r14: perim 199.965, area
// 3136-(4-pi)*196 = 2967.8; islAmax is the bbox area, so
// the lower bound is vacuous and only the top witnesses.
const rounded: Island = {
  perim_mm: 199.965,
  bbox_mm: [22, 22, 78, 78],
  start_mm: [78, 50],
  outward_mm: [1, 0],
};

// 60x60 bbox, circle claim = []+circle perim/shrink/start;
// rect claim = [90x4]+rect perim/shrink/corner start.
function rec(isl: Island, area?: number, shape: "circle" | "rect" = "circle"): PlanInputLayer {
  const l = {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: area,
      perimeter_mm: 188.496,
      min_width_mm: 60,
      depth_mm: 3,
      corner_angles_deg: [] as number[],
      bbox_mm: [20, 20, 80, 80],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [isl],
      start_mm: [80, 50],
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
  if (shape === "rect") {
    l.est.corner_angles_deg = [90, 90, 90, 90];
    l.est.perimeter_mm = 240;
    l.est.shrink = 8;
    l.est.start_mm = [20, 20];
  }
  if (area === undefined) delete l.est.area_mm2;
  return l;
}

describe("unproven-shape island circle-claim area witness (v426islandunknownshape)", () => {
  test("legit conventions admitted byte-identical (diamond/ellipse/rounded)", () => {
    // Diamond 56: islAmax = min(3136, 158.392^2/(4pi)*1.03)
    // = 2056.3, interval [643.7, 2827.4]. Classifier 2700,
    // true pi*900, hand pi*900-1568, mixed 2700-1568.
    for (const a of [2700, Math.PI * 900, Math.PI * 900 - 1568, 2700 - 1568]) {
      expect(price(rec(diamond(56), a)), `diamond ${a}`).toBeCloseTo(12.750249, 6);
    }
    // Ellipse: islAmax 1890.5, interval [809.5, 2827.4];
    // mixed 2700-pi*560 = 940.7 and densified-island hand
    // 2700-1680 = 1020 (12-gon ellipse area 6ab sin(pi/6))
    // both admit.
    for (const a of [2700, Math.PI * 900 - Math.PI * 560, 2700 - Math.PI * 560, 1020]) {
      expect(price(rec(ellipse, a)), `ellipse ${a}`).toBeCloseTo(12.315481, 6);
    }
    // Rounded rect: hand pi*900-2967.8 is negative-area
    // territory (island nearly fills the circle) — the
    // classifier/true points and mixed 2700-2967.8 < 0 are
    // not physical areas; 500 (circle hand islA 2327.4 <=
    // islAmax 3136) admits, lower bound vacuous.
    for (const a of [2700, Math.PI * 900, 500]) {
      expect(price(rec(rounded, a)), `rounded ${a}`).toBeCloseTo(15.521623, 6);
    }
    // Absent / 0 area carry no witness.
    expect(price(rec(diamond(56)))).toBeCloseTo(12.750249, 6);
    expect(price(rec(diamond(56), 0))).toBeCloseTo(12.750249, 6);
  });

  // RED on base: falsified forms outside the interval admit
  // the circle ring model instead of refusing to the twin.
  const falsified: [string, () => PlanInputLayer][] = [
    ["diamond56 rect classifier area 3600", () => rec(diamond(56), 3600)],
    ["diamond30 rect hand area 3600-450", () => rec(diamond(30), 3150)],
    ["ellipse rect classifier area 3600", () => rec(ellipse, 3600)],
    ["rounded rect classifier area 3600", () => rec(rounded, 3600)],
    ["diamond56 continuum 500 (below 643.7 floor)", () => rec(diamond(56), 500)],
    ["ellipse continuum 700 (below 809.5 floor)", () => rec(ellipse, 700)],
    ["diamond30 continuum 2000 (below 2109.9 floor)", () => rec(diamond(30), 2000)],
  ];
  for (const [name, make] of falsified) {
    test(`falsified ${name}: refuses to absent-field twin`, () => {
      const l = make();
      expect(Number.isFinite(price(l))).toBe(true);
      expect(price(l)).toBe(twin(l));
    });
  }

  test("tolerance boundary: 1% of the bound admits, past it refuses", () => {
    // Top pi/4*3600 = 2827.4, +1% = 2855.7.
    expect(price(rec(diamond(56), 2855))).toBeCloseTo(12.750249, 6);
    const outTop = rec(diamond(56), 2860);
    expect(price(outTop)).toBe(twin(outTop));
    // Floor 643.7, -1% = 637.3.
    expect(price(rec(diamond(56), 638))).toBeCloseTo(12.750249, 6);
    const outFloor = rec(diamond(56), 637);
    expect(price(outFloor)).toBe(twin(outFloor));
  });

  test("decision: overlap continuum admits (rect hand = circle hand reading)", () => {
    // Diamond56 rect hand 3600-1568 = 2032 and ellipse rect
    // hand 3600-pi*560 = 1840.7 sit inside the interval:
    // islA readings 2827.4-A / 2700-A are both in
    // (0, islAmax], so no area value separates the claims.
    expect(price(rec(diamond(56), 2032))).toBeCloseTo(12.750249, 6);
    expect(price(rec(ellipse, 3600 - Math.PI * 560))).toBeCloseTo(12.315481, 6);
    expect(price(rec(diamond(56), 2000))).toBeCloseTo(12.750249, 6);
  });

  test("child present: top widens by child bbox, floor stands", () => {
    const withChild = (a: number) => {
      const l = rec(diamond(56), a);
      (l.est as Record<string, unknown>).child_outers = [
        { bbox_mm: [40, 40, 60, 60], perimeter_mm: 62.832, shrink: 6.283, start_mm: [60, 50], collapse_mm: 10.001 },
      ];
      return l;
    };
    // Merged classifier 2700+pi*100 = 3014.2 and a merged
    // area inside [643.7, 2827.4+400] admit at the child
    // price; rect classifier 3600 still refuses (past
    // 3227.4+1%); the floor does not move (children only add
    // area), so 500 refuses with a child too.
    expect(price(withChild(3014.159))).toBeCloseTo(18.175539, 6);
    expect(price(withChild(3200))).toBeCloseTo(49.333000, 6);
    const outTop = withChild(3600);
    expect(price(outTop)).toBe(twin(outTop));
    const outFloor = withChild(500);
    expect(price(outFloor)).toBe(twin(outFloor));
  });

  test("proven-shape islands byte-identical (sibling gates own them)", () => {
    // Proven circle island R28 / rect island 40x40 carrying
    // rect classifier area 3600: silent here, priced as
    // today (big-island point gate refuses at stack).
    const circ: Island = { perim_mm: 175.929, bbox_mm: [22, 22, 78, 78], start_mm: [78, 50], outward_mm: [1, 0] };
    expect(price(rec(circ, 3600))).toBeCloseTo(54.582344, 6);
    const rectIsl: Island = { perim_mm: 160, bbox_mm: [30, 30, 70, 70], start_mm: [70, 50], outward_mm: [1, 0] };
    expect(price(rec(rectIsl, 3600))).toBeCloseTo(54.582344, 6); // cohort H: sibling area gates refuse
    // Rect claim + unproven island already refuses upstream.
    const l = rec(diamond(56), 2700, "rect");
    expect(price(l)).toBe(twin(l));
  });

  test("hostile area bounded: NaN/huge/negative/non-number via descriptor guard", () => {
    // Guard replaces implausible area with bbox area 3600,
    // which the witness refuses to the twin; finite always.
    for (const a of [NaN, Infinity, -Infinity, -5, 1e9, "x" as never]) {
      const l = rec(diamond(56), a);
      expect(Number.isFinite(price(l)), `area ${a}`).toBe(true);
      expect(price(l), `area ${a}`).toBe(twin(l));
    }
  });

  // Cross-shift: a stored falsified record carried across
  // runs (JSON round-trip) refuses on every read; a merged
  // two-loop record keeps the twin; no state between calls.
  test("cross-shift: JSON round-trip + repeat reads + merged loops", () => {
    const stored = JSON.parse(JSON.stringify(rec(diamond(56), 3600))) as PlanInputLayer;
    expect(price(stored)).toBe(twin(stored));
    expect(price(stored)).toBe(price(stored));
    const legit = JSON.parse(JSON.stringify(rec(diamond(56), 2700))) as PlanInputLayer;
    expect(price(legit)).toBeCloseTo(12.750249, 6);
    const merged = rec(diamond(56), 3600);
    merged.est.loop_count = 2;
    expect(price(merged)).toBe(twin(merged));
  });
});
