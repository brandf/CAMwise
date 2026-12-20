// V4.26 estnocount (anchornocount §4.5): estPocket reads an
// absent/implausible loop_count as contours == 1 even when
// loop_rings is a validated multi-record set, so the ramp /
// tail / entry terms price the merged form for loops the
// records themselves prove. Census Dec 13, 2026 on f5114154
// (two rect loops perim 200/140 shrink 8/8 collapse 20 starts
// [0,0]/[100,0], merged perim 340 shrink 16 area 3400 depth 8,
// EM6.35): explicit loop_count 2 prices 146.5472989408534 s, the same
// layer with the count absent (or 0/-1/1.5/"2"/1001/null/
// Infinity/NaN) prices 132.110868 s, byte-identical to absent
// loop_rings — a 27.667 s under-price. EM1.59: 7560.931241679033 vs
// 7460.900086. First-vanishing validated set 132.110868 vs
// explicit twin 141.318268; 3-record 152.691868 vs 175.123549.
// The record set carries its own count claim: judged at
// records.length, the existing pocketLoopRings validation
// (perim sum vs merged, shrink distribution, field forms) is
// the proof. Contract: a validated count-less set prices in
// estPocket exactly as its explicit-count twin; a bogus /
// unvalidated count-less set, a single record, and every
// explicit count (incl. mismatch) price exactly as base.
// Anchor (anchornocount) and other loopCount consumers are
// untouched. Stored bench job.json carry no loop_rings, so
// the five-job delta is zero; exposure is hand/stored-hand
// plans with a count-less multi set.
//
// Run: bun test lib/pipeline/est_pocket_no_count.test.ts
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

const ring = (over: Record<string, unknown> = {}) => ({
  perim_mm: 200,
  shrink: 8,
  notches: [],
  collapse_mm: 20,
  start_mm: [0, 0],
  outward_mm: [-1, 0],
  offset_mm: [-1, -1],
  ...over,
});
const ring2 = (over: Record<string, unknown> = {}) =>
  ring({ perim_mm: 140, start_mm: [100, 0], ...over });

function price(estOver: Record<string, unknown> = {}, diaMm = 6.35): number {
  const est = {
    bbox_mm: [0, 0, 140, 40],
    perimeter_mm: 340,
    shrink: 16,
    island_count: 0,
    area_mm2: 3400,
    depth_mm: 8,
    notches: [],
    loop_rings: [ring(), ring2()],
    ...estOver,
  };
  const layer = {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  } as unknown as PlanInputLayer;
  return estPocket(layer, makeEndmill(diaMm, st), st, null, 0);
}

describe("estPocket count-less validated loop_rings (anchornocount §4.5)", () => {
  test("validated count-less set prices as its explicit-count twin", () => {
    const twin = price({ loop_count: 2 });
    expect(twin).toBeCloseTo(146.5472989408534, 6);
    expect(price()).toBe(twin);
    for (const c of [0, -1, 1.5, "2", 1001, null, Infinity, NaN]) {
      expect(price({ loop_count: c })).toBe(twin);
    }
    expect(price({}, 1.59)).toBe(price({ loop_count: 2 }, 1.59));
    // JSON round-trip twin.
    const est = JSON.parse(
      JSON.stringify({
        bbox_mm: [0, 0, 140, 40],
        perimeter_mm: 340,
        shrink: 16,
        island_count: 0,
        area_mm2: 3400,
        depth_mm: 8,
        notches: [],
        loop_rings: [ring(), ring2()],
      }),
    ) as Record<string, unknown>;
    expect(price(est)).toBe(twin);
    // Vanishing / filled cutting-filter forms.
    const firstVanish = [ring({ collapse_mm: 1 }), ring2()];
    expect(price({ loop_rings: firstVanish })).toBe(
      price({ loop_count: 2, loop_rings: firstVanish }),
    );
    const allVanish = [ring({ collapse_mm: 1 }), ring2({ collapse_mm: 1 })];
    expect(price({ loop_rings: allVanish })).toBe(
      price({ loop_count: 2, loop_rings: allVanish }),
    );
    const filled = [
      ring({ collapse_mm: 1, notches: [{ width_mm: 2, mouth_mm: 2 }] }),
      ring2(),
    ];
    expect(price({ loop_rings: filled })).toBe(
      price({ loop_count: 2, loop_rings: filled }),
    );
    // 3-record set, absent merged shrink, hairpin shrink,
    // no starts, sentinel collapse: all validated forms.
    const three = {
      perimeter_mm: 480,
      shrink: 24,
      loop_rings: [ring(), ring2(), ring({ perim_mm: 140, start_mm: [0, 100] })],
    };
    expect(price(three)).toBe(price({ loop_count: 3, ...three }));
    expect(price({ shrink: undefined })).toBe(
      price({ loop_count: 2, shrink: undefined }),
    );
    const hairpin = {
      shrink: 7e15,
      loop_rings: [ring({ shrink: 7e15 }), ring2()],
    };
    expect(price(hairpin)).toBe(price({ loop_count: 2, ...hairpin }));
    const noStarts = [
      ring({ start_mm: undefined }),
      ring2({ start_mm: undefined }),
    ];
    expect(price({ loop_rings: noStarts })).toBe(
      price({ loop_count: 2, loop_rings: noStarts }),
    );
    const sentinel = [ring(), ring2({ collapse_mm: 9999 })];
    expect(price({ loop_rings: sentinel })).toBe(
      price({ loop_count: 2, loop_rings: sentinel }),
    );
  });

  test("bogus count-less set prices as absent loop_rings, never throws", () => {
    const absent = price({ loop_rings: undefined });
    expect(absent).toBeCloseTo(132.110868, 6);
    const bogus: Record<string, unknown>[] = [
      { loop_rings: [ring({ perim_mm: 1000 }), ring2({ perim_mm: 1000 })] },
      { loop_rings: [ring({ shrink: 0 }), ring2({ shrink: 0 })] },
      { loop_rings: [ring({ shrink: 100 }), ring2({ shrink: 100 })] },
      { loop_rings: [ring({ shrink: -8 }), ring2({ shrink: 24 })] },
      { loop_rings: [null, ring2()] },
      { loop_rings: [ring(), null] },
      { loop_rings: [ring({ notches: null }), ring2()] },
      { loop_rings: [ring({ collapse_mm: -5 }), ring2()] },
      { loop_rings: [ring({ collapse_mm: NaN }), ring2()] },
      { loop_rings: Array.from({ length: 1001 }, () => ring()) },
      { loop_rings: "bogus" },
      { loop_rings: [ring()] },
      { loop_rings: [] },
    ];
    for (const b of bogus) {
      const v = price(b);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBe(absent);
    }
    // Absent merged perimeter: validation cannot prove the
    // set, so the base form stands exactly (5.640267).
    expect(price({ perimeter_mm: undefined })).toBeCloseTo(5.640267, 6);
  });

  test("explicit counts and absent records are unchanged controls", () => {
    expect(price({ loop_count: 2 })).toBeCloseTo(146.5472989408534, 6);
    expect(price({ loop_count: 1 })).toBe(price({ loop_rings: undefined }));
    // Plausible-but-mismatched explicit count stands as base.
    expect(price({ loop_count: 3 })).toBeCloseTo(154.418268, 6);
    expect(price({ loop_count: 2 }, 1.59)).toBeCloseTo(7560.931241679033, 6);
  });
});
