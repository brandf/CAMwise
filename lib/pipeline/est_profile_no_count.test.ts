// estProfile prices a validated count-less multi-record
// loop_rings set as its explicit-count twin
// (v426profilenocount, estnocount §4.2 profile arm).
//
// loopCount() reads an absent/implausible loop_count as 1, so
// estProfile priced entry/tab/helical/rapids/bottom terms for
// one contour even when loop_rings was a validated multi-wire
// set (census EM6.35, two 96-perim shrink-8 wires, merged
// 192/16, depth 8: explicit 2 = 24.093452, absent count =
// 18.846254, byte-identical to absent loop_rings; the
// vanishing-wire form over-priced 18.846254 vs twin 11.802508
// because the vanishing proof needs rings.length == contours).
// The set carries its own count claim: judged at
// records.length, the perim-sum + shrink proof estProfile
// itself trusts (ringsOk / loopRingsShrinkOk) validates it,
// and a validated count-less set must price exactly as its
// explicit twin. Bogus/unvalidated sets and every plausible
// explicit count keep the loopCount reading, byte-identical.
// Run: bun test lib/pipeline/est_profile_no_count.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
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
const toolS = makeEndmill(1.59, st);

const ring = (p: number, s: number, extra: object = {}) => ({
  perim_mm: p, shrink: s, collapse_mm: 20, notches: [] as never[],
  start_mm: [0, 0] as [number, number], ...extra,
});
function L(name: string, est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: name, operation: "profile", part: "P06", start_depth: 0, cut_depth: 8, est };
}
const base = (extra: object = {}) => ({
  perimeter_mm: 192, depth_mm: 8, shrink: 16,
  loop_rings: [ring(96, 8), ring(96, 8, { start_mm: [100, 0] })], ...extra,
}) as PlanInputLayer["est"];
const price = (est: PlanInputLayer["est"], t = tool, name = "THROUGH_CUT") =>
  estProfile(L(name, est), t, st);

describe("estProfile: validated count-less loop_rings = explicit twin", () => {
  test("absent + implausible counts price the twin 24.093452", () => {
    expect(price(base({ loop_count: 2 }))).toBeCloseTo(24.093452, 6);
    expect(price(base())).toBeCloseTo(24.093452, 6);
    for (const c of [0, -1, 1.5, "2", 1001, null, Infinity, NaN]) {
      expect(price(base({ loop_count: c }))).toBeCloseTo(24.093452, 6);
    }
    expect(price(JSON.parse(JSON.stringify(base())))).toBeCloseTo(24.093452, 6);
    expect(price(base(), toolS)).toBeCloseTo(price(base({ loop_count: 2 }), toolS), 9);
    expect(price(base(), toolS)).toBeCloseTo(242.368062, 6);
  });

  test("validated forms equal their twins", () => {
    const forms: [object, number, string?][] = [
      // unequal wires (helical per-loop form; pin net of
      // the chunk1 vanishing-wire phantom capramp term
      // -0.015782, twin equality exact)
      [{ perimeter_mm: 200, depth_mm: 8, shrink: 16, loop_rings: [ring(10, 8), ring(190, 8)] }, 21.186187],
      // no merged shrink (Steiner fallback contour)
      [{ perimeter_mm: 192, depth_mm: 8, loop_rings: [ring(96, 8), ring(96, 8)] }, 25.183629],
      // bare records: no collapse/notches/start fields
      [{ perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: [{ perim_mm: 96, shrink: 8 }, { perim_mm: 96, shrink: 8 }] }, 24.093452],
      // vanishing wire (collapse + min-width proof; same
      // -0.015782 phantom-ramp removal)
      [{ perimeter_mm: 192, depth_mm: 8, shrink: 16,
         loop_rings: [ring(96, 8, { collapse_mm: 1 }), ring(96, 8)],
         loops: [{ perimeter_mm: 96, min_width_mm: 4 }, { perimeter_mm: 96, min_width_mm: 40 }] }, 11.786726],
      // outer profile
      [base(), 34.009203, "PROFILE"],
    ];
    for (const [est, pin, name] of forms) {
      const n = (est as { loop_rings: unknown[] }).loop_rings.length;
      expect(price(est as PlanInputLayer["est"], tool, name)).toBeCloseTo(pin, 6);
      expect(price({ ...est, loop_count: n } as PlanInputLayer["est"], tool, name)).toBeCloseTo(pin, 6);
    }
    const three = { perimeter_mm: 288, depth_mm: 8, shrink: 24, loop_rings: [ring(96, 8), ring(96, 8), ring(96, 8)] };
    expect(price(three as PlanInputLayer["est"])).toBeCloseTo(34.940178, 6);
    expect(price({ ...three, loop_count: 3 } as PlanInputLayer["est"])).toBeCloseTo(34.940178, 6);
  });

  test("bogus count-less sets price the absent form, never throw", () => {
    const absent = 18.846254;
    const bogus: object[] = [
      { perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: [ring(500, 8), ring(500, 8)] },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: [ring(96, 0), ring(96, 0)] },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: [ring(96, -8), ring(96, 24)] },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: [null, ring(96, 8)] },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: [] },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16, loop_rings: "x" },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16,
        loop_rings: Array.from({ length: 1001 }, () => ring(192 / 1001, 16 / 1001)) },
      { perimeter_mm: 192, depth_mm: 8, shrink: 16 },
    ];
    for (const est of bogus) {
      const v = price(est as PlanInputLayer["est"]);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(absent, 6);
    }
    // single record / absent merged perimeter stand as base
    expect(price({ perimeter_mm: 96, depth_mm: 8, shrink: 8, loop_rings: [ring(96, 8)] } as PlanInputLayer["est"]))
      .toBeCloseTo(11.186726, 6);
    expect(price({ depth_mm: 8, shrink: 16, loop_rings: [ring(96, 8), ring(96, 8)] } as PlanInputLayer["est"]))
      .toBeCloseTo(0, 6);
  });

  test("explicit controls stand byte-identical", () => {
    expect(price(base({ loop_count: 1 }))).toBeCloseTo(18.846254, 6);
    expect(price(base({ loop_count: 3 }))).toBeCloseTo(27.881593, 6);
  });
});
