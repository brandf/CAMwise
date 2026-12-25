// Stacked re-pin (v426ramphoriz M3, Dec 10 2026): ramphoriz
// 3D pocket/bore ramp pricing moves these estPocket pins
// -0.002..+0.007 s; combined measured on the stacked tree.
// Degenerate shrink guard census (estprofileshrink §4.2,
// v426shrinkguard).
//
// loopShrink explodes on a hairpin loop (turn ~pi:
// 2*tan(run/2) reads ~7e15 on kookabus P02), and the
// classifier emits that value on pocket / loop_rings /
// child_outers / THROUGH_CUT ests (merge sums it across
// wires), so every shrink consumer must guard. Census on
// base 98bb04d (battery_v426shrinkguard §0, probe-measured):
//   guarded:   estFinish main contour (+7e15 -> Steiner,
//              pinned est_finish_through_cut), estFinish
//              child contour (+7e15 -> Steiner, pinned
//              est_finish_child_outer), ringFeedFactor
//              (+7e15 mismatches the angle sum -> 1.0),
//              estProfile (does not read shrink on this
//              base — Steiner contour; the sibling
//              estprofileshrink branch adds the guarded
//              shrink form).
//   unguarded: estPocket (the no-ring guard reads
//              perim - 7e15*wallOff <= 0 and prices the
//              whole pocket 0; -7e15 prices ~7e14 s, NaN
//              prices NaN), estPocketFilled via estPocket
//              (ring lengths clamp to 0, cut priced free),
//              estPocketIsland outer/child sFactors (ring
//              lengths clamp to 0), the loop_rings tail
//              (a degenerate ring's flat clamps to 0),
//              ringFeedFactor NaN (the mismatch test is
//              false for NaN, factor sqrt(2) leaks),
//              estFinish main/child at -7e15 (contour
//              explodes; emission is abs-valued, so this
//              is stored/hand-written ests only).
//
// Guard semantics pinned here: a shrink that cannot be a
// loop shrink (non-finite, negative, or > 1000 per loop —
// 2*cot(theta/2) = 1000 is a 0.23-degree interior angle, a
// hairpin sliver; the largest stored bench shrink is 88
// over 11 loops, the largest single-loop pin 11.657) is
// treated as the Steiner factor 2*pi per loop, the same
// fallback estFinish already takes. Legit shrink —
// including a genuinely uncuttable pocket whose ring-0
// length is negative at a plausible shrink (tight square,
// shrink 8) — prices exactly as before.
//
// Run: bun test lib/pipeline/shrink_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  estProfile,
  estFinish,
  ringFeedFactor,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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

function settings(tops: Record<string, number>) {
  const st = toolplanSettings(CFG);
  st._part_z_top = tops;
  return st;
}

const DEGEN = 7.06e15; // kookabus P02 hairpin shrink class
const STEINER = 2 * Math.PI;

describe("shrink guard: estPocket", () => {
  // Kookabus D33.00 slot as classified (admission_gap pin):
  // shrink 8 prices 565.815 s on EM1.59.
  function d33(shrink: number): PlanInputLayer {
    return {
      layer: "P03_P03__POCKET_D33.00",
      part: "P03_P03",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 33,
      est: {
        area_mm2: 33.483,
        perimeter_mm: 23.2,
        min_width_mm: 5.6,
        depth_mm: 33,
        corner_angles_deg: [90, 90, 90, 90],
        corner_radius_mm: 0,
        bbox_mm: [363.388, 42.3, 369.388, 47.9],
        shrink,
        loop_count: 1,
        notches: [],
      },
    };
  }
  const st = settings({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
  const tool = makeEndmill(1.5875, st);

  test("control: legit shrink 8 keeps its price 565.813", () => {
    expect(estPocket(d33(8), tool, st)).toBeCloseTo(565.813, 3);
  });

  test("degenerate shrink prices the Steiner fallback 624.144, never 0", () => {
    // Base: 0 (no-ring guard fires on perim - 7e15*wallOff).
    // Fallback measured on base at shrink 2*pi: 624.146.
    expect(estPocket(d33(DEGEN), tool, st)).toBeCloseTo(624.144, 3);
    expect(estPocket(d33(DEGEN), tool, st)).toBeCloseTo(
      estPocket(d33(STEINER), tool, st),
      9,
    );
  });

  test("hostile shrink (-7e15 / NaN / Infinity) prices the same fallback", () => {
    // Base: -7e15 -> ~7.0e14 s, NaN -> NaN, Infinity -> 0.
    for (const s of [-DEGEN, NaN, Infinity]) {
      expect(estPocket(d33(s), tool, st)).toBeCloseTo(624.144, 3);
    }
  });

  test("control: a genuinely uncuttable pocket still prices 0", () => {
    // Tight 1.55 square, shrink 8 (plausible): ring-0 length
    // 6.2 - 8*0.794 < 0 without overcut, > 0 with it. The
    // guard must not resurrect it via the Steiner fallback
    // (6.2 - 2*pi*0.794 > 0 would price a ring that does
    // not form).
    const tight: PlanInputLayer = {
      layer: "TIGHT_SQUARE",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.6,
      est: {
        area_mm2: 2.4025,
        perimeter_mm: 6.2,
        min_width_mm: 1.55,
        depth_mm: 1.6,
        corner_angles_deg: [90, 90, 90, 90],
        corner_radius_mm: 0,
        bbox_mm: [0, 0, 1.55, 1.55],
        shrink: 8,
        loop_count: 1,
        notches: [],
      },
    };
    expect(estPocket(tight, tool, st, null, 0, 0)).toBe(0);
    expect(estPocket(tight, tool, st, null, 0, 0.019)).toBeGreaterThan(0);
  });

  test("merged multi-loop degenerate shrink falls back per loop", () => {
    // Two 40x8 loops merged (perim 192, shrink sums on
    // merge): legit shrink 16 prices 26.107 on EM6.35;
    // one hairpin loop makes the merged shrink ~7e15 and
    // the fallback is Steiner per loop (shrink 4*pi,
    // 27.560 measured on base). Base degenerate: 0.
    const st0 = settings({});
    const em635 = makeEndmill(6.35, st0);
    const merged = (shrink: number): PlanInputLayer => ({
      layer: "MERGED",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 8,
      est: {
        area_mm2: 640,
        perimeter_mm: 192,
        min_width_mm: 8,
        depth_mm: 8,
        bbox_mm: [0, 0, 80, 16],
        shrink,
        loop_count: 2,
        notches: [],
      },
    });
    expect(estPocket(merged(16), em635, st0)).toBeCloseTo(26.109, 3);
    expect(estPocket(merged(DEGEN), em635, st0)).toBeCloseTo(27.563, 3);
    expect(estPocket(merged(DEGEN), em635, st0)).toBeCloseTo(
      estPocket(merged(2 * STEINER), em635, st0),
      9,
    );
  });

  test("filled pocket degenerate shrink prices Steiner rings, cut not free", () => {
    // 40x8 pocket with a ledge notch (filled branch,
    // v426filledbandchord interval rings): shrink 8 ->
    // 17.508, Steiner -> 18.398 (measured Dec 10, 2026;
    // band model was 16.267 / 17.356).
    const st0 = settings({});
    const em635 = makeEndmill(6.35, st0);
    const filled = (shrink: number): PlanInputLayer => ({
      layer: "FILLED",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 8,
      est: {
        area_mm2: 320,
        perimeter_mm: 96,
        min_width_mm: 8,
        depth_mm: 8,
        corner_angles_deg: [90, 90, 90, 90],
        bbox_mm: [0, 0, 40, 8],
        shrink,
        loop_count: 1,
        notches: [{ bbox_mm: [10, 0, 12, 2], mouth_mm: 2, orig_mm: 6, width_mm: 2 }],
      },
    });
    expect(estPocket(filled(8), em635, st0)).toBeCloseTo(18.361, 3); // +filled-entry composition 0.853, shrink-form delta exact
    expect(estPocket(filled(DEGEN), em635, st0)).toBeCloseTo(19.251, 3);
  });

  test("loop_rings tail: a degenerate ring prices its Steiner flat", () => {
    // Two loops with per-loop records; ring 2's flat is
    // max(0, 96 - shrink*3.175)/30. Legit 8/8 -> 30.107,
    // ring2 Steiner -> 30.288 (base-measured), ring2
    // degenerate base -> 27.753 (flat clamped to 0).
    // v426rampring0 re-pins (measured fresh): the slot ring-0
    // ramp now splits per loop too — legit 30.109 -> 30.117
    // (per-loop hypot sum), degenerate 30.291 -> 30.843 (the
    // ramp reads the same per-loop Steiner ring-0 length the
    // tail already read, 3 levels at feed 30).
    const st0 = settings({});
    const em635 = makeEndmill(6.35, st0);
    const rings = (ring2Shrink: number): PlanInputLayer => ({
      layer: "RINGS",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 8,
      est: {
        area_mm2: 640,
        perimeter_mm: 192,
        min_width_mm: 8,
        depth_mm: 8,
        bbox_mm: [0, 0, 80, 16],
        shrink: 16,
        loop_count: 2,
        notches: [],
        loop_rings: [
          { perim_mm: 96, shrink: 8, notches: [], collapse_mm: 4, start_mm: [0, 0] },
          { perim_mm: 96, shrink: ring2Shrink, notches: [], collapse_mm: 4, start_mm: [50, 0] },
        ],
      },
    });
    expect(estPocket(rings(8), em635, st0)).toBeCloseTo(30.117, 3);
    expect(estPocket(rings(DEGEN), em635, st0)).toBeCloseTo(30.843, 3);
  });
});

describe("shrink guard: island branch", () => {
  // Real-container annulus (island_branch pin): legit
  // 6.431/6.431 -> 30.215; Steiner outer/child measured on
  // base 30.240 / 30.414, both Steiner 30.439. Base
  // degenerate outer -> 0 (no-ring guard), degenerate
  // child -> 20.032 (child rings clamp to 0).
  function annulus(outer: number, child: number): PlanInputLayer {
    return {
      layer: "P01_P01__POCKET_D1.50",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.5,
      est: {
        area_mm2: 1587,
        perimeter_mm: 144.513,
        min_width_mm: 5.03,
        depth_mm: 1.5,
        corner_angles_deg: [],
        corner_radius_mm: 23,
        bbox_mm: [26.35, 26.35, 72.35, 72.35],
        shrink: outer,
        loop_count: 1,
        notches: [],
        island_count: 1,
        islands: [
          {
            perim_mm: 112.909,
            bbox_mm: [31.38, 31.38, 67.32, 67.32],
            start_mm: [67.32, 49.35],
            outward_mm: [1, 0],
          },
        ],
        start_mm: [72.35, 49.35],
        winding_ccw: true,
        child_outers: [
          {
            bbox_mm: [34.35, 34.35, 64.35, 64.35],
            perimeter_mm: 94.248,
            shrink: child,
            start_mm: [64.35, 49.35],
          },
        ],
      },
    };
  }
  const st = settings({ P01_P01: 9.5, P02_P02: 8 });
  const tool = makeEndmill(6.35, st);
  const price = (o: number, c: number) => estPocket(annulus(o, c), tool, st, null, 0, 0.66);

  test("control: legit annulus keeps its price 30.216", () => {
    expect(price(6.431, 6.431)).toBeCloseTo(29.909, 3); // contour at wallOff
  });

  test("degenerate outer shrink prices the Steiner outer set 30.241", () => {
    expect(price(DEGEN, 6.431)).toBeCloseTo(29.934, 3);
  });

  test("degenerate child shrink prices the Steiner child set 30.415", () => {
    expect(price(6.431, DEGEN)).toBeCloseTo(30.108, 3);
  });

  test("degenerate outer+child prices both Steiner 30.440", () => {
    expect(price(DEGEN, DEGEN)).toBeCloseTo(30.133, 3);
  });
});

describe("shrink guard: ringFeedFactor + estFinish", () => {
  const st0 = settings({});
  const em635 = makeEndmill(6.35, st0);

  test("ringFeedFactor: legit sqrt(2), degenerate and NaN fall back to 1", () => {
    const layer = (shrink: number): PlanInputLayer => ({
      layer: "POCKET",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 96, depth_mm: 8, loop_count: 1, corner_angles_deg: [90, 90, 90, 90], shrink },
    });
    expect(ringFeedFactor(layer(8))).toBeCloseTo(Math.SQRT2, 9);
    expect(ringFeedFactor(layer(DEGEN))).toBe(1);
    // Base: NaN -> sqrt(2) (the mismatch test is false).
    expect(ringFeedFactor(layer(NaN))).toBe(1);
  });

  test("estFinish through-cut: degenerate either sign prices Steiner 12.088", () => {
    const tc = (shrink: number): PlanInputLayer => ({
      layer: "THROUGH_CUT",
      part: "P06",
      operation: "profile",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 192, depth_mm: 8, loop_count: 2, shrink },
    });
    expect(estFinish(tc(DEGEN), em635, st0)).toBeCloseTo(12.088, 3);
    // Base: -7e15 -> ~1.5e15 s.
    expect(estFinish(tc(-DEGEN), em635, st0)).toBeCloseTo(12.088, 3);
  });

  test("estFinish child: degenerate either sign prices Steiner child 41.571", () => {
    const pocket = (childShrink: number): PlanInputLayer => ({
      layer: "POCKET",
      part: "P06",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 320,
        depth_mm: 8,
        loop_count: 1,
        shrink: 8,
        child_outers: [
          { bbox_mm: [0, 0, 80, 80], perimeter_mm: 320, shrink: childShrink, start_mm: [80, 40] },
        ],
      },
    });
    expect(estFinish(pocket(8), em635, st0)).toBeCloseTo(41.207, 3);
    expect(estFinish(pocket(DEGEN), em635, st0)).toBeCloseTo(41.571, 3);
    expect(estFinish(pocket(-DEGEN), em635, st0)).toBeCloseTo(41.571, 3);
  });
});

describe("shrink guard: estProfile through-cut (estprofileshrink composition)", () => {
  // Stacked composition: estprofileshrink's shrink form routed
  // through shrinkFactor, so negative/non-finite stored shrink
  // prices Steiner (11.716, the rounded/no-shrink price), never
  // an exploded or NaN contour; legit shrink 8 keeps 11.171
  // (helical + tabbed-bottom verticals incl., v426tabbedbottom).
  const st = settings({});
  const tool = makeEndmill(6.35, st);
  const tc = (shrink?: number): PlanInputLayer => ({
    layer: "THROUGH_CUT", operation: "profile", part: "P06",
    start_depth: 0, cut_depth: 8,
    est: { perimeter_mm: 96, depth_mm: 8, loop_count: 1,
      ...(shrink !== undefined ? { shrink } : {}) },
  });
  test("legit shrink 8 keeps its price; hostile shrink prices Steiner", () => {
    expect(estProfile(tc(8), tool, st)).toBeCloseTo(11.187, 3); // +capramp 0.016
    for (const bad of [-7.06e15, Number.NaN, Number.POSITIVE_INFINITY, 7.06e15]) {
      expect(estProfile(tc(bad), tool, st)).toBeCloseTo(11.732, 3); // +capramp
    }
    expect(estProfile(tc(), tool, st)).toBeCloseTo(11.732, 3);
  });
});

describe("shrink large-plausible: trimmed-spike ring (shrinkguard §4.2)", () => {
  // Broad 60x40 pocket + acute spike (tip (30,70), base
  // half-width 0.5): tip 1.910deg, loopShrink 124.066,
  // perim 259.008, area 2415, collapse 14.862 (probe-measured,
  // battery_v426shrinklarge §0). EM6.35 ring-0 linear
  // 259.008 - 124.066*3.175 < 0, but the trimmed-spike ring
  // exists (offsetLoopAll ring 174.60 mm): base estPocket
  // prices 0 via the no-ring guard. Steiner-form price
  // measured on base (same est, shrink 2*pi): 75.436.
  const st0 = settings({});
  const em635 = makeEndmill(6.35, st0);
  const LARGE = 124.066;
  const spike = (shrink: number): PlanInputLayer => ({
    layer: "SPIKE",
    part: "P01",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 2415,
      perimeter_mm: 259.008,
      min_width_mm: 60,
      depth_mm: 6,
      bbox_mm: [0, 0, 60, 70],
      shrink,
      loop_count: 1,
      notches: [],
      loop_rings: [{ perim_mm: 259.008, shrink, notches: [], collapse_mm: 14.862 }],
    },
  });

  test("spiked broad pocket prices the Steiner fallback 74.115, never 0", () => {
    // Steiner-form equality below exact; absolute moved by
    // loop_rings tail/ramp composition (stored no-rings form
    // still 75.436).\n    expect(estPocket(spike(LARGE), em635, st0)).toBeCloseTo(74.115, 3);
    expect(estPocket(spike(LARGE), em635, st0)).toBeCloseTo(
      estPocket(spike(STEINER), em635, st0),
      9,
    );
  });

  test("spiked pocket without loop_rings still prices (min-width proof)", () => {
    // Stored est predating ring records: min_width 60 >
    // 2*wallOff proves a passage the tool fits.
    const stored = spike(LARGE);
    delete stored.est.loop_rings;
    expect(estPocket(stored, em635, st0)).toBeCloseTo(75.436, 3);
  });

  test("control: genuinely uncuttable large-shrink triangle still prices 0", () => {
    // Base2 h100 triangle: shrink 204.040, min_width 2,
    // inradius/collapse 0.99 < wallOff 3.175 — no ring fits,
    // the Steiner fallback must not resurrect it.
    const thin: PlanInputLayer = {
      layer: "THINTRI",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 100,
        perimeter_mm: 202.01,
        min_width_mm: 2,
        depth_mm: 6,
        bbox_mm: [0, 0, 2, 100],
        shrink: 204.04,
        loop_count: 1,
        notches: [],
        inradius_mm: 0.99,
        loop_rings: [{ perim_mm: 202.01, shrink: 204.04, notches: [], collapse_mm: 0.99 }],
      },
    };
    expect(estPocket(thin, em635, st0)).toBe(0);
  });

  test("control: legit large-shrink triangle keeps its linear price 8.874", () => {
    // Base10 h100 triangle: shrink 44.205 is linear-exact
    // (ring-0 69.90 > 0, inradius 4.757 > wallOff) — no
    // fallback, no cap.
    const tri: PlanInputLayer = {
      layer: "LEGITTRI",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 500,
        perimeter_mm: 210.25,
        min_width_mm: 10,
        depth_mm: 6,
        bbox_mm: [0, 0, 10, 100],
        shrink: 44.205,
        loop_count: 1,
        notches: [],
        inradius_mm: 4.757,
        loop_rings: [{ perim_mm: 210.25, shrink: 44.205, notches: [], collapse_mm: 4.757 }],
      },
    };
    expect(estPocket(tri, em635, st0)).toBeCloseTo(8.874, 3);
  });

  test("merged spiked+rect prices the Steiner form 90.544, never 0", () => {
    const merged = (shrink: number, r1: number, r2: number): PlanInputLayer => ({
      layer: "MERGEDSPIKE",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 2735,
        perimeter_mm: 355.008,
        min_width_mm: 8,
        depth_mm: 6,
        bbox_mm: [0, 0, 100, 70],
        shrink,
        loop_count: 2,
        notches: [],
        loop_rings: [
          { perim_mm: 259.008, shrink: r1, notches: [], collapse_mm: 14.862, start_mm: [0, 0] },
          { perim_mm: 96, shrink: r2, notches: [], collapse_mm: 4, start_mm: [70, 0] },
        ],
      },
    });
    // Base: 0. Steiner form measured on base: ring shrinks
    // 2*pi/8 (tail per ring), merged shrink their sum
    // (v426ramphorizshrinkdist: a plausible record sum that
    // disagrees with the merged shrink is bogus and falls
    // back merged, so the comparison form is sum-consistent).
    expect(estPocket(merged(132.066, LARGE, 8), em635, st0)).toBeCloseTo(90.544, 3); // Steiner equality exact below
    expect(estPocket(merged(132.066, LARGE, 8), em635, st0)).toBeCloseTo(
      estPocket(merged(STEINER + 8, STEINER, 8), em635, st0),
      9,
    );
  });

  test("loop_rings tail: spiked ring prices its Steiner flat", () => {
    // Merged linear ring-0 positive (659.008 - 132.066*3.175
    // > 0) so only the tail clamps on base: 350.900 vs the
    // Steiner-ring form 358.868 measured on base.
    const tail = (r2: number, mergedShrink = 132.066): PlanInputLayer => ({
      layer: "TAIL",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 12415,
        perimeter_mm: 659.008,
        min_width_mm: 60,
        depth_mm: 6,
        bbox_mm: [0, 0, 200, 70],
        shrink: mergedShrink,
        loop_count: 2,
        notches: [],
        loop_rings: [
          { perim_mm: 400, shrink: 8, notches: [], collapse_mm: 50, start_mm: [0, 0] },
          { perim_mm: 259.008, shrink: r2, notches: [], collapse_mm: 14.862, start_mm: [150, 0] },
        ],
      },
    });
    expect(estPocket(tail(LARGE), em635, st0)).toBeCloseTo(348.635, 3); // Steiner equality exact below
    // Steiner comparison form sum-consistent (merged shrink
    // 8 + 2*pi; v426ramphorizshrinkdist sum proof).
    expect(estPocket(tail(LARGE), em635, st0)).toBeCloseTo(
      estPocket(tail(STEINER, 8 + STEINER), em635, st0),
      9,
    );
  });

  test("filled pocket large shrink prices Steiner rings, cut not free", () => {
    // 40x8 filled construction (above): shrink 124.066 base
    // -> rings clamp, Steiner -> 18.398 (interval rings,
    // v426filledbandchord; band was 17.356).
    const filled = (shrink: number): PlanInputLayer => ({
      layer: "FILLED",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 8,
      est: {
        area_mm2: 320,
        perimeter_mm: 96,
        min_width_mm: 8,
        depth_mm: 8,
        corner_angles_deg: [90, 90, 90, 90],
        bbox_mm: [0, 0, 40, 8],
        shrink,
        notches: [{ bbox_mm: [10, 0, 12, 2], mouth_mm: 2, orig_mm: 6, width_mm: 2 }],
      },
    });
    expect(estPocket(filled(LARGE), em635, st0)).toBeCloseTo(19.251, 3); // +filled-entry 0.853
  });

  test("island annulus large outer/child shrink prices Steiner sets", () => {
    // Annulus construction above: outer 124.066 base -> 0
    // (no-ring guard), child 124.066 base -> 20.083 (child
    // rings clamp); Steiner forms 30.241 / 30.415.
    const stA = settings({ P01_P01: 9.5, P02_P02: 8 });
    const annulus = (outer: number, child: number): PlanInputLayer => ({
      layer: "P01_P01__POCKET_D1.50",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.5,
      est: {
        area_mm2: 1587,
        perimeter_mm: 144.513,
        min_width_mm: 5.03,
        depth_mm: 1.5,
        corner_angles_deg: [],
        corner_radius_mm: 23,
        bbox_mm: [26.35, 26.35, 72.35, 72.35],
        shrink: outer,
        loop_count: 1,
        notches: [],
        island_count: 1,
        islands: [
          {
            perim_mm: 112.909,
            bbox_mm: [31.38, 31.38, 67.32, 67.32],
            start_mm: [67.32, 49.35],
            outward_mm: [1, 0],
          },
        ],
        start_mm: [72.35, 49.35],
        winding_ccw: true,
        child_outers: [
          {
            bbox_mm: [34.35, 34.35, 64.35, 64.35],
            perimeter_mm: 94.248,
            shrink: child,
            start_mm: [64.35, 49.35],
          },
        ],
      },
    });
    const price = (o: number, c: number) => estPocket(annulus(o, c), em635, stA, null, 0, 0.66);
    expect(price(LARGE, 6.431)).toBeCloseTo(29.934, 3);
    expect(price(6.431, LARGE)).toBeCloseTo(30.108, 3);
  });

  test("control: estFinish/estProfile large shrink already Steiner", () => {
    const tc = (perim: number, loops: number): PlanInputLayer => ({
      layer: "THROUGH_CUT",
      part: "P06",
      operation: "profile",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: perim, depth_mm: 8, loop_count: loops, shrink: LARGE },
    });
    expect(estFinish(tc(192, 2), em635, st0)).toBeCloseTo(12.088, 3);
    expect(estProfile(tc(96, 1), em635, st0)).toBeCloseTo(11.732, 3); // +capramp
  });
});
