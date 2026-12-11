// Filled-notch child (islandcollapse §4.3, v426fillednotchchild).
//
// A child pocket outline can carry a narrow slot notch the
// generator fills before offsetting (fillNarrowSlots: width <
// 2*toolR and mouth <= 2*toolR), so a ring forms on the FILLED
// outline where the raw outline's collapse_mm <= wall offset.
// The child record carried no notches, so every collapse-based
// skip read the raw collapse alone: estFinish priced no wall
// contour for such a child (the steinerchild skip), and the
// islandcollapse child-ring cap (unmerged on this base,
// VERIFIER READY in the stacked cohort) would price no rough
// rings either. This slice carries the child's notches on the
// record (classifier, conditional emission) and reads them in
// the in-base consumers: estFinish's skip gains the filled
// exception pocketCuttingRings already applies to loop_rings,
// the priced contour is the filled outline's, and the island
// child ring set's perimeter is the filled perimeter. The
// cap-side filled exception rides the islandcollapse landing
// (battery §4) — this branch does not duplicate that open line.
//
// Measured §0 (battery_v426fillednotchchild_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426fillednotchchild/probe.ts;
// outer circle R40 / island R25, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, depth 3, gap 5; flown nominal
// feed/30 + plunge/10 + rapid/50):
//   child 16x20 with a 4-wide, 14-deep slot notch (perim 100,
//   shrink 8, notch width 4 / mouth 4 / orig 32): raw collapse
//   3.026 <= toolR 3.175, filled outline is the 16x20 rect,
//   collapse 8.025. Generator: rough incr +2.546 (filled rings
//   clipped to runs outside the ledge), finish incr +4.444
//   (filled wall contour 72 - 8*3.175 = 46.600 helical + flat).
//   Base estFinish incr 0.000 (collapse skip, no notch data);
//   base estPocket island incr +7.996 (raw-perim ring model:
//   rings 74.600 + chain 54.280 + 2.540, entry terms).
//   Post-fix pins derived from the entry-model arithmetic:
//   finish incr (46.600 + hypot(46.600, 3))/30 + 5/10 +
//   (5+3+10)/50 = 3.970; island incr rings on filled perim 72
//   (46.600 + chain 26.280 + 2.540) = 5.198.
//
// Run: bun test lib/pipeline/filled_notch_child.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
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
const small = makeEndmill(3.175, st);

const NOTCH = { width_mm: 4, mouth_mm: 4, orig_mm: 32, bbox_mm: [48, 46, 52, 60] as [number, number, number, number] };

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [42, 40, 58, 60] as [number, number, number, number],
    perimeter_mm: 100,
    shrink: 8,
    start_mm: [58, 50] as [number, number],
    collapse_mm: 3.026,
    ...extra,
  };
}

function layer(childRec?: ReturnType<typeof child>): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75] as [number, number, number, number],
          start_mm: [75, 50] as [number, number],
          outward_mm: [1, 0] as [number, number],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(childRec ? { child_outers: [childRec] } : {}),
    },
  } as PlanInputLayer;
}

const finishIncr = (c: ReturnType<typeof child>, t = tool) =>
  estFinish(layer(c), t, st) - estFinish(layer(), t, st);
const pocketIncr = (c: ReturnType<typeof child>, t = tool) =>
  estPocket(layer(c), t, st, null, 0, 0) - estPocket(layer(), t, st, null, 0, 0);

describe("filled-notch child: estFinish prices the filled contour", () => {
  test("collapse <= toolR but notch filled for the tool: filled contour priced", () => {
    // Base incr 0.000 (raw-collapse skip); flown finish incr
    // +4.444 (§0). Filled contour 46.600, entry terms as derived.
    expect(finishIncr(child({ notches: [NOTCH] }))).toBeCloseTo(3.97, 3);
  });

  test("forming filled child: contour is the filled outline's, not the raw", () => {
    // Collapse 8.026 > toolR: base prices the raw contour
    // 100 - 8*3.175 = 74.600 (incr 5.835); the generator flies
    // the filled 46.600 (incr 3.970).
    expect(finishIncr(child({ collapse_mm: 8.026, notches: [NOTCH] })))
      .toBeCloseTo(3.97, 3);
  });

  test("mouth exactly 2*toolR still fills (fillNarrowSlots <=)", () => {
    // Filled perim 100 - (32 - 6.35) = 74.350, contour 48.950.
    const n = { ...NOTCH, mouth_mm: 6.35 };
    expect(finishIncr(child({ notches: [n] }))).toBeCloseTo(4.126, 3);
  });

  test("no notches on the record: stored record keeps the collapse skip", () => {
    expect(finishIncr(child())).toBeCloseTo(0, 6);
    expect(finishIncr(child({ notches: [] }))).toBeCloseTo(0, 6);
  });

  test("notch too wide for the tool is not filled: skip stands", () => {
    // Width 6.35 == 2*toolR: fillNarrowSlots fills width <
    // 2*toolR only, so the raw outline governs and vanishes.
    const n = { ...NOTCH, width_mm: 6.35, mouth_mm: 6.35 };
    expect(finishIncr(child({ notches: [n] }))).toBeCloseTo(0, 6);
  });

  test("smaller tool does not fill the notch and prices the raw contour", () => {
    // EM3.175: width 4 >= 2*toolR 3.175, no fill; collapse
    // 3.026 > toolR 1.5875, raw contour 100 - 8*1.5875 = 87.300
    // at feed 15.88 / plunge 5.29 (probe-measured base incr).
    expect(finishIncr(child({ notches: [NOTCH] }), small)).toBeCloseTo(12.303, 3);
  });

  test("malformed notch data is no signal: skip stands, never invented", () => {
    const bad = { width_mm: Number.NaN, mouth_mm: 4, orig_mm: 32, bbox_mm: NOTCH.bbox_mm };
    expect(finishIncr(child({ notches: [bad] }))).toBeCloseTo(0, 6);
    const inverted = { ...NOTCH, orig_mm: 2 };
    expect(finishIncr(child({ notches: [inverted] }))).toBeCloseTo(0, 6);
  });
});

describe("filled-notch child: island ring set on the filled perimeter", () => {
  test("child rings price on filled perim 72, not raw 100", () => {
    // Base incr +7.996 (raw-perim rings); filled-perim rings
    // 46.600 + chain 26.280 + 2.540, same entry terms (§0
    // derivation). Flown rough incr +2.546 — the closed-ring
    // model still over-prices the ledge-clipped runs (battery
    // §4), but the perimeter it prices is the outline flown.
    expect(pocketIncr(child({ notches: [NOTCH] }))).toBeCloseTo(2.486, 3); // runclip + forward-flat stacked: ledge-clipped runs, measured fresh (v426filledchildforward)
  });

  test("no notches: raw collapse bound prices no child ring", () => {
    // v426islandcollapse: collapse 3.026 <= wallOff 3.175, the
    // child ring never forms (stacked re-pin, measured fresh).
    expect(pocketIncr(child())).toBeCloseTo(0, 6);
  });

  test("notch too wide for the tool: raw collapse bound stands", () => {
    const n = { ...NOTCH, width_mm: 6.35, mouth_mm: 6.35 };
    expect(pocketIncr(child({ notches: [n] }))).toBeCloseTo(0, 6);
  });
});
