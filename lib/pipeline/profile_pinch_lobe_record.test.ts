// Pinch-form through-cut wires without min-width proof stay
// priced (v426pinchloberecord, profilevanishbundle §4.2 /
// profilehelicalvanish §4.3).
//
// Census on base 19d97c2 (probe.ts, offsetLoopAll = the
// generator's buildProfile primitive, lobe-inradius bisected
// on it, ceil 3 dp): kookabus P02 wires collapse
// 0.027/0.443/0.019/0.094, lobe-inradius 0.319/0.601/0.219/
// 0.293, minDims 2.078/4.049/1.438/2.067 — lobes 0 at EM1.59
// wallOff 0.794 (and overcut 0.709), but only loop 2 carries
// min-width proof (1.438 < 1.5875). P03 collapse 0.201,
// lobe-inradius 1.296, minDim 4.600 — lobes 1 at 0.794
// (flown). No collapse threshold separates P02 loop 1
// (0.443, vanishes) from P03 (0.201, flies); the lobe
// inradius does (0.601 <= 0.794 < 1.296). Synthetic forms:
// pinch lobes 1.2x4 neck 0.36 collapse 0.263 inradius 0.611
// minDim 4 (vanishes EM1.59); pinch lobes 4x4 collapse 1.091
// inradius 1.987 (flies EM1.59, vanishes EM6.35); diagonal
// strip width 1 collapse 0.525 inradius 0.510 minDim 20.707;
// notched 40x20 collapse 2.501 inradius 9.511 (lobes 2 at
// EM6.35); rect 6x20 inradius 3.011 (true 3 + ~0.01 sliver
// tolerance of offsetLoopAll — the record is an upper bound,
// ceil 3 dp, so lobe_inradius_mm <= wallOff is sound proof
// no lobe flies, and the (wallOff, wallOff+~0.011] sliver
// band stays priced).
//
// Fix form: classifier emits loop_rings[].lobe_inradius_mm
// on through-cut wires (conditional: only when it can prove
// something min-width cannot); estProfile drops the whole
// bundle (contour levels+bottom, helical delta, entry
// plunges, rapids, tab distribution over flying loops only,
// bottom reposition) for a wire with 0 <= lobe_inradius_mm
// <= wallOff on complete consistent records, collapse_mm
// <= wallOff and lobe_inradius_mm <= min_width_mm/2 + 0.011
// (geometric consistency). Absent/hostile/inconsistent
// records price as today. Composition: profilevanishbundle
// / profilehelicalvanish (READY, not in base) drop the same
// bundle on collapse+min-width proof — the stack must union
// the vanishing sets and subtract each wire once.
//
// Run: bun test lib/pipeline/profile_pinch_lobe_record.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { loopLobeInradiusMm, offsetLoopAll } from "../geometry/offset.ts";
import { loopPoints, type Loop, type Pt } from "../geometry/loops.ts";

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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const stOff = toolplanSettings(CFG);
stOff._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
const tool = makeEndmill(6.35, stOff); // feed 30, stepdown 3, wallOff 3.175
const tool159 = makeEndmill(1.5875, stOff); // wallOff 0.79375

type Ring = {
  perim_mm: number;
  shrink: number;
  notches: never[];
  collapse_mm: number;
  lobe_inradius_mm?: unknown;
};
// Pinch wire: perim 52, shrink 8, contour 26.6 at EM6.35,
// min_width 20 (no min-width proof), collapse 0.443 (P02
// loop-1 form), lobe inradius 2.0 <= wallOff 3.175.
const ABSENT = Symbol("absent");
const pinchRing = (lobe: unknown = 2.0, collapse = 0.443): Ring => ({
  perim_mm: 52,
  shrink: 8,
  notches: [],
  collapse_mm: collapse,
  ...(lobe === ABSENT ? {} : { lobe_inradius_mm: lobe }),
});
// Flown wire: contour 190 at EM6.35.
const flownRing = (): Ring => ({
  perim_mm: 209.949,
  shrink: 2 * Math.PI,
  notches: [],
  collapse_mm: 9999,
});

function layer(
  name: string,
  est: PlanInputLayer["est"],
  depth: number,
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

const pinchLoop = (mw = 20, start: [number, number] = [0, 0]) => ({
  min_width_mm: mw,
  perimeter_mm: 52,
  start_mm: start,
});
const flownLoop = (start: [number, number] = [10, 0]) => ({
  min_width_mm: 40,
  perimeter_mm: 209.949,
  start_mm: start,
});

// Two-wire through-cut: pinch + flown, starts 10 apart.
function twoWire(ring: Ring, depth = 6, mw = 20): PlanInputLayer {
  return layer(
    "THROUGH_CUT",
    {
      perimeter_mm: 261.949,
      loop_count: 2,
      shrink: 14.283,
      loop_rings: [ring, flownRing()] as never,
      loops: [pinchLoop(mw), flownLoop()],
    },
    depth,
  );
}
// The flown wire alone — the exact price a vanishing pinch
// wire must leave behind.
function flownOnly(depth = 6): PlanInputLayer {
  return layer(
    "THROUGH_CUT",
    {
      perimeter_mm: 209.949,
      loop_count: 1,
      shrink: 2 * Math.PI,
      loop_rings: [flownRing()] as never,
      loops: [flownLoop()],
    },
    depth,
  );
}

describe("geometry census: lobe inradius separates pinch forms", () => {
  const poly = (pts: Pt[]): Loop => ({
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({
      kind: "line" as const,
      p1: p,
      p2: pts[(i + 1) % pts.length]!,
    })),
  });
  test("pinchV lobes 0 at EM1.59, pinch lobes 2, notched lobes 2 at EM6.35", () => {
    const pinchV = poly([
      { x: 0, y: 0 }, { x: 1.2, y: 0 }, { x: 1.2, y: 1.82 },
      { x: 3, y: 1.82 }, { x: 3, y: 0 }, { x: 4.2, y: 0 },
      { x: 4.2, y: 4 }, { x: 3, y: 4 }, { x: 3, y: 2.18 },
      { x: 1.2, y: 2.18 }, { x: 1.2, y: 4 }, { x: 0, y: 4 },
    ]);
    expect(offsetLoopAll(pinchV, -0.79375).length).toBe(0);
    expect(offsetLoopAll(pinchV, -0.5).length).toBe(2);
    const pinch = poly([
      { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1.82 },
      { x: 6, y: 1.82 }, { x: 6, y: 0 }, { x: 10, y: 0 },
      { x: 10, y: 4 }, { x: 6, y: 4 }, { x: 6, y: 2.18 },
      { x: 4, y: 2.18 }, { x: 4, y: 4 }, { x: 0, y: 4 },
    ]);
    expect(offsetLoopAll(pinch, -0.79375).length).toBe(2);
    expect(offsetLoopAll(pinch, -3.175).length).toBe(0);
    expect(loopPoints(pinch).length).toBe(12);
    // Grid-bound record values (ceil 3 dp, upper bound).
    const ceil3 = (l: Loop) =>
      Math.ceil(loopLobeInradiusMm(l, loopPoints(l), 6.95) * 1000) / 1000;
    expect(ceil3(pinchV)).toBe(0.635);
    expect(ceil3(pinch)).toBe(2.033);
    const rect = poly([
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 6 }, { x: 0, y: 6 },
    ]);
    expect(ceil3(rect)).toBe(3.048);
    const notched = poly([
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 },
      { x: 21, y: 20 }, { x: 21, y: 5 }, { x: 19, y: 5 },
      { x: 19, y: 20 }, { x: 0, y: 20 },
    ]);
    // Lobes past the cap: Infinity, no record carried.
    expect(loopLobeInradiusMm(notched, loopPoints(notched), 6.95)).toBe(Infinity);
  }, 60000);
});

describe("estProfile: lobe-proven pinch wire drops the bundle", () => {
  test("partial: pinch beside flown prices flown-only exactly", () => {
    const got = estProfile(twoWire(pinchRing()), tool, stOff);
    const want = estProfile(flownOnly(), tool, stOff);
    // Merged-shrink 3 dp rounding residue ~6e-5 s vs flown-only.
    expect(got).toBeCloseTo(want, 3);
    // And it really dropped: absent record prices strictly more.
    const control = estProfile(twoWire(pinchRing(ABSENT)), tool, stOff);
    expect(control - got).toBeGreaterThan(6);
  });

  test("exact wallOff lobe inradius vanishes; sliver above stays priced", () => {
    const want = estProfile(flownOnly(), tool, stOff);
    expect(estProfile(twoWire(pinchRing(3.175)), tool, stOff)).toBeCloseTo(want, 3);
    const control = estProfile(twoWire(pinchRing(ABSENT)), tool, stOff);
    expect(estProfile(twoWire(pinchRing(3.176)), tool, stOff)).toBe(control);
    expect(estProfile(twoWire(pinchRing(3.205)), tool, stOff)).toBe(control);
  });

  test("P02 loop-1 record vanishes at EM1.59; P03 record flies unmoved", () => {
    // P02 loop 1: collapse 0.443, lobe 0.601, minDim 4.049.
    const p02 = twoWire(pinchRing(0.601), 6, 4.049);
    const flown159 = estProfile(flownOnly(), tool159, stOff);
    expect(estProfile(p02, tool159, stOff)).toBeCloseTo(flown159, 3);
    // P03: collapse 0.201, lobe 1.296, minDim 4.600 — flown,
    // priced byte-identical to the absent-record control.
    const p03 = twoWire(pinchRing(1.296, 0.201), 6, 4.6);
    const control = twoWire(pinchRing(ABSENT, 0.201), 6, 4.6);
    expect(estProfile(p03, tool159, stOff)).toBe(estProfile(control, tool159, stOff));
  });

  test("all-vanishing and single pinch price zero", () => {
    const all = layer(
      "THROUGH_CUT",
      {
        perimeter_mm: 104,
        loop_count: 2,
        shrink: 16,
        loop_rings: [pinchRing(), pinchRing()] as never,
        loops: [pinchLoop(20, [0, 0]), pinchLoop(20, [100, 0])],
      },
      6,
    );
    expect(estProfile(all, tool, stOff)).toBe(0);
    const single = layer(
      "THROUGH_CUT",
      {
        perimeter_mm: 52,
        loop_count: 1,
        shrink: 8,
        loop_rings: [pinchRing()] as never,
        loops: [pinchLoop()],
      },
      6,
    );
    expect(estProfile(single, tool, stOff)).toBe(0);
  });

  test("tabbed: tabs redistribute over the flying loop only", () => {
    const got = estProfile(twoWire(pinchRing(), 10), tool, stTabs);
    const want = estProfile(flownOnly(10), tool, stTabs);
    expect(got).toBeCloseTo(want, 3);
  });

  test("allowance pushes to vanishing; overcut pulls back priced", () => {
    // allowance 0.5: wallOff 3.675, lobe 3.5, collapse 3.5.
    const ring = pinchRing(3.5, 3.5);
    const got = estProfile(twoWire(ring), tool, stOff, 0, 0.5);
    const want = estProfile(flownOnly(), tool, stOff, 0, 0.5);
    // Merged-shrink 3 dp rounding leaves a 0.0005 mm contour
    // residue vs the flown-only form (~5e-5 s).
    expect(got).toBeCloseTo(want, 3);
    // overcut 0.5: wallOff 2.665 < lobe 2.8 — priced as control.
    const ring2 = pinchRing(2.8, 0.443);
    const control = twoWire(pinchRing(ABSENT));
    expect(estProfile(twoWire(ring2), tool, stOff, 0.5)).toBe(
      estProfile(control, tool, stOff, 0.5),
    );
  });

  test("controls byte-identical to absent record", () => {
    const control = estProfile(twoWire(pinchRing(ABSENT)), tool, stOff);
    // Flying lobe inradius, hostile values, inconsistent
    // collapse (collapse > wallOff cannot have lobe <= wallOff).
    for (const lobe of [9.511, Number.NaN, -1, 1e308, "2", null]) {
      expect(estProfile(twoWire(pinchRing(lobe)), tool, stOff)).toBe(control);
    }
    expect(estProfile(twoWire(pinchRing(2.0, 9999)), tool, stOff)).toBe(control);
    expect(estProfile(twoWire(pinchRing(2.0, Number.NaN)), tool, stOff)).toBe(control);
    // Geometrically impossible: lobe 2.0 with min_width 3
    // (inradius <= minDim/2 + sliver = 1.511).
    const controlMw3 = estProfile(twoWire(pinchRing(ABSENT), 6, 3), tool, stOff);
    expect(estProfile(twoWire(pinchRing(2.0), 6, 3), tool, stOff)).toBe(controlMw3);
    // Rings-only (no loops[]): no positional min-width, priced.
    const ringsOnly = layer(
      "THROUGH_CUT",
      {
        perimeter_mm: 261.949,
        loop_count: 2,
        shrink: 14.283,
        loop_rings: [pinchRing(), flownRing()] as never,
      },
      6,
    );
    const ringsOnlyControl = layer(
      "THROUGH_CUT",
      {
        perimeter_mm: 261.949,
        loop_count: 2,
        shrink: 14.283,
        loop_rings: [pinchRing(ABSENT), flownRing()] as never,
      },
      6,
    );
    expect(estProfile(ringsOnly, tool, stOff)).toBe(
      estProfile(ringsOnlyControl, tool, stOff),
    );
    // Inconsistent merged sums: priced.
    const inconsistent = twoWire(pinchRing());
    inconsistent.est.perimeter_mm = 999;
    const inconsistentControl = twoWire(pinchRing(ABSENT));
    inconsistentControl.est.perimeter_mm = 999;
    expect(estProfile(inconsistent, tool, stOff)).toBe(
      estProfile(inconsistentControl, tool, stOff),
    );
    // Outer profile: lobe record never drops an outer contour.
    const outer = twoWire(pinchRing());
    outer.layer = "PROFILE_THRU";
    const outerControl = twoWire(pinchRing(ABSENT));
    outerControl.layer = "PROFILE_THRU";
    expect(estProfile(outer, tool, stOff)).toBe(estProfile(outerControl, tool, stOff));
  });
});
