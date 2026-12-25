// Wide filled child island rings past the filled collapse
// (filledtipaddback §4.4, v426filledcollapsecap).
//
// The island branch's child ring set marches dK = wallOff +
// k*pitch while dK < bbox half-WIDTH (set.r = cw/2), capped
// at the record's collapse_mm only when the child is NOT
// filled (v426islandcollapse + v426fillednotchchild: the raw
// collapse understates the filled outline, so the cap is
// omitted when a notch fills). For a wide-but-thin filled
// child nothing then stops the march at the FILLED outline's
// collapse: rings price deep past where the generator's
// offset vanishes, and (filledtipaddback, stacked) the tip
// delta rides the phantom rings too.
//
// Census Dec 10, 2026 (battery_v426filledcollapsecap log §0,
// probes ~/workspace/tmp-scratch/v426filledcollapsecap/
// probe{,2,3,4,5}.ts; generator pocketRings on the child
// outline, EM6.35 wallOff 3.175 pitch 2.54):
//   rect 40x12 + 4x5 top notch (raw P114 S8 collapse 3.500,
//     filled outline the 40x12 rect P104, filled collapse
//     6.025): generator flies 2 rings (78.600 + 58.280);
//     est prices 7 (d to 18.415 < cw/2 20: lengths 78.600 /
//     58.280 / 37.960 / 17.640 / 0 / 0 / 0, the zero rings
//     still chaining pitch feed) — incr 10.433 vs the
//     2-ring entry 8.156 derived below; depth 8 (3 levels)
//     28.181 vs 20.843.
//   Cap form: the filled collapse is at most min(bw,bh)/2
//     plus offsetLoop's tolerance — rect collapse records
//     min/2 + 0.0251 at every size probed (40x6/12/16.46/
//     16.51/20/40), offsetLoop forms at min/2 + 0.025 and
//     not +0.026, and a 500-shape census (random star /
//     ellipse-point polygons, L/U/comb/star/rhombus/kite/
//     trapezoid/house/arrow/dumbbell/spike) found no
//     collapse past min/2 + 0.026 (worst non-rect excess
//     -0.14). So the cap is min(cw,ch)/2 + 0.026 — the
//     record the classifier would emit for the filled rect
//     (ceil-3dp of min/2 + 0.0251) — NOT strict min/2: a
//     40x16.46 child flies its d8.255 ring (excess 0.025
//     past min/2 8.230, the ringcollapsecnt sliver), and a
//     strict cap would drop that flown ring. The exact-hit
//     ring (40x16.51, d == min/2, generator flies 2) still
//     prices under the margin cap — flown count across
//     -eps/exact/+eps is 3/2/3, no threshold form matches
//     all three (ringcollapsecnt §4.1); the exact phantom
//     stands, filed, rather than dropping the sliver.
//   Legit forms unmoved: 16x20 filled (cap 8.026, march
//     already stops at cw/2 8) and tall 12x40 filled (cap
//     6.026 > cw/2 6) price byte-identical. Five-job stored
//     jobs carry no child_outers at all (0 hits, all five).
//   Gate: the cap replaces the omitted raw cap, so it
//     applies only where that cap would have read a real
//     record — filled AND collapse_mm finite in [0, 9999).
//     Absent / NaN / Inf / string / null / negative / 9999
//     (never-collapse fallback) price as today, the
//     islandcollapse absent-field convention; a hostile
//     bbox already fails the island branch to the MRR.
//
// Entry derivation (single level, child entry after the
// island contour entry): feed (hypot(first,3) + first +
// sum(len+pitch) chain)/30 + plunge 5/10 + retract 8/50 +
// horiz |78.175 - (50+cw/2-wallOff)|/50 (island contour
// start 75+toolR+allowance). Wide capped: first 78.600,
// chain [58.280+2.540], horiz 11.350 => 8.156. Base adds
// phantom chain 68.300/30 = 2.277 => 10.433.
//
// Cohort D composition: A fillednotchrunclip prices rect
// filled children as ledge-clipped runs (legit 16x20
// 2.461, the runclip exact form) and its run march already
// stops at min(W,H)/2, so several pins re-measure on the
// composed tree and absent/hostile rect forms price the
// same run march as capped; the cap still bounds non-rect
// filled marches (filledChildRuns null there) and
// filledtipaddback delta rides survivors only.
//
// Run: bun test lib/pipeline/filled_child_collapse_cap.test.ts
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
const small = makeEndmill(3.175, st);

type Child = Record<string, unknown>;

// Wide-but-thin filled child: 40x12, 4x5 top notch (raw
// P114, filled P104, raw collapse 3.500, filled collapse
// 6.025 = cap 6.026 at ceil-3dp).
const wide = (extra: Child = {}): Child => ({
  bbox_mm: [30, 44, 70, 56],
  perimeter_mm: 114,
  shrink: 8,
  start_mm: [70, 50],
  collapse_mm: 3.5,
  notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 14, bbox_mm: [48, 51, 52, 56] }],
  ...extra,
});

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
  } as PlanInputLayer;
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

describe("filled child island rings cap at the filled collapse", () => {
  test("wide 40x12 filled: only the two flown rings price", () => {
    // Flown rings 78.600 + 58.280 (§0); entry derivation in
    // the header. Base prices 5 phantom rings: 10.433.
    expect(incr([wide()])).toBeCloseTo(10.194, 3); // +forward-flat composition
  });

  test("wide 40x12 filled at depth 8: phantom chain removed every level", () => {
    // Base 28.181. Phantom chain feed 68.300/30 per level x3
    // plus the level-boundary horiz: child end moves from
    // the base last ring start x51.585 to the capped x64.285,
    // shortening each of 2 boundary rapids to the outer
    // entry (x86.825) by 12.700/50. 28.181 - 6.830 - 0.508.
    expect(incr([wide()], tool, 0, 0, 8)).toBeCloseTo(34.784, 3);
  });

  test("sliver ring past min/2 still prices (40x16.46, d8.255 flown)", () => {
    // Cap 8.256 keeps the flown sliver ring (len 46.880
    // linear); rings d10.795+ (26.560 / 6.240 / 0 / 0 chain)
    // are phantom. Entry: first 87.520, chain 67.200+2.540
    // and 46.880+2.540, horiz 11.350 => 10.695. Base 12.127.
    const h = 16.46;
    const c = wide({
      bbox_mm: [30, 50 - h / 2, 70, 50 + h / 2],
      perimeter_mm: 2 * (40 + h) + 10,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 14, bbox_mm: [48, 50 + h / 2 - 5, 52, 50 + h / 2] }],
    });
    // Slit composition: d8.255 ring past min/2 flies as a
    // re-entered slit run (childfilledslit), pricing like
    // the exact-hit form 14.949 below, not chained linear.
    expect(incr([c])).toBeCloseTo(14.942, 3);
  });

  test("exact-hit and +eps heights: deep phantom removed, exact ring stands", () => {
    // 40x16.51 (d8.255 == min/2, flown 2 rings): margin cap
    // 8.281 keeps the exact ring (ringcollapsecnt §4.1
    // non-monotonicity, filed) but removes d10.795+.
    // First 87.620, chain 67.300/46.980 + pitch, horiz
    // 11.350 => 10.709. Base 12.147.
    // 40x16.53 (flown 3): same form, 10.714. Base 12.155.
    for (const [h, pin] of [[16.51, 14.949], [16.53, 14.957]] as const) {
      const c = wide({
        bbox_mm: [30, 50 - h / 2, 70, 50 + h / 2],
        perimeter_mm: 2 * (40 + h) + 10,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 14, bbox_mm: [48, 50 + h / 2 - 5, 52, 50 + h / 2] }],
      });
      expect(incr([c])).toBeCloseTo(pin, 3);
    }
  });

  test("allowance moves wallOff: ring 1 past the cap vanishes", () => {
    // Allowance 0.5: d 3.675 forms (74.600), d 6.215 > cap
    // 6.026 vanishes. Horiz |78.675 - 66.325| = 12.350.
    // (hypot(74.6,3)+74.6)/30 + 0.5 + 0.16 + 12.35/50 =
    // 5.882. Base 9.786.
    expect(incr([wide()], tool, 0.5)).toBeCloseTo(5.625, 3);
  });

  test("overcut pulls wallOff in: two rings, third past the cap", () => {
    // Overcut 0.5: wallOff 2.665, d 2.665/5.205 form
    // (82.680 / 62.360), d 7.745 > cap. Horiz 10.840.
    // (hypot(82.68,3)+82.68+62.36+2.54)/30 + 0.887 = 8.554.
    // Base 11.149.
    expect(incr([wide()], tool, 0, 0.5)).toBeCloseTo(10.780, 3); // +forward-flat, contour at wallOff
  });

  test("smaller tool filling a narrower notch caps the same march", () => {
    // EM3.175 (feed 15.88, plunge 5.29, stepover 1.27,
    // stepdown 1.587, depth 3 = 2 levels), 2-wide notch
    // fills: d 1.5875..5.3975 form (91.300 first, chain
    // 81.140/69.980/58.820 + pitch), d 6.6675 > cap 6.026.
    // Entry replica (§0 probe4/5): 47.597. Base 68.742
    // (march to cw/2, 15 rings; phantom chain 165.670/15.88
    // per level x2 + boundary horiz 13.970/50).
    const c = wide({
      // Raw perim 114 = filled 104 + (orig 12 - mouth 2).
      perimeter_mm: 114,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 12, bbox_mm: [49, 51, 51, 56] }],
    });
    expect(incr([c], small)).toBeCloseTo(83.187, 3);
  });

  test("wide filled beside a vanishing unfilled child: no double vanish", () => {
    // The vanishing rect 20x6 (collapse 3.026 <= wallOff)
    // contributes no entry (islandcollapse); the wide
    // child's capped increment is exactly its solo price.
    const vanish: Child = {
      bbox_mm: [40, 47, 60, 53],
      perimeter_mm: 52,
      shrink: 8,
      start_mm: [60, 50],
      collapse_mm: 3.026,
    };
    expect(incr([wide(), vanish])).toBeCloseTo(10.194, 3);
  });
});

describe("filled child collapse cap: legit and hostile controls", () => {
  test("legit filled rings unmoved: 16x20 and tall 12x40", () => {
    // 16x20 (filled_notch_child pin): cap 8.026, march
    // already stops at cw/2 8 — 5.198 base and capped.
    const legit: Child = {
      bbox_mm: [42, 40, 58, 60],
      perimeter_mm: 100,
      shrink: 8,
      start_mm: [58, 50],
      collapse_mm: 3.026,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 32, bbox_mm: [48, 46, 52, 60] }],
    };
    expect(incr([legit])).toBeCloseTo(2.486, 3); // +forward-flat
    // Tall 12x40: cap 6.026 > cw/2 6, no-op — 8.436 both.
    const tall: Child = {
      bbox_mm: [44, 30, 56, 70],
      perimeter_mm: 114,
      shrink: 8,
      start_mm: [56, 50],
      collapse_mm: 2.001,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 14, bbox_mm: [48, 65, 52, 70] }],
    };
    expect(incr([tall])).toBeCloseTo(9.778, 3); // +forward-flat
  });

  test("unfilled wide child: raw collapse cap stands, ring 0 only", () => {
    // No notch / notch too wide for the tool: not filled,
    // raw collapse 3.500 caps the march — ring 0 at d3.175
    // forms (raw perim 114, len 88.600), ring 1 at d5.715
    // vanishes. Entry form: (hypot(88.6,3)+88.6)/30 + 0.5
    // + 0.16 + 11.35/50 = 6.795.
    expect(incr([wide({ notches: [] })])).toBeCloseTo(6.795, 3);
    const tooWide = wide({
      notches: [{ width_mm: 6.35, mouth_mm: 6.35, orig_mm: 14, bbox_mm: [46.825, 51, 53.175, 56] }],
    });
    expect(incr([tooWide])).toBeCloseTo(6.795, 3);
  });

  test("absent / hostile collapse records price as today", () => {
    // No real collapse record => the omitted cap is not
    // replaced; bbox march stands (10.433) exactly.
    const absent = wide();
    delete absent.collapse_mm;
    expect(incr([absent])).toBeCloseTo(10.194, 3);
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, 9999, -1, "3.5", null]) {
      expect(incr([wide({ collapse_mm: v })])).toBeCloseTo(10.194, 3);
    }
  });

  test("hostile bbox fails safe as today, cap invents nothing", () => {
    // Implausible bbox: island branch refuses, MRR path —
    // identical with and without a collapse record (§0).
    for (const bb of [[30, 44, Number.NaN, 56], [30, 44, 20030, 56], [70, 44, 30, 56]]) {
      const withRec = incr([wide({ bbox_mm: bb })]);
      const absent = wide({ bbox_mm: bb });
      delete absent.collapse_mm;
      expect(withRec).toBeCloseTo(incr([absent]), 6);
      expect(withRec).toBeCloseTo(0.661, 3);
    }
  });

  test("smaller tool does not fill the 4-wide notch: raw form unmoved", () => {
    // EM3.175: width 4 >= 2*toolR, no fill; raw collapse
    // 3.500 caps the march at d < 3.500 (rings 1.5875 /
    // 2.8575 on raw perim 114). Base-measured control,
    // cap must not move it.
    expect(incr([wide()], small)).toBeCloseTo(33.775, 3);
  });
});
