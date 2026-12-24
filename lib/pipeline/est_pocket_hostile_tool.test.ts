// Ring-count hostile tool params (v426ringcounthostiletool,
// ringcollapsecnt §4.4): estPocket's filled/slot/else/island
// branches read tool dia/stepover and the allowance/overcut
// arguments raw. Census on base 19d97c2 (battery §0, EM6.35
// R3.175 stepover 2.54 feed 30 plunge 10 stepdown 3; else
// 20x16.51 base 5.420, slot 60x10 base 8.501, filled 60x40
// notch base 65.341):
//   stepover NaN prices NaN (else/slot), 0 (filled); Inf
//     prices NaN (filled, 0*Inf ring inset); 0/-0/negative
//     price the 0.1 mm floor form (else 49.640, slot 72.786,
//     filled 1492.528) — the generator instead falls back to
//     dia*0.4 (buildPocket: stepover > 0 ? it : dia*0.4).
//   dia NaN prices NaN everywhere; -Inf throws (else gaps
//     array) / loops (slot count Inf); tiny 1e-9 throws (the
//     floorR pitch cap makes pitch tiny, count ~1e10); 0/-0/
//     negative price invented rings; Inf/huge price 0
//     (else/slot) or the 0.76 plunge/rapid floor (filled).
//     The generator refuses non-finite/<=0 dia loud
//     (profileForPlanTool throws); huge finite flies 0 rings.
//   allowance NaN prices NaN (else/slot), 0 (filled);
//     negative prices invented smaller wallOff rings; -Inf
//     throws; Inf/huge price 0 / filled 0.76. The generator
//     reads allowance > 0 ? it : 0 (buildPocket).
//   overcut NaN prices NaN (else/slot; filled is overcut-
//     blind and prices base); Inf throws (else) / loops
//     (slot tail); huge 1e9 makes else nRings 393,700,790 —
//     traversedRingGaps allocates that array (measured
//     scaling: overcut 1e7 = 3.94M gaps, 593 ms, price
//     3,138,078 s; linear in overcut). The generator flies
//     0 rings for wallOff NaN/+Inf/-Inf and caps pocketRings
//     at k=201 (202 rings) for a hugely negative wallOff.
// Planner exposure: toolplanSettings copies finish_allowance
// / max_overcut / stepover_pct / standard sizes raw (no
// validation), so a hostile config emits NaN stepover (via
// stepover_pct), NaN allowance, NaN overcut limit, NaN dia
// (via standard sizes); stored/hand plans carry the same
// fields into the generator, whose guards above are the
// truth the estimator mirrors.
//
// Guard semantics pinned here (generator form + descriptor
// physical caps): dia non-finite/<=0 prices 0 (generator
// refuses, no price invented), dia clamped at 10000 (10 m
// sheet cap); stepover reads the generator form (<=0/NaN ->
// dia*0.4) capped at 10000; allowance reads the generator
// form (<=0/NaN -> 0) capped at 10000; overcut non-finite
// prices 0 (generator flies 0 rings), finite clamped to
// +-10000; ring counts capped at the generator's 202-ring
// pocketRings cap (traversedRingGaps likewise). The filled
// branch's one-ring degenerate floor (0.76) and its
// overcut-blindness are pre-existing separate decisions
// (ringcollapsecnt §4.2) — pinned unmoved, not conflated.
// Legit prices do not move.
//
// Run: bun test lib/pipeline/est_pocket_hostile_tool.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  traversedRingGaps,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { PlanTool } from "../model/index.ts";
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
st._part_z_top = { P01_P01: 9.5, P02_P02: 8, P01: 13 };
const flat = makeEndmill(6.35, st); // R3.175 stepover2.54 feed30 plunge10 stepdown3

function elseRect(W = 20, H = 16.51): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: W * H, perimeter_mm: 2 * (W + H), min_width_mm: H,
      depth_mm: 3, corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1, notches: [],
    },
  };
}
function slotLayer(): PlanInputLayer {
  return elseRect(60, 10);
}
function filledLayer(H = 40): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: 60 * H - 8, perimeter_mm: 2 * (60 + H) + 8,
      min_width_mm: H, depth_mm: 3, bbox_mm: [0, 0, 60, H],
      shrink: 8, loop_count: 1,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, H - 4, 31, H] }],
    },
  };
}
// Real-container annulus (island branch, descriptor-fields
// fixture): legit island model at overcut 0.66.
function annulus(): PlanInputLayer {
  return {
    layer: "P01_P01__POCKET_D1.50", operation: "pocket", part: "P01_P01",
    start_depth: 0, cut_depth: 1.5,
    est: {
      area_mm2: 1587, perimeter_mm: 144.513, min_width_mm: 5.03, depth_mm: 1.5,
      corner_angles_deg: [], corner_radius_mm: 23, bbox_mm: [26.35, 26.35, 72.35, 72.35],
      shrink: 6.431, loop_count: 1, notches: [], island_count: 1,
      islands: [{ perim_mm: 112.909, bbox_mm: [31.38, 31.38, 67.32, 67.32], start_mm: [67.32, 49.35], outward_mm: [1, 0] }],
      start_mm: [72.35, 49.35], winding_ccw: true,
      child_outers: [{ bbox_mm: [34.35, 34.35, 64.35, 64.35], perimeter_mm: 94.248, shrink: 6.431, start_mm: [64.35, 49.35] }],
    },
  };
}

const BRANCHES: [string, () => PlanInputLayer, number][] = [
  ["else", () => elseRect(), 5.067550232735645 /* stacked measured */],
  ["slot", slotLayer, 8.501308676356832],
  ["filled", () => filledLayer(), 57.792603315095725], // +0.200 APPROACH rapid (chunk2 decomposition)
];
const price = (layer: PlanInputLayer, tool: PlanTool = flat, allow = 0, over = 0) =>
  estPocket(layer, tool, st, null, allow, over);

describe("hostile tool params: controls (legit prices unmoved)", () => {
  test("base, allowance, overcut, exact-integer, one-ring forms", () => {
    for (const [, layer, base] of BRANCHES) {
      expect(price(layer())).toBeCloseTo(base, 9);
    }
    expect(price(elseRect(20, 17.51), flat, 0.5)).toBeCloseTo(4.867687899437388, 9) /* stacked measured */;
    expect(price(elseRect(20, 15.49), flat, 0, 0.5)).toBeCloseTo(5.271421203796903, 9) /* stacked measured */;
    // One-ring degenerate floor (ringcollapsecnt §4.2): untouched.
    expect(price(elseRect(20, 6.35))).toBeCloseTo(2.6854780172128656, 9);
    expect(price(annulus(), flat, 0, 0.66)).toBeCloseTo(31.476, 3);
  });
});

describe("hostile stepover: generator fallback dia*0.4, cap 10000", () => {
  test("NaN/0/-0/negative/-Inf price the base (dia*0.4 == 2.54)", () => {
    for (const [, layer, base] of BRANCHES) {
      for (const v of [NaN, 0, -0, -2, -Infinity]) {
        expect(price(layer(), { ...flat, stepover_mm: v })).toBeCloseTo(base, 9);
      }
    }
    expect(price(annulus(), { ...flat, stepover_mm: NaN }, 0, 0.66)).toBeCloseTo(31.476, 3);
  });

  test("Inf/huge price the capped one-ring form, finite", () => {
    for (const v of [Infinity, 1e9]) {
      // Else/slot pitch is floorR-capped already: same price.
      expect(price(elseRect(), { ...flat, stepover_mm: v })).toBeCloseTo(4.928151086472541, 9);
      expect(price(slotLayer(), { ...flat, stepover_mm: v })).toBeCloseTo(8.501308676356832, 9);
      // Filled steps raw stepover: capped at 10000, one ring.
      expect(price(filledLayer(), { ...flat, stepover_mm: v })).toBeCloseTo(48.56918008319213, 9) // +0.200 APPROACH;
    }
  });
});

describe("hostile dia: generator refuses non-finite/<=0, cap 10000", () => {
  test("NaN/0/-0/negative/-Inf price 0 on every branch", () => {
    for (const [, layer] of BRANCHES) {
      for (const v of [NaN, 0, -0, -2]) {
        expect(price(layer(), { ...flat, dia_mm: v })).toBe(0);
      }
    }
    // -Inf dia: else throws on base; slot/filled counts go
    // Inf and loop (not in-test on base, same guard line).
    expect(price(elseRect(), { ...flat, dia_mm: -Infinity })).toBe(0);
    expect(price(annulus(), { ...flat, dia_mm: NaN }, 0, 0.66)).toBe(0);
  });

  test("Inf refused (0); huge finite clamps to 10000", () => {
    for (const [, layer] of BRANCHES) {
      expect(price(layer(), { ...flat, dia_mm: Infinity })).toBe(0);
    }
    expect(price(elseRect(), { ...flat, dia_mm: 1e9 })).toBe(0);
    expect(price(slotLayer(), { ...flat, dia_mm: 1e9 })).toBe(0);
    expect(price(filledLayer(), { ...flat, dia_mm: 1e9 })).toBe(0); // interval form: no ring, no floor
  });

  test("tiny dia: ring-count cap bounds the pitch-cap explosion", () => {
    for (const [, layer] of BRANCHES) {
      const p = price(layer(), { ...flat, dia_mm: 1e-9 });
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThan(0);
    }
  });
});

describe("hostile allowance: generator form (>0 else 0), cap 10000", () => {
  test("NaN/negative/-Inf/-0 price the base", () => {
    for (const [, layer, base] of BRANCHES) {
      for (const v of [NaN, -2, -0]) {
        expect(price(layer(), flat, v)).toBeCloseTo(base, 9);
      }
    }
    // -Inf allowance: else throws on base; filled count Inf
    // loops (not in-test on base, same guard line).
    expect(price(elseRect(), flat, -Infinity)).toBeCloseTo(5.067550232735645 /* stacked measured */, 9);
    expect(price(slotLayer(), flat, -Infinity)).toBeCloseTo(8.501308676356832, 9);
    expect(price(annulus(), flat, NaN, 0.66)).toBeCloseTo(31.476, 3);
  });

  test("Inf/huge clamp to 10000: else/slot 0, filled degenerate floor", () => {
    for (const v of [Infinity, 1e9]) {
      expect(price(elseRect(), flat, v)).toBe(0);
      expect(price(slotLayer(), flat, v)).toBe(0);
      expect(price(filledLayer(), flat, v)).toBe(0); // interval form: no ring, no floor
    }
  });
});

describe("hostile overcut: non-finite 0 rings, clamp +-10000, count cap", () => {
  test("NaN/Inf/-Inf price 0 on every branch (generator flies 0 rings)", () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(price(elseRect(), flat, 0, v)).toBe(0);
      expect(price(slotLayer(), flat, 0, v)).toBe(0);
      expect(price(annulus(), flat, 0, v)).toBe(0);
      expect(price(filledLayer(), flat, 0, v)).toBe(0);
    }
  });

  test("huge overcut clamps: price equals the 10000 form, bounded", () => {
    expect(price(elseRect(), flat, 0, 1e6)).toBeCloseTo(price(elseRect(), flat, 0, 10000), 9);
    // 202-ring cap binds here too (uncapped count ~3937
    // priced 3006.952 on base): capped form measured.
    expect(price(elseRect(), flat, 0, 10000)).toBeCloseTo(2697.5170864044658, 9);
    // genWallOff<0 MRR gate (chunk15): cut=mrrT 7.874 + tail
    // ring0 extrapolation 2670.489 + feed 17.018 + entry 7.909.
    expect(price(slotLayer(), flat, 0, 1e6)).toBeCloseTo(2703.29043548583, 9);
    expect(price(filledLayer(), flat, 0, 1e6)).toBeCloseTo(73.63396207514198, 9) // +0.200 APPROACH; // genWallOff clamped 0, bounded
    expect(price(elseRect(), flat, 0, -1e6)).toBeCloseTo(0.96, 9);
    expect(price(slotLayer(), flat, 0, -1e6)).toBeCloseTo(0.96, 9); // no-ring floor, else parity
  });

  test("traversedRingGaps caps at the generator 202-ring bound", () => {
    expect(traversedRingGaps(3, 2.54, 3.175)).toEqual([1, 1]);
    expect(traversedRingGaps(1, 2.54, 3.175)).toEqual([]);
    expect(traversedRingGaps(NaN, 2.54, 3.175)).toEqual([]);
    expect(traversedRingGaps(1e6, 2.54, 3.175).length).toBe(201);
    expect(traversedRingGaps(Infinity, 2.54, 3.175).length).toBe(201);
  });

  test("combinations: NaN dia wins 0, NaN stepover+allowance price base", () => {
    expect(price(elseRect(), { ...flat, dia_mm: NaN, stepover_mm: 2.54 })).toBe(0);
    expect(price(elseRect(), { ...flat, stepover_mm: NaN }, NaN)).toBeCloseTo(5.067550232735645 /* stacked measured */, 9);
    expect(price(filledLayer(), { ...flat, stepover_mm: NaN }, NaN)).toBeCloseTo(57.792603315095725, 9); // +0.200 APPROACH
  });
});
