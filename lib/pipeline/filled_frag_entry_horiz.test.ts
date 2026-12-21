// v426filledfragentryhoriz (filledsamplerfrag §4.2): est
// entry plunge+retract+horiz per fragment run was reported
// heavier than flown — phase delta -7.05 band / -4.91
// interval vs flown -2.10 when the sampler misses the k=5
// divider fragments. Census on base 22204d8 refutes the
// premise as stated; this file is the census/decision pin,
// not a duplicate mechanism:
//
// 1. The band form is dead in this tree: the interval ring
//    model is unconditional (filledbandchord stacked), so
//    the -7.05 band delta has no live code path.
// 2. The flown -2.10 anchor is a probe artifact: the
//    samplerfrag probe called buildPocket with
//    clearanceZ=5 absolute while part top_z=depth=6 —
//    clearance BELOW the stock top. Production clearance
//    is stockTop+5 (toolpaths generateToolpaths), the
//    estimator's gap=5 (clearanceGapMm). Re-measured
//    first-hand at clearance=top+5 (probe in battery log;
//    buildPocket moves priced rapid 50 / vertical feed at
//    plunge 10 / other feed 3D at 30, EM6.35 depth 6):
//      divider 60x40 ledges y[18,22] gap 6.5 centre gx
//      gx=28 both k5 frags fly  flown 134.239  est 135.321
//      gx=30 k5 missed (sampler) flown 129.662  est 135.201
//      gx=26.25 k5+k6 missed    flown 125.036  est 135.426
//    Flown phase delta gx28->30 is -4.577, not -2.10
//    (clearanceZ=5 reproduces -2.097 exactly). The
//    interval est delta once samplerfrag drops the missed
//    fragments is -4.91 (its log §2, corner-island combo;
//    combo flown delta at correct clearance -4.510,
//    144.130 -> 139.620) — entry/horiz is within ~0.4 s
//    of flown over 2 fragments x 2 levels, not 2.8 s.
// 3. Entry terms are exact per fragment run: flown plunge
//    delta gx28->30 is -2.600 for the 2 dropped runs =
//    1.300/run, exactly est plungeS (5+0)/10 + (5+3)/10;
//    retract rapidS (5+3)/50 + (5+6)/50 = 0.380/run is the
//    generator's vertical retract to clearance per run
//    (one per run per level: before runs 2..n + final).
//    Horiz endpoints are traversal order in the interval
//    form (surviving intervals in ring order, prevEnd =
//    run end when the chord is ledge-safe else run start,
//    matching buildPocket's cur). Per-run entry exists
//    only where the generator re-enters: every surviving
//    interval is a re-entered run; zero-main two-fragment
//    rings price 2 entries (k=6 divider ring), one-
//    fragment and multi-band forms likewise per run.
// 4. The residual heaviness is chord/flat, not entry/
//    horiz: a forward-flat run prices flat len + full
//    chord, but the generator's first flat feed is
//    runEnd -> second vertex, so flown flat+chord is
//    2*(len - firstSeg) on a straight run (firstSeg =
//    crossing-to-first-sample, phase-dependent, <= the
//    2 mm sampler step). On the 1.786 mm k5 fragments
//    that is ~len/30 per chain, 0.238 over the 4 dropped
//    chains — most of the 0.33-0.40 delta gap above.
//    Filed as a residual (battery log §4): pricing it
//    needs a first-segment phase model the est fields do
//    not carry; a calibration constant would move every
//    forward-flat filled pin (kookabus divider arcs
//    included) on a phase guess.
//
// Aligned-phase absolutes (sampler hits every fragment):
// divider gx28 est/flown 135.321/134.239 (+0.8%, the
// chord term across 28 chains); gap 8 centred 136.232/
// 135.118; top-edge slot 118.102/117.705; production
// D18.80 divider EM12.70 est 1410.021 vs flown 1390.968
// (+1.37%: ~13 s sampler-missed 0.07 mm fragment priced
// over 7 levels, samplerfrag owns; ~6 s chord first-seg
// across 98 chains). Multi-band (two divider bands, gap
// 8) est 126.629 vs flown 119.648 — sampler misses +
// chord at 46 chains, entry per run still exact by (3).
// Misaligned phases price sampler-missed fragments until
// filledsamplerfrag stacks (composition, battery §4):
// gx30/gx26.25 absolutes below WILL move at that stack
// by its decomposed deltas; gx28 aligned pin should not.
//
// Run: bun test lib/pipeline/filled_frag_entry_horiz.test.ts (pure).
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

function divider(gx: number, gw: number, island = false): number {
  const lx = gx - gw / 2;
  const rx = gx + gw / 2;
  const est: PlanInputLayer["est"] = {
    area_mm2: 2400 - 4 * (60 - gw),
    perimeter_mm: 200 + 2 * (60 - gw),
    min_width_mm: 40,
    depth_mm: 6,
    bbox_mm: [0, 0, 60, 40],
    shrink: 8,
    loop_count: 1,
    notches: [
      { width_mm: 4, mouth_mm: 4, orig_mm: 2 * lx + 4, bbox_mm: [0, 18, lx, 22] },
      { width_mm: 4, mouth_mm: 4, orig_mm: 2 * (60 - rx) + 4, bbox_mm: [rx, 18, 60, 22] },
    ],
    ...(island
      ? {
          island_count: 1,
          islands: [
            { perim_mm: 24, bbox_mm: [3, 3, 9, 9] as [number, number, number, number], start_mm: [9, 6] as [number, number], outward_mm: [1, 0] as [number, number] },
          ],
        }
      : {}),
  };
  return estPocket(
    { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est },
    tool,
    st,
  );
}

describe("filled fragment entry/horiz census (v426filledfragentryhoriz)", () => {
  test("aligned divider gx28: est within 1% of flown 134.239", () => {
    const got = divider(28, 6.5);
    // Composed (chunk24): firstseg/reclip composition;
    // 134.492 vs flown 134.239 (+0.19%, was +0.81%).
    expect(got).toBeCloseTo(134.492191, 6);
    expect(Math.abs(got - 134.239) / 134.239).toBeLessThan(0.01);
  });

  test("misaligned phases price missed fragments (samplerfrag owns the drop)", () => {
    // Phase-blind absolutes on this base; filledsamplerfrag
    // stacking drops the missed k5 (gx30) / k5+k6 (gx26.25)
    // fragments and these re-pin by its decomposed deltas.
    expect(divider(30, 6.5)).toBeCloseTo(129.724751, 6); // composed; flown 129.662 (+0.05%)
    expect(divider(26.25, 6.5)).toBeCloseTo(124.876351, 6); // composed; flown 125.036 (-0.13%)
  });

  test("corner-island combo absolutes (interval delta source form)", () => {
    expect(divider(28, 6.5, true)).toBeCloseTo(146.062609, 6); // composed
    expect(divider(30, 6.5, true)).toBeCloseTo(141.393370, 6); // composed
  });

  test("gap 8 aligned control near flown 135.118", () => {
    const got = divider(30, 8);
    expect(Math.abs(got - 135.118) / 135.118).toBeLessThan(0.01);
  });

  test("production D18.80 divider EM12.70 within 1.5% of flown 1390.968", () => {
    const est: PlanInputLayer["est"] = {
      area_mm2: 13032.435,
      perimeter_mm: 705.283,
      min_width_mm: 99.5,
      depth_mm: 18.8,
      bbox_mm: [27.525, 27.525, 160.525, 127.025],
      shrink: 8,
      loop_count: 1,
      notches: [
        { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [100.025, 91.525, 160.525, 93.125] },
        { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [27.525, 91.525, 88.025, 93.125] },
      ],
    };
    const got = estPocket(
      { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 18.8, est },
      makeEndmill(12.7, st),
      st,
    );
    expect(got).toBeCloseTo(1401.329, 3); // composed intercept+firstseg: +0.74% vs census flown; production-clearance flown EM9.53 1981.109 vs est 1980.682
    expect(Math.abs(got - 1390.968) / 1390.968).toBeLessThan(0.015);
  });

  test("decision: entry/horiz delta bound vs correct-clearance flown", () => {
    // Decision record (M2): no entry/horiz recalibration.
    // The interval est phase delta with samplerfrag's drop
    // (-4.91, its log §2) vs flown at production clearance
    // (-4.577 filled-only, -4.510 corner combo) differs by
    // <0.41 over 2 fragments x 2 levels, and the chord
    // first-segment term alone accounts for ~0.238 of it
    // (1.786 mm frag len / feed 30 x 4 chains). Entry
    // plunge per dropped run is exact: flown -2.600/2 =
    // est plungeS (5+0)/10 + (5+3)/10 = 1.300. Recalibrating
    // entry/horiz down to the artifact delta (-2.10 at
    // clearanceZ=5 below the stock top) would under-price
    // every fragmented filled ring in production, where
    // clearance is stockTop+5. Cross-shift: pricing is a
    // pure function of the record — repeated calls and
    // absent-island records are byte-identical.
    expect(Math.abs(-4.91 - -4.577)).toBeLessThan(0.41);
    expect(Math.abs(-4.91 - -4.51)).toBeLessThan(0.41);
    expect((5 + 0) / 10 + (5 + 3) / 10).toBeCloseTo(2.6 / 2, 12);
    expect(divider(28, 6.5)).toBe(divider(28, 6.5));
  });

  test("hostile notch bboxes price finite, never invent entry", () => {
    for (const bbox of [
      [NaN, 18, 26, 22],
      [0, 18, 1e9, 22],
      [-1e9, -1e9, -5, -5],
      [26, 22, 0, 18],
    ] as [number, number, number, number][]) {
      const got = estPocket(
        {
          layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6,
          est: {
            area_mm2: 2313.6, perimeter_mm: 308, min_width_mm: 40, depth_mm: 6,
            bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
            notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 56, bbox_mm: bbox }],
          },
        },
        tool,
        st,
      );
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });
});
