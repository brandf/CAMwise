// Malformed-notch asymmetry (vanishislandcompose §4.1,
// v426malformednotchasym).
//
// A collapse-proven vanishing loop (collapse_mm in [0, toolR])
// drops its flat/helical main contour and its attributed
// island, unless a ledge notch fills it (width < 2*toolR and
// mouth <= 2*toolR). The two finish readers disagreed on
// malformed notch entries: the main flat/helical readers
// prove nothing when any entry is malformed (null / non-object
// / non-finite width or mouth — the loop prices whole), while
// the island reader ignored malformed entries and dropped the
// island on the mere absence of a well-formed ledge
// (isLedgeNotch also demands finite non-negative orig_mm and a
// plausible bbox, which the main readers never read — a ledge
// width/mouth with a bogus orig/bbox, or a negative width/
// mouth the main test reads as filled, priced the main loop
// and dropped its island).
//
// Census §0 on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426malformednotchasym/probe.ts,
// EM6.35 feed 30 plunge 10 depth 8; A = vanishing loop 20x6
// collapse 3.0 + island perim 28 + clean R30, siblings
// unknown; G = vanishing loop perim 240 + wide-gap island +
// clip-proven loop + clean rect, siblings=[]):
//   absent [] / legit wide 9x9 / finite huge width|mouth:
//     A 20.828584, G 18.044201 (main + island both drop)
//   legit ledge 4x4 / non-array notches field:
//     A 19.154090, G 23.018523 (both price)
//   every malformed entry form ([null], [42], ["x"], [{}],
//   NaN/±Inf/string width|mouth, negative width|mouth, ledge
//   width/mouth with NaN/negative/huge orig_mm or absent/
//   degenerate bbox, wide+null, wide+NaN-width):
//     A 14.975389, G 18.044201 (main prices, island drops —
//     the asymmetry; island phantom-in-reverse 4.178701 on A,
//     4.974322 on G)
// Child-host form H (vanishing child + its island): the child
// main and island readers share childFilledPerim, whose
// established semantics are "malformed is no signal, skip
// stands" (filled_notch_child/runclip pins) — both drop,
// consistently — except a null entry or a non-array notches
// field THREW (childFilledPerim / filledChildRuns iterate
// unguarded), as did estPocket on a null entry / non-array
// e.notches. Hostile records must price bounded, never throw.
//
// Model: one vanishing proof for the loop readers — collapse
// in [0, toolR], notches an array of entries each an object
// with finite width_mm/mouth_mm, and none filled by the main
// readers' width/mouth test. Malformed proves nothing: main
// and island both stand, pricing exactly the legit-ledge
// total (the contour perimeter is notch-independent). Legit
// forms (absent, wide, huge-finite, ledge) are byte-identical.
// The child form keeps its no-signal semantics; only the
// throws are guarded to price as the absent form.
//
// Run: bun test lib/pipeline/est_finish_malformed_notch_asym.test.ts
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
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175

type Bbox = [number, number, number, number];
function island(perim: number, bbox: Bbox, extra: Record<string, unknown> = {}) {
  return {
    perim_mm: perim, bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number], ...extra,
  };
}
function ring(perim: number, shrink: number, collapse: number, bbox: Bbox, notches: unknown = []) {
  return { perim_mm: perim, shrink, notches, collapse_mm: collapse, bbox_mm: bbox };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est,
  };
}

const LEDGE = { width_mm: 4, mouth_mm: 4, orig_mm: 20, bbox_mm: [8, 0, 12, 6] as Bbox };
const WIDE = { width_mm: 9, mouth_mm: 9, orig_mm: 27, bbox_mm: [8, 0, 17, 9] as Bbox };

// A: vanishing loop 0 (20x6, collapse 3.0) + its island + clean R30.
function formA(notches: unknown) {
  return {
    perimeter_mm: 240.496, depth_mm: 8, loop_count: 2, shrink: 14.283,
    bbox_mm: [0, 0, 200, 80] as Bbox,
    loop_rings: [
      ring(52, 8, 3.0, [0, 0, 20, 6], notches),
      ring(188.496, 6.283, 30, [140, 20, 200, 80]),
    ],
    island_count: 1,
    islands: [island(28, [5, 1, 15, 5], { loop_index: 0 })],
  } as unknown as PlanInputLayer["est"];
}
// G: vanishing loop 0 (perim 240) + wide-gap island, clip-proven
// loop 1, clean rect loop 2; priced with siblings=[].
function formG(notches: unknown) {
  return {
    perimeter_mm: 480.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
    bbox_mm: [0, 0, 320, 80] as Bbox,
    loop_rings: [
      ring(240, 8, 3.0, [0, 0, 60, 60], notches),
      ring(188.496, 6.283, 30, [90, 20, 150, 80]),
      ring(52, 8, 30, [260, 20, 280, 80]),
    ],
    island_count: 2,
    islands: [
      island(40, [25, 25, 35, 35], { loop_index: 0, wall_gap_mm: 25 }),
      island(62.832, [95, 40, 115, 60], { loop_index: 1, wall_gap_mm: 5 }),
    ],
  } as unknown as PlanInputLayer["est"];
}
// H: parent 100x100 + boss island + vanishing child 20x6 + its island.
function formH(notches: unknown) {
  return {
    perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
    bbox_mm: [0, 0, 100, 100] as Bbox,
    loop_rings: [ring(400, 8, 50, [0, 0, 100, 100])],
    island_count: 2,
    islands: [
      island(240, [20, 20, 80, 80], { loop_index: 0, wall_gap_mm: 20 }),
      island(28, [45, 48, 55, 52], { loop_index: 0 }),
    ],
    child_outers: [{
      bbox_mm: [40, 47, 60, 53] as Bbox, perimeter_mm: 52, shrink: 8,
      start_mm: [60, 50] as [number, number], collapse_mm: 3.0, notches,
    }],
  } as unknown as PlanInputLayer["est"];
}

const MALFORMED: [string, unknown][] = [
  ["[null]", [null]],
  ["[42]", [42]],
  ['["x"]', ["x"]],
  ["[{}]", [{}]],
  ["NaN width", [{ ...LEDGE, width_mm: NaN }]],
  ["NaN mouth", [{ ...LEDGE, mouth_mm: NaN }]],
  ["Inf width", [{ ...LEDGE, width_mm: Infinity }]],
  ["-Inf mouth", [{ ...LEDGE, mouth_mm: -Infinity }]],
  ["negative width", [{ ...LEDGE, width_mm: -4 }]],
  ["negative mouth", [{ ...LEDGE, mouth_mm: -4 }]],
  ["string width", [{ ...LEDGE, width_mm: "4" }]],
  ["ledge, NaN orig", [{ ...LEDGE, orig_mm: NaN }]],
  ["ledge, negative orig", [{ ...LEDGE, orig_mm: -1 }]],
  ["ledge, huge orig", [{ ...LEDGE, orig_mm: 1e9 }]],
  ["ledge, no bbox", [{ width_mm: 4, mouth_mm: 4, orig_mm: 20 }]],
  ["ledge, degenerate bbox", [{ ...LEDGE, bbox_mm: [0, 0, 0, 0] }]],
  ["wide + null", [WIDE, null]],
  ["wide + NaN width", [WIDE, { ...LEDGE, width_mm: NaN }]],
];

describe("estFinish: malformed notch proves nothing for main and island alike", () => {
  test("A form: every malformed entry form prices the legit-ledge total 19.154090", () => {
    for (const [name, notches] of MALFORMED) {
      const v = estFinish(pocket(formA(notches)), tool, st);
      expect(Number.isFinite(v), name).toBe(true);
      expect(v, name).toBeCloseTo(19.154090, 6);
    }
  });

  test("G form (clip sibling, siblings known): malformed prices 23.018523", () => {
    for (const [name, notches] of MALFORMED) {
      const v = estFinish(pocket(formG(notches)), tool, st, []);
      expect(Number.isFinite(v), name).toBe(true);
      expect(v, name).toBeCloseTo(23.018523, 6);
    }
  });

  test("controls byte-identical: absent / wide / huge-finite drop, ledge stands", () => {
    for (const notches of [[], [WIDE], [{ ...LEDGE, width_mm: 1e9 }], [{ ...LEDGE, mouth_mm: 1e9 }]]) {
      expect(estFinish(pocket(formA(notches)), tool, st)).toBeCloseTo(20.828584, 6);
      // G absent/wide/huge: vanish compose drops loop0 +
      // island beside clip-proven loop1, clean loop only
      // 2.772566 (chunk M; 18.044201 was pre-compose
      // loop0-contour+clean, island dropped alone).
      expect(estFinish(pocket(formG(notches)), tool, st, [])).toBeCloseTo(2.772566, 6);
    }
    expect(estFinish(pocket(formA([LEDGE])), tool, st)).toBeCloseTo(19.154090, 6);
    expect(estFinish(pocket(formG([LEDGE])), tool, st, [])).toBeCloseTo(23.018523, 6);
    // Non-array notches field already proved nothing on both readers.
    for (const notches of [null, 42, LEDGE]) {
      expect(estFinish(pocket(formA(notches)), tool, st)).toBeCloseTo(19.154090, 6);
      expect(estFinish(pocket(formG(notches)), tool, st, [])).toBeCloseTo(23.018523, 6);
    }
  });

  test("cross-shift: same malformed record re-priced is byte-identical and unmutated", () => {
    const est = formA([null]);
    const before = JSON.stringify(est);
    const first = estFinish(pocket(est), tool, st);
    const second = estFinish(pocket(est), tool, st);
    expect(second).toBe(first);
    expect(first).toBeCloseTo(19.154090, 6);
    expect(JSON.stringify(est)).toBe(before);
  });
});

describe("child-host form: malformed is no signal on both readers, never throws", () => {
  test("null entry / non-array notches price the absent form 48.408924", () => {
    for (const notches of [[null], [WIDE, null], null, 42, LEDGE]) {
      const v = estFinish(pocket(formH(notches)), tool, st);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(48.408924, 6);
    }
  });

  test("child controls: absent drops, legit ledge stands", () => {
    expect(estFinish(pocket(formH([])), tool, st)).toBeCloseTo(48.408924, 6);
    expect(estFinish(pocket(formH([LEDGE])), tool, st)).toBeCloseTo(50.164926, 6);
  });
});

describe("estPocket: malformed e.notches prices the absent form, never throws", () => {
  const base = {
    perimeter_mm: 220, area_mm2: 2400, depth_mm: 3, loop_count: 1,
    shrink: 8, bbox_mm: [0, 0, 60, 40] as Bbox, min_width_mm: 40,
  };
  test("null entry / non-array field == absent 39.038104", () => {
    for (const notches of [undefined, [], [null], 42]) {
      const est = { ...base, notches } as unknown as PlanInputLayer["est"];
      expect(estPocket(pocket(est), tool, st)).toBeCloseTo(39.038104, 6);
    }
  });
});
