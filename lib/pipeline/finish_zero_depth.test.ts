// V4.26 finishzerodepth: a zero-depth pocket finish must fly
// and price nothing — facingphantomzero parity, one pass over.
//
// Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426finishzerodepth/probe.ts, 100x60
// sharp rect, perim 320, shrink 8, EM6.35 feed 30 plunge 10):
// - estFinish depth 0 prices 20.440 s (the flat contour twice:
//   helical hypot(contour, 0) + planar, + entry/retract) — the
//   source residual's 15.470 s probe rect is the same form.
// - The generator AGREES with that price today, which is the
//   bug's other half: buildPocket's rough levels are empty at
//   depth <= 0 (zero_depth skip, zero entries), but the finish
//   block is unconditional, so a finish entry flies the flat
//   wall contour twice at the surface (589.200 mm feed at
//   z = top, plunge 5, retract 5) while recording the
//   zero_depth skip on the same entry. Negative depth flies
//   it helically UPWARD (z top -> top+1). Zeroing the estimate
//   alone would under-price flown moves and leave the surface
//   scoring in the G-code; the fix is parity both sides —
//   generator flies nothing, estimator prices nothing.
// - Planner-reachable: planTools on the zero-depth pocket
//   (corner R1) emits finish variants (rough + finish, finish
//   19.6-39.9 s by tool) — no depth gate in finishVariant or
//   the bull-nose pair. Stored five-job census: no zero/neg
//   cut_depth layer in any stored job, so no stored exposure;
//   the form is classifier/hand-plan reachable only.
// - Depth authority is depthMm (plausible est.depth_mm, else
//   cut_depth, else 0), the facingphantomzero authority:
//   depth_mm 0 over cut_depth 2 prices 0; depth_mm 2 over
//   cut_depth 0 prices the positive contour; hostile depth in
//   both fields (negative/NaN/infinite/huge) prices 0, never
//   NaN; a bogus depth_mm beside a positive cut_depth falls
//   back to cut_depth. The generator guard is its own
//   authority (zLevels empty), so a stored record whose
//   cut_depth is truly <= 0 flies nothing whatever est says.
// - Seconds 0 drops the entry from pricedTravelSeconds
//   (orderTravelMm/firstApproachCount skip), so no phantom
//   travel/approach anchors on the finish that never flies.
//   The finish tool-change count is the facingtoolchange
//   residual class (filed §4, not this slice).
//
// Run: bun test lib/pipeline/finish_zero_depth.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  planTools,
  pricedTravelSeconds,
  toolplanSettings,
  type E3Entry,
  type PlanInputLayer,
} from "./toolplan.ts";
import { buildPocket } from "../execution/toolpaths.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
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

// 100x60 sharp rect pocket, corner R1 (finish-variant shape).
function pocket(cutDepth: number, depthMm: number | undefined): PlanInputLayer {
  return {
    layer: "P01__POCKET",
    part: "P01",
    operation: "pocket",
    start_depth: 0,
    cut_depth: cutDepth,
    floor_z: 10 - cutDepth,
    est: {
      area_mm2: 6000,
      perimeter_mm: 320,
      min_width_mm: 60,
      ...(depthMm !== undefined ? { depth_mm: depthMm } : {}),
      bbox_mm: [0, 0, 100, 60],
      loop_count: 1,
      shrink: 8,
      corner_radius_mm: 1,
    },
  };
}

describe("zero-depth finish prices nothing (v426finishzerodepth)", () => {
  test("depth_mm 0 / absent-with-cut 0: estFinish 0 (base 20.440)", () => {
    expect(estFinish(pocket(0, 0), tool, st, [])).toBe(0);
    expect(estFinish(pocket(0, undefined), tool, st, [])).toBe(0);
  });

  test("depth authority: depth_mm 0 over cut 2 prices 0; depth_mm 2 over cut 0 stands", () => {
    expect(estFinish(pocket(2, 0), tool, st, [])).toBe(0);
    expect(estFinish(pocket(0, 2), tool, st, [])).toBeCloseTo(20.480226, 6);
  });

  test("hostile depths price 0, never NaN or a flat contour", () => {
    for (const d of [-1, NaN, Infinity, -Infinity, 1e9]) {
      expect(estFinish(pocket(d, d), tool, st, [])).toBe(0);
    }
    // Bogus depth_mm beside a positive cut_depth: the
    // depthMm fallback prices the real depth (base pin).
    expect(estFinish(pocket(8, NaN), tool, st, [])).toBeCloseTo(20.60362, 5);
    expect(estFinish(pocket(8, -5), tool, st, [])).toBeCloseTo(20.60362, 5);
  });

  test("positive depth unchanged: depth 8 pin, hair depth still priced", () => {
    expect(estFinish(pocket(8, 8), tool, st, [])).toBeCloseTo(20.60362, 5);
    expect(estFinish(pocket(0.001, 0.001), tool, st, [])).toBeCloseTo(20.44002, 5);
  });

  test("planner: zero-depth finish variant carries 0 finish seconds", () => {
    const { plans, error } = planTools([pocket(0, 0)], st, { P01: 100 }, { P01: 10 });
    expect(error).toBeNull();
    const finishLayers = plans.flatMap((p) => p.layers.filter((l) => l.kind === "finish"));
    expect(finishLayers.length).toBeGreaterThan(0);
    for (const l of finishLayers) expect(l.seconds).toBe(0);
    // Positive control: the same shape at depth 2 prices its finish.
    const pos = planTools([pocket(2, 2)], st, { P01: 100 }, { P01: 10 });
    const posFinish = pos.plans.flatMap((p) => p.layers.filter((l) => l.kind === "finish"));
    expect(posFinish.length).toBeGreaterThan(0);
    for (const l of posFinish) expect(l.seconds).toBeGreaterThan(0);
  });

  test("travel: zero-depth finish between pockets adds no jump, no approach", () => {
    const pk = (x: number): E3Entry => ({
      operation: "pocket",
      kind: "endmill",
      tool,
      seconds: 10,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: {
        layer: `PK${x}`, operation: "pocket", start_depth: 0, cut_depth: 3,
        est: { entry_mm: [x, 0], exit_mm: [x, 0] },
      },
    });
    const zeroFinish: E3Entry = {
      operation: "pocket",
      kind: "finish",
      tool,
      seconds: estFinish(pocket(0, 0), tool, st, []),
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: {
        ...pocket(0, 0),
        est: { ...pocket(0, 0).est, start_mm: [50, 50], outward_mm: [0, 1] },
      },
    };
    const withFinish = pricedTravelSeconds([pk(0), zeroFinish, pk(30)]);
    const without = pricedTravelSeconds([pk(0), pk(30)]);
    expect(withFinish.travelMm).toBe(without.travelMm);
    expect(withFinish.firstApproachCount).toBe(without.firstApproachCount);
    expect(withFinish.travelPricedS).toBe(without.travelPricedS);
    const first = pricedTravelSeconds([zeroFinish, pk(30)]);
    expect(first.travelMm).toBe(0);
    expect(first.firstApproachCount).toBe(1);
  });

  test("cross-shift: stored record round-trip prices identically, repeat byte-identical", () => {
    // A record written pre-fix (JSON stored job form) read
    // post-fix: zero-depth prices 0, positive depth keeps its
    // pin, and re-pricing is deterministic.
    const storedZero = JSON.parse(JSON.stringify(pocket(0, 0))) as PlanInputLayer;
    const storedPos = JSON.parse(JSON.stringify(pocket(8, 8))) as PlanInputLayer;
    expect(estFinish(storedZero, tool, st, [])).toBe(0);
    expect(estFinish(storedPos, tool, st, [])).toBeCloseTo(20.60362, 5);
    expect(estFinish(storedPos, tool, st, [])).toBe(estFinish(storedPos, tool, st, []));
    const plan1 = planTools([storedZero], st, { P01: 100 }, { P01: 10 });
    const plan2 = planTools([storedZero], st, { P01: 100 }, { P01: 10 });
    expect(JSON.stringify(plan1.plans)).toBe(JSON.stringify(plan2.plans));
  });
});

describe("zero-depth finish flies nothing (generator parity)", () => {
  const rect = {
    layer: "P",
    segs: ([[0, 0], [100, 0], [100, 60], [0, 60]] as [number, number][]).map(
      ([a, b], i, pts) => {
        const [c, d] = pts[(i + 1) % pts.length]!;
        return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
      },
    ),
    closed: true,
  };
  const EM = {
    id: "EM6.35", kind: "endmill" as const, dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 3, stepover_mm: 2.54,
  };
  const gen = (cutDepth: number) =>
    buildPocket(
      { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: cutDepth, floor_z: 10 - cutDepth } as never,
      { operation: "pocket", kind: "finish", layer: "P", tool_id: "EM6.35", allowance_mm: 0, tabs: null } as never,
      EM as never,
      { name: "P", z_top: 10, top_z: 10 } as never,
      15,
      [rect as never],
    );

  test("cut_depth 0 / negative / NaN: one zero-move entry, zero_depth skip recorded", () => {
    for (const cut of [0, -1, NaN]) {
      const entries = gen(cut);
      expect(entries.length).toBe(1);
      expect(entries[0]!.moves).toEqual([]);
      expect(entries[0]!.skipped.some((s) => s.reason === "zero_depth")).toBe(true);
    }
  });

  test("positive depth unchanged: finish contour flies (11 moves, base census)", () => {
    const entries = gen(8);
    expect(entries.length).toBe(1);
    expect(entries[0]!.moves.length).toBe(11);
    expect(entries[0]!.skipped).toEqual([]);
    const hair = gen(0.001);
    expect(hair[0]!.moves.length).toBe(11);
  });
});
