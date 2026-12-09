// V4.24 slice 8: the island branch — port V3's (B) island-pocket
// pricing to the V4 estimator, re-derived from V4's actual island
// layers. V4 has NO island branch: an island pocket falls through
// to the MRR cut, which sweeps the full outer disc (island included)
// and prices every ring once — while the generator re-enters from
// clearance (ring 0 ramp + flat, island contours ramp + flat, each
// run ramp + backward flat).
//
// MILESTONE 1 (this file, RED): the annulus pin. Real-container
// P01_P01__POCKET_D1.50 as classified — the ONLY island layer in
// the five jobs (kookabus P03 D6.00, the V3 live instance, has no
// V4 instance). Outer circle R23, concentric island boss R17.97,
// child pocket Ø30 (R15) nested in the island, EM6.35, overcut
// 0.66 mm/side, 1 level. Motion (probe, 23 moves): cut 28.164 s,
// plunge 1.65, rapid 1.568, total 31.382. Pre-island-branch est
// (the MRR fallback, still what the no-island-records test below
// prices): 25.937 (mrrT 20.827 + tail 4.280 + plunge 0.50 +
// rapid 0.33) — cut gap -3.06, total gap -5.45. (At slice-8 M1
// the tail was overcut-blind — wall toolR, tail 4.136, est
// 25.793, gaps -3.20/-5.59; V4.24 D33.00 d9bf518 made the tail
// overcut-aware at genWallOff = 3.175-0.66-0.01 = 2.505, moving
// only the tail by 6.431*0.67/30 = 0.144. The 25.8 pin went
// stale then; v426islandpin re-pinned it, battery §0.)
//
// The filed -24.03 cut gap does NOT reproduce: it compares the
// motion cut against the then-tail alone (4.136 - 28.164),
// dropping the 20.827 mrrT. Under the standard cut definition
// (mrrT + tail, as for every other layer) the MRR-fallback cut
// gap is -3.06.
//
// Hand-computed island-model prediction (battery_v424h §1):
// feed E1 2x128.403 + E2 2x132.856 + E3 2x78.138 + chain 149.206
// + inter-ring feeds 10.16 = 838.161 mm / 30 = 27.939 s; plunge
// 3 x 0.5 = 1.50; rapid 3 x 0.13 + (0.2 + 0.013 + 0.173) =
// 0.776; TOTAL 30.21 s. Residuals after the model (filed):
// first-approach rapid (E3, -0.76), gap-definition
// plunge/retract (-0.18), shrink error (folded in — sFactor
// 6.431 until slice 6 lands 2*pi).
//
// Run: bun test lib/pipeline/island_branch.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { loopStartMm, loopCcw, loopStartOutwardMm } from "./classify.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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

function settingsWithTops(tops: Record<string, number>) {
  const st = toolplanSettings(CFG);
  st._part_z_top = tops;
  return st;
}

describe("island branch (V4.24 slice 8)", () => {
  // Real-container P01_P01__POCKET_D1.50 as classified, with
  // the island-branch inputs the classifier will emit in M2
  // (V3 shape: per-island records, outer start + winding,
  // child outers). Values are the real job's: outer bbox
  // [26.35,26.35,72.35,72.35], island bbox
  // [31.38,31.38,67.32,67.32] (gap 5.03 all round), child
  // bbox [34.35,34.35,64.35,64.35] (the D6.50 pocket).
  function annulusLayer(): PlanInputLayer {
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
        shrink: 6.431,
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
            shrink: 6.431,
            start_mm: [64.35, 49.35],
          },
        ],
      },
    };
  }

  test("annulus prices its entries, not the MRR area sweep", () => {
    const st = settingsWithTops({ P01_P01: 9.5, P02_P02: 8 });
    const got = estPocket(annulusLayer(), makeEndmill(6.35, st), st, null, 0.0, 0.66);
    // RED in slice-8 M1 (base returned the MRR fallback
    // 25.793: mrrT 20.827 + tail 4.136 + plunge 0.50 + rapid
    // 0.33; the fallback is 25.937 since D33.00's
    // overcut-aware tail — see header). Green since slice-8
    // M2 landed the island case. The +/-0.5 band absorbs the hand
    // computation's rounding (bbox/perim to 3dp) and the
    // shrink error (sFactor 6.431 vs true 2*pi, ~0.24 s).
    expect(got).toBeCloseTo(30.21, 0);
    expect(got).toBeGreaterThan(28);
  });

  test("loop helpers on a lone circle (the annulus outer loop)", () => {
    // A lone circle has one segment and one start point, so
    // the segment-start signed area degenerates to zero —
    // loopCcw falls back to the densified poly (same wire,
    // same order). Without the fallback the annulus has no
    // winding_ccw and the island guard fails safe to the MRR.
    const circle: ClassSeg = { kind: "circle", c: { x: 49.35, y: 49.35 }, r: 23 };
    const poly: Pt[] = [];
    for (let i = 0; i < 12; i++) {
      const a = (i * 30 * Math.PI) / 180;
      poly.push({ x: 49.35 + 23 * Math.cos(a), y: 49.35 + 23 * Math.sin(a) });
    }
    expect(loopStartMm([circle])).toEqual([72.35, 49.35]);
    expect(loopCcw([circle])).toBeNull();
    expect(loopCcw([circle], poly)).toBe(true);
    expect(loopStartOutwardMm([circle], poly)).toEqual([[72.35, 49.35], [1, 0]]);
  });

  test("no island records, no island model — the MRR path stands", () => {
    // The same layer without the island-branch inputs must
    // price on the MRR path: the guards fail safe (island
    // records absent; island_count stays 1, so the
    // else-branch ring cap/feed guard also fails and the
    // cut is mrrT alone). Decomposition (EM6.35: feed 30,
    // plunge 10, stepover 2.54, gap 5, 1 pass):
    //   mrrT   = 1587/(30*2.54)           = 20.826772
    //   tail   = (144.513-6.431*2.505)/30 =  4.280112
    //   plunge = 5/10                     =  0.50
    //   rapid  = (5+1.5)/50 + 10/50       =  0.33
    //   total                             = 25.936883
    // The tail is overcut-aware since V4.24 D33.00
    // (d9bf518): ring 0 sits at the generator's genWallOff
    // = 3.175-0.66-0.01 = 2.505, not toolR (the pre-D33.00
    // tail 4.136486 at wall 3.175 priced a ring the
    // generator never cuts at that offset; the old 25.8
    // pin went stale by exactly the tail delta
    // 6.431*0.67/30 = 0.143626, mrrT/plunge/rapid
    // unchanged). Adjudication: battery_v426islandpin §0 —
    // estimator correct (the generator's wallOff,
    // toolpaths.ts buildPocket), pin stale, re-pinned here.
    const st = settingsWithTops({ P01_P01: 9.5, P02_P02: 8 });
    const layer = annulusLayer();
    delete layer.est.islands;
    delete layer.est.start_mm;
    delete layer.est.winding_ccw;
    delete layer.est.child_outers;
    const got = estPocket(layer, makeEndmill(6.35, st), st, null, 0.0, 0.66);
    const mrrT = 20.826771654;
    const tail = 4.2801115;
    const plunge = 0.5;
    const rapid = 0.33;
    expect(got).toBeCloseTo(mrrT + tail + plunge + rapid, 6);
  });
});
