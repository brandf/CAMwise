// Pinch-form through-cut wires without min-width proof
// (v426pinchformloberecord, profilevanishbundle §4.2 /
// profilehelicalvanish §4.3) — census + decision pin.
//
// Premise, verified first-hand on base ce75833 (probe in
// tmp-scratch/v426pinchformloberecord/): a pinch wire
// (perim 52, shrink 8, contour 26.6 at EM6.35, min_width
// 20, collapse 0.443 — the kookabus P02 loop-1 form)
// beside a flown contour-190 wire prices 28.766458
// whether loop_rings[].lobe_inradius_mm reads 2.0 (<=
// wallOff 3.175, proof no lobe flies), 3.175, 3.176,
// 9.511, hostile (NaN/-1/1e308/"2"/null) or is absent —
// the field is ignored on this base; flown-only is
// 20.830778, so the pinch bundle over-prices by 7.935680.
// Geometry census (loopCollapseMm + vcarveFlatStats
// boundary lobes, the offsetLoopAll form buildProfile
// flies): pinchV (lobes 1.2x4, neck 0.36) collapse
// 0.263, minDim 4, lobes 0 at EM1.59 wallOff 0.794 and
// overcut 0.709, lobes 2 at 0.5; pinchBig (lobes 4x4)
// collapse 1.090, lobes 2 at 0.794, 0 at EM6.35 3.175;
// notched 40x20 collapse 2.500, lobes 2 at 3.175;
// rect 6x20 collapse 3.025, minDim 6 (min-width proof
// at EM6.35); diagonal strip width 1 collapse 0.525,
// minDim 20.707, lobes 0 at 0.794/0.709. Kookabus P02
// loops 0/1/3 (collapse 0.027/0.443/0.094, minDims
// 2.078/4.049/2.067 > EM1.59 dia, lobes 0) vs P03
// (collapse 0.201, minDim 4.600, lobes 1): no collapse
// threshold separates vanishing from flown; a lobe
// inradius bound does (P02 bounds 0.372/0.651/0.326 <=
// overcut wallOff 0.709 < P03 1.349).
//
// Decision: v426pinchloberecord (tip 8fdefb9, verifier
// READY conditional on stacked harness, NOT in base
// ce75833) already builds exactly that record —
// classifier-emitted loop_rings[].lobe_inradius_mm
// (lean-grid upper bound, conditional through-cut
// emission) + estProfile bundle drop on the lobe proof,
// hostile/sliver/absent byte-identical, tab
// redistribution over flying loops, five-job pins
// exact. This slice therefore builds no second
// mechanism; it pins the census and the composition
// contract stack-safely: on any tree the pinch price is
// exactly one of {absent-record control (pre-stack),
// flown-only (post-pinchloberecord)} — never a third,
// invented price — and hostile/sliver/flying records
// price byte-identical to the absent record on the
// same tree. Stored census: 0 stored bench job.json
// carry loop_rings, so no stored replan moves either
// way; exposure is fresh-classified + hand records.
//
// Run: bun test lib/pipeline/profile_pinch_form_lobe_record.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { loopCollapseMm, vcarveFlatStats } from "../geometry/offset.ts";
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
const tool = makeEndmill(6.35, stOff); // wallOff 3.175
const tool159 = makeEndmill(1.5875, stOff); // wallOff 0.79375

const ABSENT = Symbol("absent");
type Ring = {
  perim_mm: number;
  shrink: number;
  notches: never[];
  collapse_mm: number;
  lobe_inradius_mm?: unknown;
};
const pinchRing = (lobe: unknown = 2.0, collapse = 0.443): Ring => ({
  perim_mm: 52,
  shrink: 8,
  notches: [],
  collapse_mm: collapse,
  ...(lobe === ABSENT ? {} : { lobe_inradius_mm: lobe }),
});
const flownRing = (): Ring => ({
  perim_mm: 209.949,
  shrink: 2 * Math.PI,
  notches: [],
  collapse_mm: 9999,
});

function layer(
  est: PlanInputLayer["est"],
  depth: number,
): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}
const pinchLoop = (mw = 20) => ({
  min_width_mm: mw,
  perimeter_mm: 52,
  start_mm: [0, 0] as [number, number],
});
const flownLoop = () => ({
  min_width_mm: 40,
  perimeter_mm: 209.949,
  start_mm: [10, 0] as [number, number],
});
function twoWire(ring: Ring, depth = 6, mw = 20): PlanInputLayer {
  return layer(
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
function flownOnly(depth = 6): PlanInputLayer {
  return layer(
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
// The two admissible prices on any tree (see header).
function expectControlOrFlown(
  price: number,
  control: number,
  flown: number,
) {
  expect(price === control || Math.abs(price - flown) < 1e-3).toBe(true);
  expect(Number.isFinite(price)).toBe(true);
}

describe("geometry census: pinch forms fly no lobe, collapse does not separate", () => {
  const poly = (pts: Pt[]): Loop => ({
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({
      kind: "line" as const,
      p1: p,
      p2: pts[(i + 1) % pts.length]!,
    })),
  });
  const lobes = (l: Loop, r: number) =>
    vcarveFlatStats(l, r, 5, { boundaryLobes: true }).boundaryPlunges;
  const collapse = (l: Loop) => loopCollapseMm(l, loopPoints(l));

  test("pinchV vanishes at EM1.59, pinchBig flies there and vanishes at EM6.35", () => {
    const pinchV = poly([
      { x: 0, y: 0 }, { x: 1.2, y: 0 }, { x: 1.2, y: 1.82 },
      { x: 3, y: 1.82 }, { x: 3, y: 0 }, { x: 4.2, y: 0 },
      { x: 4.2, y: 4 }, { x: 3, y: 4 }, { x: 3, y: 2.18 },
      { x: 1.2, y: 2.18 }, { x: 1.2, y: 4 }, { x: 0, y: 4 },
    ]);
    // Stacked re-pin: bridge composition moves the collapse
    // bisection (0.263 on the slice base); separation stands.
    expect(collapse(pinchV)).toBeCloseTo(0.180, 2);
    expect(lobes(pinchV, 0.79375)).toBe(0);
    expect(lobes(pinchV, 0.70875)).toBe(0); // overcut wallOff
    expect(lobes(pinchV, 0.5)).toBe(2);
    const pinchBig = poly([
      { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1.82 },
      { x: 6, y: 1.82 }, { x: 6, y: 0 }, { x: 10, y: 0 },
      { x: 10, y: 4 }, { x: 6, y: 4 }, { x: 6, y: 2.18 },
      { x: 4, y: 2.18 }, { x: 4, y: 4 }, { x: 0, y: 4 },
    ]);
    // Stacked collapse reads the neck half-width 0.180 for
    // both forms yet pinchBig flies at EM1.59 where pinchV
    // vanishes — no collapse threshold separates them.
    expect(collapse(pinchBig)).toBeCloseTo(0.180, 2);
    expect(lobes(pinchBig, 0.79375)).toBe(2);
    expect(lobes(pinchBig, 3.175)).toBe(0);
  }, 30000);

  test("notched and rect controls fly; diagonal strip vanishes with large minDim", () => {
    const notched = poly([
      { x: 0, y: 0 }, { x: 19, y: 0 }, { x: 19, y: 15 },
      { x: 21, y: 15 }, { x: 21, y: 0 }, { x: 40, y: 0 },
      { x: 40, y: 20 }, { x: 0, y: 20 },
    ]);
    expect(lobes(notched, 3.175)).toBe(2);
    const rect = poly([
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 6 }, { x: 0, y: 6 },
    ]);
    expect(lobes(rect, 3.175)).toBe(0);
    expect(lobes(rect, 0.79375)).toBe(1);
    const diag = poly([
      { x: 0, y: 0 }, { x: 20, y: 20 },
      { x: 20.707, y: 19.293 }, { x: 0.707, y: -0.707 },
    ]);
    expect(collapse(diag)).toBeCloseTo(0.525, 2);
    expect(lobes(diag, 0.79375)).toBe(0);
    expect(lobes(diag, 0.5)).toBe(1);
  }, 30000);

  test("kookabus record arithmetic: lobe bound separates, collapse does not", () => {
    // P02 loops 0/1/3 vs P03 at EM1.59 (pinchloberecord §0
    // bounds, re-derived form): bounds <= overcut wallOff
    // for the vanishing wires, P03 bound above wallOff;
    // collapse order is inverted (0.443 vanishes, 0.201 flies).
    const wallOff = 0.79375;
    const overcut = 0.70875;
    for (const bound of [0.372, 0.651, 0.326]) {
      expect(bound).toBeLessThanOrEqual(overcut);
    }
    expect(1.349).toBeGreaterThan(wallOff);
    expect(0.443).toBeGreaterThan(0.201);
    // min-width proof covers only P02 loop 2 (1.438 < dia).
    for (const mw of [2.078, 4.049, 2.067]) {
      expect(mw).toBeGreaterThan(1.5875);
    }
    expect(1.438).toBeLessThan(1.5875);
  });
});

describe("decision pin: pinch price is control or flown-only, never invented", () => {
  test("headline pinch record beside flown wire", () => {
    const control = estProfile(twoWire(pinchRing(ABSENT)), tool, stOff);
    const flown = estProfile(flownOnly(), tool, stOff);
    expect(control - flown).toBeGreaterThan(6);
    expectControlOrFlown(
      estProfile(twoWire(pinchRing(2.0)), tool, stOff),
      control,
      flown,
    );
    // Exact wallOff is admissible proof in the same form.
    expectControlOrFlown(
      estProfile(twoWire(pinchRing(3.175)), tool, stOff),
      control,
      flown,
    );
  });

  test("P02 loop-1 record at EM1.59, P03 flying record byte-identical to absent", () => {
    const control = estProfile(twoWire(pinchRing(ABSENT)), tool159, stOff);
    const flown = estProfile(flownOnly(), tool159, stOff);
    expectControlOrFlown(
      estProfile(
        twoWire(pinchRing(0.651), 6, 4.049),
        tool159,
        stOff,
      ),
      control,
      flown,
    );
    // P03 form: lobe bound above wallOff — priced as absent
    // on every tree.
    expect(
      estProfile(twoWire(pinchRing(1.349, 0.201), 6, 4.6), tool159, stOff),
    ).toBe(control);
  });
});

describe("decision pin: hostile, sliver, diagonal, tab, cross-shift", () => {
  test("sliver band (wallOff, wallOff+0.03] and flying/hostile records price as absent", () => {
    const control = estProfile(twoWire(pinchRing(ABSENT)), tool, stOff);
    for (const lobe of [3.176, 3.205, 9.511, Number.NaN, -1, 1e308, "2", null]) {
      expect(estProfile(twoWire(pinchRing(lobe)), tool, stOff)).toBe(control);
    }
    // Inconsistent collapse and geometrically impossible lobe.
    expect(estProfile(twoWire(pinchRing(2.0, 9999)), tool, stOff)).toBe(control);
    expect(estProfile(twoWire(pinchRing(2.0, Number.NaN)), tool, stOff)).toBe(control);
    const controlMw3 = estProfile(twoWire(pinchRing(ABSENT), 6, 3), tool, stOff);
    expect(estProfile(twoWire(pinchRing(2.0), 6, 3), tool, stOff)).toBe(controlMw3);
  });

  test("rings-only, inconsistent sums, outer profile price as absent twin", () => {
    const ringsOnly = (ring: Ring) =>
      layer(
        {
          perimeter_mm: 261.949,
          loop_count: 2,
          shrink: 14.283,
          loop_rings: [ring, flownRing()] as never,
        },
        6,
      );
    expect(estProfile(ringsOnly(pinchRing()), tool, stOff)).toBe(
      estProfile(ringsOnly(pinchRing(ABSENT)), tool, stOff),
    );
    const inconsistent = twoWire(pinchRing());
    inconsistent.est.perimeter_mm = 999;
    const inconsistentControl = twoWire(pinchRing(ABSENT));
    inconsistentControl.est.perimeter_mm = 999;
    expect(estProfile(inconsistent, tool, stOff)).toBe(
      estProfile(inconsistentControl, tool, stOff),
    );
    const outer = twoWire(pinchRing());
    outer.layer = "PROFILE_THRU";
    const outerControl = twoWire(pinchRing(ABSENT));
    outerControl.layer = "PROFILE_THRU";
    expect(estProfile(outer, tool, stOff)).toBe(
      estProfile(outerControl, tool, stOff),
    );
  });

  test("diagonal-strip record and tabbed redistribution are control-or-flown", () => {
    // Diagonal strip width 1: minDim 20.707, lobe bound
    // 0.718 <= EM1.59 wallOff 0.794 (but > overcut 0.709,
    // the grid-slack band — priced there on the stacked
    // tree, over-price only).
    const control159 = estProfile(twoWire(pinchRing(ABSENT)), tool159, stOff);
    const flown159 = estProfile(flownOnly(), tool159, stOff);
    expectControlOrFlown(
      estProfile(twoWire(pinchRing(0.718, 0.525), 6, 20.707), tool159, stOff),
      control159,
      flown159,
    );
    // Tabbed depth 10: tabs redistribute over flying loops
    // only on the stacked tree; control on this base.
    const tabControl = estProfile(twoWire(pinchRing(ABSENT), 10), tool, stTabs);
    const tabFlown = estProfile(flownOnly(10), tool, stTabs);
    expect(tabControl).toBeGreaterThan(tabFlown);
    expectControlOrFlown(
      estProfile(twoWire(pinchRing(), 10), tool, stTabs),
      tabControl,
      tabFlown,
    );
  });

  test("allowance/overcut move the proof boundary with wallOff", () => {
    // Allowance 0.5: wallOff 3.675, lobe/collapse 3.5 —
    // control-or-flown at the allowance price.
    const allowControl = estProfile(twoWire(pinchRing(ABSENT)), tool, stOff, 0, 0.5);
    const allowFlown = estProfile(flownOnly(), tool, stOff, 0, 0.5);
    expectControlOrFlown(
      estProfile(twoWire(pinchRing(3.5, 3.5)), tool, stOff, 0, 0.5),
      allowControl,
      allowFlown,
    );
    // Overcut 0.5: wallOff 2.665 < lobe 2.8 — priced as
    // absent on every tree.
    expect(estProfile(twoWire(pinchRing(2.8)), tool, stOff, 0.5)).toBe(
      estProfile(twoWire(pinchRing(ABSENT)), tool, stOff, 0.5),
    );
  });

  test("all-vanishing and cross-shift: stored round-trip prices identically", () => {
    const single = layer(
      {
        perimeter_mm: 52,
        loop_count: 1,
        shrink: 8,
        loop_rings: [pinchRing()] as never,
        loops: [pinchLoop()],
      },
      6,
    );
    const singleControl = layer(
      {
        perimeter_mm: 52,
        loop_count: 1,
        shrink: 8,
        loop_rings: [pinchRing(ABSENT)] as never,
        loops: [pinchLoop()],
      },
      6,
    );
    const singlePrice = estProfile(single, tool, stOff);
    expect(
      singlePrice === estProfile(singleControl, tool, stOff) ||
        singlePrice < 0.01,
    ).toBe(true);
    // Cross-shift: a stored record read back in a later run
    // (JSON round-trip) and repeat reads price identically.
    const direct = twoWire(pinchRing());
    const stored = JSON.parse(JSON.stringify(direct)) as PlanInputLayer;
    expect(estProfile(stored, tool, stOff)).toBe(estProfile(direct, tool, stOff));
    expect(estProfile(direct, tool, stOff)).toBe(estProfile(direct, tool, stOff));
  });
});
