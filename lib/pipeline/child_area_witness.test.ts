// Child-sum area-witness tightening (v426childareawitness,
// areawitnessproof §4.3 residual).
//
// The queued area-witness gate admits a circle claim with
// area up to pi/4*W*H + childBboxSum: merged child pockets
// sum their outer area into area_mm2, bounded by their bbox
// areas. Census (battery log §0): the bbox bound overstates
// a round child's contribution by 4/pi — a child outline's
// true (and densified) area is bounded by the isoperimetric
// bound perim^2/(4*pi), exact for a circle child
// (pi/4*bbox), while a rect child's bbox binds first. The
// sound child bound is min(bboxArea, perim^2/(4*pi)) per
// child. Legit conventions censused: classifier merged
// (outer densified + child densified), hand net (outer true
// - island + child true), hand gross (outer true + child
// true, island not subtracted — the circular_assign
// fixture's pi*1600 form), absent/0 area. Gross is the max,
// so the upper witness is outerHi + childIsoBound; no
// island subtraction is sound at the upper end. A large
// child's legit gross area genuinely reaches a falsified
// rect's net area (Ø20 child: gross 3141.6 > rect net
// 2893.1) — the witness is silent there by decision,
// pinned below; it separates only where the tightened
// bound leaves a gap the bbox bound hid (Ø28 circle child
// hiding rect classifier area 3600; Ø20 child area 3200 in
// the bbox-only band (3141.6, 3227.4]).
//
// This gate is the upper half only and composes with the
// queued areawitnessproof interval gate (its lower bound
// plus this tighter upper bound; either gate refusing
// refuses to the absent-field twin).
//
// Run: bun test lib/pipeline/child_area_witness.test.ts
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
const twin = (l: PlanInputLayer) => {
  const c = structuredClone(l);
  delete c.est.corner_angles_deg;
  return price(c);
};

// Circle R30 / island circle R15, optional centred child.
function circle(childD: number | null, area: number, kind: "circle" | "rect" = "circle"): PlanInputLayer {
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
      islands: [
        { perim_mm: 94.248, bbox_mm: [35, 35, 65, 65], start_mm: [65, 50], outward_mm: [1, 0] },
      ],
      start_mm: [80, 50],
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
  if (childD !== null) {
    const c = 50 - childD / 2;
    (l.est as unknown as Record<string, unknown>).child_outers = [
      kind === "circle"
        ? {
            bbox_mm: [c, c, c + childD, c + childD],
            perimeter_mm: Math.round(Math.PI * childD * 1000) / 1000,
            shrink: 6.283,
            start_mm: [c + childD, 50],
            collapse_mm: childD / 2 + 0.001,
          }
        : {
            bbox_mm: [c, c, c + childD, c + childD],
            perimeter_mm: 4 * childD,
            shrink: 8,
            start_mm: [c, c],
            collapse_mm: childD / 2 + 0.001,
          },
    ];
  }
  return l;
}

describe("child area witness (v426childareawitness)", () => {
  test("legit child area conventions admitted byte-identical", () => {
    // Ø20 circle child, price pin 39.491167 on base.
    const cases: [string, number][] = [
      ["classifier merged 2700+300", 3000],
      ["hand net pi*675+pi*100", Math.PI * 675 + Math.PI * 100],
      ["hand gross pi*900+pi*100", Math.PI * 900 + Math.PI * 100],
      ["absent-equivalent 0", 0],
    ];
    for (const [name, area] of cases) {
      expect(price(circle(20, area)), name).toBeCloseTo(39.491167, 6);
    }
    const absent = circle(20, 3000);
    delete absent.est.area_mm2;
    expect(price(absent)).toBeCloseTo(39.491167, 6);
    // Rect child: bbox bound binds (iso 509 > bbox 400),
    // gross pi/4*3600+400 admitted at its pin.
    expect(price(circle(20, (Math.PI / 4) * 3600 + 400, "rect"))).toBeCloseTo(40.977942, 6);
    // Ø28 circle child legit gross pi/4*3600+pi*196.
    expect(price(circle(28, (Math.PI / 4) * 3600 + Math.PI * 196))).toBeCloseTo(43.740985, 6);
  });

  // RED on base: area inside the bbox widening but past the
  // isoperimetric child bound admits the circle ring model.
  const falsified: [string, () => PlanInputLayer][] = [
    ["Ø28 circle child hiding rect classifier area 3600", () => circle(28, 3600)],
    ["Ø20 circle child, area 3200 in bbox-only band", () => circle(20, 3200)],
    ["rect child 20x20, area 3600 past gross bound", () => circle(20, 3600, "rect")],
    ["no child, rect area 3600 (upper witness)", () => circle(null, 3600)],
  ];
  for (const [name, make] of falsified) {
    test(`falsified ${name}: refuses to absent-field twin`, () => {
      const l = make();
      expect(Number.isFinite(price(l))).toBe(true);
      expect(price(l)).toBe(twin(l));
    });
  }

  test("tolerance boundary: 1% band admits, outside refuses", () => {
    // Ø20 tight hi pi/4*3600+pi*100 = 3141.593; +1% = 3173.0.
    expect(price(circle(20, 3170))).toBeCloseTo(39.491167, 6);
    const out = circle(20, 3180);
    expect(price(out)).toBe(twin(out));
  });

  // Decision pin: a large child's legit gross area overlaps
  // the falsified rect net area — witness silent, never a
  // false refusal of the legit gross record above.
  test("decision: Ø20 child rect-net area 2893.142 admits (overlap)", () => {
    expect(price(circle(20, 3600 - Math.PI * 225))).toBeCloseTo(39.491167, 6);
  });

  test("hostile area/child bounded: finite, twin or legit pin", () => {
    // Descriptor guard reads hostile area as bbox area 3600:
    // past the tight bound, witness-refused to the twin.
    for (const a of [NaN, Infinity, -Infinity, -5, 1e9]) {
      const l = circle(20, a);
      expect(Number.isFinite(price(l)), `area ${a}`).toBe(true);
      expect(price(l), `area ${a}`).toBe(twin(l));
    }
    // Hostile child records refuse whole-entry (plausibility)
    // to the twin, never throw, never invent a bound.
    const muts: [string, (l: PlanInputLayer) => void][] = [
      ["child perim NaN", (l) => ((l.est.child_outers![0] as unknown as Record<string, unknown>).perimeter_mm = NaN)],
      ["child perim huge", (l) => ((l.est.child_outers![0] as unknown as Record<string, unknown>).perimeter_mm = 1e9)],
      ["child bbox inverted", (l) => ((l.est.child_outers![0] as unknown as Record<string, unknown>).bbox_mm = [60, 60, 40, 40])],
      ["child_outers non-array", (l) => ((l.est as unknown as Record<string, unknown>).child_outers = {})],
    ];
    for (const [name, mut] of muts) {
      const l = circle(20, 3600);
      mut(l);
      expect(Number.isFinite(price(l)), name).toBe(true);
      expect(price(l), name).toBe(twin(l));
    }
  });

  // Cross-shift: stored falsified record carried across runs
  // (JSON round-trip) refuses on every read; legit stored
  // record admitted; repeat reads identical, no state.
  test("cross-shift: JSON round-trip + repeat reads", () => {
    const stored = JSON.parse(JSON.stringify(circle(28, 3600))) as PlanInputLayer;
    expect(price(stored)).toBe(twin(stored));
    expect(price(stored)).toBe(price(stored));
    const legit = JSON.parse(
      JSON.stringify(circle(20, Math.PI * 900 + Math.PI * 100)),
    ) as PlanInputLayer;
    expect(price(legit)).toBeCloseTo(39.491167, 6);
    expect(price(legit)).toBe(price(legit));
  });
});
