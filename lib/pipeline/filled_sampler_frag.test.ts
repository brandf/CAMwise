// v426filledsamplerfrag (filledbandchord §4.1): the filled
// estimator prices every surviving divider fragment as a full
// re-entered run, but the generator's clipRing sampler (2 mm
// step, ringRuns in toolpaths.ts) only flies a fragment when
// a dense sample lands inside it — a sub-step fragment whose
// interval falls between samples never flies, entry and all.
// The interval model (valid islands today; filled-only once
// filledbandchord stacks) and the band model's near-ring
// fragments both price it unconditionally.
//
// Census Dec 10, 2026 (probe in battery log): 60x40 divider
// pocket, ledges [0,18,lx,22] + [rx,18,60,22], gap 6.5 wide
// centred gx, depth 6, EM6.35 (feed 30, plunge 10, stepdown
// 3, stepover 2.54, gap 5). Ring k=5 (d=15.875) survives only
// as two 1.786 mm fragments on its top/bottom edges; ring
// k=6 (d=18.415) as two 0.15 mm fragments. clipRing samples
// the k=5 bottom edge (15.875 -> 44.125, 15 samples, spacing
// 1.883) at 15.875 + i*1.883; the fragment interval
// [gx-0.893, gx+0.893] contains a sample except in miss
// windows of width spacing-len = 0.097 centred between
// samples (gx ~ 26.23, 28.12, 30.00, 31.88, 33.77). Flown
// (buildPocket moves, rapid 50 / vertical feed plunge /
// other feed 3D at feed), phase sweep gx 26..34 step 0.25:
// k=5 fragments fly at 30/33 phases, k=6 at 3/33 (only
// gx = 28, 30, 32, where a k=6 sample at 28.069/30.000/
// 31.931 falls in [gx-0.075, gx+0.075]) — exactly the
// sample-lattice prediction. Headline phases:
//   gx=28.00 both fragment rings fly   flown 116.879
//   gx=30.00 k=5 missed, k=6 flies    flown 114.782
//   gx=26.25 both missed              flown 112.636
// Base est is phase-blind: 146.445 / 146.443 / 146.449
// (band model; its chord/entry terms over-price this form
// by ~30 s overall — filledbandchord owns that — so these
// pins isolate the phase DELTA, not the absolute). The fix
// drops a fragment with no clipRing sample in its interval
// (rect-ring sample lattice: segment starts at the inset
// corners, n = ceil(len/2) samples per edge, as offsetLoop
// + clipRing emit for a rect outline), in both the interval
// model and the band near-fragment form, so the est delta
// tracks the flown delta. Est entry pricing per fragment
// run is heavier than flown (plunge + retract + horiz
// model), so the est delta overshoots the flown 2.097 s;
// the bound below is directional with headroom, residual
// filed in the battery log.
//
// Valid-island combo: a corner island [3,3,9,9] never clips
// rings k=5/k=6, so pocketRings returns those rings whole
// and the ledge clip keeps the rect phase — flown delta
// gx28 -> gx30 is 120.570 -> 118.540, base interval est
// 146.918 -> 146.897 (phase-blind). But an island that DOES
// clip the ring ([8,8,20,20] here) re-segments it in
// pocketRings (1 mm island clip) before the 2 mm ledge
// clip, changing the phase: the fragments fly at every gx
// (flown chains 32 at gx 26.25..33.75) — the fix must not
// drop fragments on island-clipped rings (control pin).
//
// Run: bun test lib/pipeline/filled_sampler_frag.test.ts (pure).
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

function divider(gx: number, gw: number, island?: "corner" | "centre"): PlanInputLayer {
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
  };
  if (island === "corner") {
    est.island_count = 1;
    est.islands = [{ perim_mm: 24, bbox_mm: [3, 3, 9, 9], start_mm: [9, 6], outward_mm: [1, 0] }];
  } else if (island === "centre") {
    est.island_count = 1;
    est.islands = [{ perim_mm: 48, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [1, 0] }];
  }
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}

describe("filled sampler-missed fragments (v426filledsamplerfrag)", () => {
  test("filled-only: k=5 fragments missed at gx=30 price below gx=28 (flown -2.097)", () => {
    const aligned = estPocket(divider(28, 6.5), tool, st);
    const missed = estPocket(divider(30, 6.5), tool, st);
    expect(missed).toBeLessThan(aligned - 2.0);
    expect(missed).toBeGreaterThan(aligned - 9.0);
  });

  test("filled-only: both fragment rings missed at gx=26.25 (flown -4.243 vs gx=28)", () => {
    const aligned = estPocket(divider(28, 6.5), tool, st);
    const missed = estPocket(divider(26.25, 6.5), tool, st);
    expect(missed).toBeLessThan(aligned - 4.0);
    expect(missed).toBeGreaterThan(aligned - 16.0);
  });

  test("valid-island combo, island clear of fragment rings: phase delta priced", () => {
    const aligned = estPocket(divider(28, 6.5, "corner"), tool, st);
    const missed = estPocket(divider(30, 6.5, "corner"), tool, st);
    expect(missed).toBeLessThan(aligned - 2.0);
    expect(missed).toBeGreaterThan(aligned - 7.0);
  });

  test("control: fragment above sampler step (gap 8, k=5 frag 3.286) unchanged", () => {
    // A fragment longer than the 2 mm step always contains a
    // sample; the k=6 fragment (1.65) is centred on a sample
    // at gx=30. Base absolute must not move.
    expect(estPocket(divider(30, 8), tool, st)).toBeCloseTo(135.254166, 6); // composed firstseg/reclip
  });

  test("control: island-clipped rings keep fragments (phase re-segmented)", () => {
    // Island [8,8,20,20] clips rings k=5/k=6 in pocketRings;
    // the fragments fly at gx=30 in the generator, so the
    // interval price must not drop them. Base absolute.
    expect(estPocket(divider(30, 6.5, "centre"), tool, st)).toBeCloseTo(137.152084, 6); // composed
  });

  test("control: filled-only top slot (no fragments) unchanged", () => {
    const est: PlanInputLayer["est"] = {
      area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
      bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
    };
    const layer: PlanInputLayer = {
      layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est,
    };
    expect(estPocket(layer, tool, st)).toBeCloseTo(118.30218748615303, 9); // +0.200 APPROACH exact
  });

  test("hostile: inverted / huge / far ledge bboxes stay finite", () => {
    const base = divider(30, 6.5);
    for (const bbox of [
      [60, 22, 0, 18],
      [-1e6, -1e6, 1e6, 1e6],
      [1e5, 1e5, 1e5 + 10, 1e5 + 4],
      [30, 18, 30, 22],
    ] as [number, number, number, number][]) {
      const layer: PlanInputLayer = {
        ...base,
        est: {
          ...base.est,
          notches: [
            { width_mm: 4, mouth_mm: 4, orig_mm: 58, bbox_mm: bbox },
            { width_mm: 4, mouth_mm: 4, orig_mm: 58, bbox_mm: [33.25, 18, 60, 22] },
          ],
        },
      };
      const got = estPocket(layer, tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });
});
