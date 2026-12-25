// estPocketIsland child ring sets ignore collapse_mm
// (steinerchild §4.4, v426islandcollapse).
//
// A child pocket nested inside an island is priced by the
// island branch as a second ring set: rings at wall offsets
// dK = wallOff + k*stepover while dK < bbox half-width, length
// perim - shrink*dK. The set never reads the child record's
// collapse_mm (v426steinerchild: the largest wall offset at
// which the child outline still forms a ring), so a wide-but-
// thin child whose rings vanish at the wall offset — or whose
// INNER rings vanish — is priced for rings the generator
// never flies. A circular vanishing child is already exact
// (bbox half-width IS its radius, so no ring starts); the gap
// is non-circular children, whose bbox half-width overstates
// the ring-forming offset.
//
// Measured §0 (battery_v426islandcollapse_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426islandcollapse/probe.ts,
// outer circle R40 / island R25 / child variants, EM6.35
// feed 30 plunge 10 stepover 2.54 stepdown 3, depth 3 one
// level, gap 5; generator toolpathsEnvelope, flown nominal
// feed/30 + plunge/10 + rapid/50, no-child est 48.969 /
// flown 48.769):
//   rect 20x6 child (P52 S8, collapse 3.026 <= wallOff
//     3.175): generator skips it (tool_too_large, no ring
//     fits at wall offset 3.175), flown incr 0; est incr
//     +3.245 (rings at d 3.175/5.715/8.255 priced, the last
//     at clamped length 0 plus its chain feed). Depth 8
//     (3 passes): est incr +10.075, flown still 0.
//   rect 20x8 (P56 S8, collapse 4.026): ring 0 forms
//     (30.600), ring 1 at d 5.715 vanishes; flown incr
//     3.405, est incr 3.644 — the vanished inner rings
//     over-price 0.239. Ring-0-only entry prices 3.132
//     (the rest is the branch's rapid model, not rings).
//   rect 20x20 (collapse 10.026) and circle R10 (collapse
//     10.001): every priced ring forms; est incr 6.507 /
//     5.382, flown 6.863 / 5.382 — unchanged by the cap.
//   circle R3 (collapse 3.001): est incr 0 already (bbox
//     radius bounds the set), flown 0, skipped.
// The ring-forming test is the loop_rings convention at each
// ring's own offset: a ring forms iff dK < collapse_mm
// (collapse <= genWallOff skips ring 0; pocketCuttingRings).
// wallOff carries allowance/overcut, so the cap is on dK,
// not toolR — the finish contour's collapse <= toolR test
// (estFinish) is the dK = toolR special case. Absent /
// non-finite collapse (stored/hand records) keeps today's
// bbox-bounded pricing, never invented; 9999 never binds.
//
// Run: bun test lib/pipeline/est_pocket_island_child_collapse.test.ts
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
// EM6.35: feed 30, plunge 10, stepover 2.54, stepdown 3.
const tool = makeEndmill(6.35, st);

type Child = {
  bbox_mm: [number, number, number, number];
  perimeter_mm: number;
  shrink: number;
  start_mm: [number, number];
  collapse_mm?: number;
};

const rect = (w: number, h: number, collapse?: number): Child => ({
  bbox_mm: [50 - w / 2, 50 - h / 2, 50 + w / 2, 50 + h / 2],
  perimeter_mm: 2 * (w + h),
  shrink: 8,
  start_mm: [50 + w / 2, 50],
  ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
});

const circ = (r: number, collapse?: number): Child => ({
  bbox_mm: [50 - r, 50 - r, 50 + r, 50 + r],
  perimeter_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [50 + r, 50],
  ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
});

// Outer R40 / island R25 as the classifier emits them; the
// child sits inside the island. Depth 3 = one level.
function layer(children: Child[] = [], depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75],
          start_mm: [75, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    },
  };
}

const incr = (
  children: Child[],
  t = tool,
  allowance = 0,
  overcut = 0,
  depth = 3,
) =>
  estPocket(layer(children, depth), t, st, null, allowance, overcut) -
  estPocket(layer([], depth), t, st, null, allowance, overcut);

describe("estPocketIsland: child rings cap at collapse_mm", () => {
  test("vanishing rect 20x6: no ring forms, prices nothing", () => {
    // Collapse 3.026 <= wallOff 3.175; generator skips the
    // child (tool_too_large), flown incr 0. Base est +3.245.
    expect(incr([rect(20, 6, 3.026)])).toBeCloseTo(0, 3);
  });

  test("vanishing rect 20x6 at depth 8: nothing at any level", () => {
    // 3 passes; base est incr +10.075, flown 0.
    expect(incr([rect(20, 6, 3.026)], tool, 0, 0, 8)).toBeCloseTo(0, 3);
  });

  test("inner rings vanish: rect 20x8 prices ring 0 only", () => {
    // Collapse 4.026: ring 0 at d 3.175 forms (30.600),
    // ring 1 at d 5.715 does not. Entry: feed
    // (hypot(30.6,3)+30.6)/30 + plunge 0.5 + retract 0.16
    // + horiz 21.35/50 = 3.132. Base 3.644, flown 3.405.
    expect(incr([rect(20, 8, 4.026)])).toBeCloseTo(3.132, 3);
  });

  test("forming children price as today", () => {
    // Every ring the bbox bound admits also forms
    // (d 3.175/5.715/8.255 < collapse): the cap must not
    // eat a real ring. Base = post-fix pins.
    expect(incr([rect(20, 20, 10.026)])).toBeCloseTo(6.507, 3);
    expect(incr([circ(10, 10.001)])).toBeCloseTo(5.382, 3);
  });

  test("circular vanishing child already prices nothing", () => {
    // Bbox half-width is the radius: no ring starts at
    // d 3.175 > R3. Collapse agrees (3.001); pin stands
    // with or without the field.
    expect(incr([circ(3, 3.001)])).toBeCloseTo(0, 3);
    expect(incr([circ(3)])).toBeCloseTo(0, 3);
  });

  test("absent collapse: stored record keeps bbox pricing", () => {
    // No collapse signal, never invented: rect 20x6 without
    // the field prices its bbox-bounded rings as today.
    expect(incr([rect(20, 6)])).toBeCloseTo(3.245, 3);
  });

  test("non-finite / never-collapse records price as today", () => {
    // NaN/Infinity are no signal; 9999 is the degenerate
    // never-collapses cap — none may cap a priced ring.
    expect(incr([rect(20, 6, Number.NaN)])).toBeCloseTo(3.245, 3);
    expect(incr([rect(20, 6, Number.POSITIVE_INFINITY)])).toBeCloseTo(3.245, 3);
    expect(incr([rect(20, 6, 9999)])).toBeCloseTo(3.245, 3);
  });

  test("collapse at the wall offset skips; just above forms ring 0", () => {
    // The loop_rings convention: a loop cuts iff collapse
    // > genWallOff. Equality (and a degenerate 0) price
    // nothing; 3.176 forms ring 0 only (26.600):
    // (hypot(26.6,3)+26.6)/30 + 0.5 + 0.16 + 21.35/50.
    expect(incr([rect(20, 6, 3.175)])).toBeCloseTo(0, 3);
    expect(incr([rect(20, 6, 0)])).toBeCloseTo(0, 3);
    expect(incr([rect(20, 6, 3.176)])).toBeCloseTo(2.866, 3);
  });

  test("allowance moves the wall offset past collapse", () => {
    // Rect 20x8 collapse 4.026 > toolR 3.175, but allowance
    // 1.0 puts wallOff at 4.175: ring 0 vanishes and the
    // child prices nothing (base +2.886). Allowance 0.5
    // (wallOff 3.675) forms ring 0 only (26.600 at d 3.675,
    // horiz 22.35/50): 2.886.
    expect(incr([rect(20, 8, 4.026)], tool, 1.0)).toBeCloseTo(0, 3);
    expect(incr([rect(20, 8, 4.026)], tool, 0.5)).toBeCloseTo(2.886, 3);
  });

  test("overcut pulls the wall offset inside collapse", () => {
    // Rect 20x6 collapse 3.026 < toolR, but overcut 0.5
    // puts wallOff at 2.665: ring 0 forms (30.680), ring 1
    // at d 5.205 vanishes. (hypot(30.68,3)+30.68)/30 + 0.5
    // + 0.16 + horiz 20.84/50 = 3.127. Base +3.642.
    expect(incr([rect(20, 6, 3.026)], tool, 0, 0.5)).toBeCloseTo(3.117, 3);
  });

  test("collapse is tool-relative: rect 20x6 forms under EM3.175", () => {
    // toolR 1.5875, stepover 1.27, stepdown 1.587, feed
    // 15.88, plunge 5.29, depth 3 = 2 levels. Rings at
    // d 1.5875/2.8575 form (< 3.026), d 4.1275 vanishes:
    // incr 14.856 (child entry both levels, its horiz from
    // the island contour end, plus the level-boundary
    // re-approach delta on the outer entry). Base prices
    // rings to d 9.2075: +19.284.
    expect(incr([rect(20, 6, 3.026)], makeEndmill(3.175, st)))
      .toBeCloseTo(14.856, 3);
  });

  test("two children: vanishing one adds nothing beside a forming one", () => {
    // The vanishing set contributes no entry, so the forming
    // circle child's increment is exactly its solo price
    // (horiz from the island contour unchanged). Base
    // prices both: +8.301.
    expect(incr([rect(20, 6, 3.026), circ(10, 10.001)]))
      .toBeCloseTo(5.382, 3);
  });
});

// v426steinerchildrough census (base 919b377): the brief's
// premise is already landed — v426islandcollapse (6546f5b,
// ancestor of base) caps child ring sets at collapse_mm, and
// the 12 pins above pass unchanged. The hostile remainder is
// exact-decimal equality at an INNER offset: dK is computed
// as wallOff + k*stepover in floats, so at k=2 with EM6.35
// dK = 3.175 + 2*2.54 = 8.254999999999999, a hair below the
// recorded collapse 8.255 (ceil-3dp, so the true collapse is
// at most the record) — the strict dK >= collapse test slips
// and prices ring 2's chain feed (clamped length 0 +
// stepover) at +0.085/level for a ring that cannot form.
// k=0/k=1 equality already breaks (the float sums land on
// the literal). Bogus-record behaviour is pinned as the
// decision: a finite negative collapse is a vanishing child
// (the estFinish collapse <= toolR reading), while a
// non-number stored value is no signal and keeps bbox
// pricing like an absent field. Composed with suite-debt
// chunk50 nested doctrine: child collapseMm is
// plausibleCollapse-gated (>= 0), so a negative record is
// no signal and prices the absent/bbox form.
describe("estPocketIsland child collapse: hostile records (steinerchildrough)", () => {
  test("inner equality at k=2 skips the ring (float dK slip)", () => {
    // Rect 20x8, collapse 8.255 = wallOff + 2*stepover
    // exactly in decimal: rings 0/1 form, ring 2 does not.
    // Ring-0 entry 3.132 + ring-1 chain (10.280+2.540)/30
    // = 3.559. Base prices ring 2's chain feed too: 3.644.
    expect(incr([rect(20, 8, 8.255)])).toBeCloseTo(3.559, 3);
  });

  test("inner equality at k=1 skips; just above forms", () => {
    // Collapse 5.715 = wallOff + stepover: ring 1 vanishes,
    // ring-0-only 3.132. Collapse 5.716 forms ring 1:
    // 3.132 + (10.280+2.540)/30 = 3.559.
    expect(incr([rect(20, 8, 5.715)])).toBeCloseTo(3.132, 3);
    expect(incr([rect(20, 8, 5.716)])).toBeCloseTo(3.559, 3);
  });

  test("finite negative collapse is no signal (chunk50 gate)", () => {
    // Impossible from the classifier (bisection >= 0);
    // plausibleCollapse refuses it, so bbox pricing stands
    // exactly as the absent/non-number forms (3.245).
    expect(incr([rect(20, 6, -1)])).toBeCloseTo(3.245, 3);
    expect(incr([rect(20, 6, 1e-9)])).toBeCloseTo(0, 3);
  });

  test("non-number stored collapse is no signal", () => {
    // Hand/stored JSON with a string/null collapse: not a
    // finite number, so bbox pricing stands as today (the
    // absent-field price), never coerced.
    const bogus = (v: unknown) =>
      rect(20, 6, v as number);
    expect(incr([bogus("3.026")])).toBeCloseTo(3.245, 3);
    expect(incr([bogus(null)])).toBeCloseTo(3.245, 3);
    expect(incr([bogus(true)])).toBeCloseTo(3.245, 3);
  });
});
