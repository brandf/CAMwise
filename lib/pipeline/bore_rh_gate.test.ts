// v426borefallback (ramphoriz §4.4): estBore's rh <= 0.05
// fallback stays horizontal. Census on base a0f3ee6: the
// fallback is NOT unreachable in general, and pricing it at
// true 3D would price a cut that never flies — the generator
// fails bore_too_small at rh <= 0.05 (toolpaths.ts buildDrill).
//
// Planner gate today is only tool dia <= 0.8 * hole dia, which
// bounds rh >= 0.1 * hole dia. Under the default sizes
// (smallest EM0.50) that gives rh >= 0.125 * 0.5 = 0.0625 >
// 0.05, so defaults never reach the fallback. But config
// validation accepts any positive standard_endmills_mm: with
// a custom EM0.30, hole dia 0.375 passes 0.3 <= 0.8*0.375 yet
// rh = 0.0375 <= 0.05 — base planTools assigns the bore,
// prices it through the horizontal fallback (4.6 s), ranks it
// Plan A over drilling (14.4 s), and the generator then fails
// bore_too_small on the chosen plan. Reachable iff tool dia
// <= 0.4 (1.25*d <= dia <= d + 0.1).
//
// Fix (M2): both planner gates (boreable/forced-drill and the
// fitting filter) also require the generator's exact
// predicate (dia - d) / 2 > 0.05, so a bore the generator
// would refuse is force-drilled / its mode dies, exactly like
// a diameter no endmill fits. estBore's fallback stays as a
// defensive total for direct callers, horizontal price pinned
// below — it is never assigned, so its price cannot rank a
// plan. Defaults are untouched (rh >= 0.0625 there), so the
// five bench jobs must not move.
//
// Run: bun test lib/pipeline/bore_rh_gate.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estBore,
  makeEndmill,
  planTools,
  standardEndmillSizesMm,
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
// Custom tiny endmill: config validation accepts any positive
// size, so EM0.30 is a legal shelf.
const TINY: ToolplanConfig = { ...CFG, standard_endmills_in: [], standard_endmills_mm: [0.3] };

function drill(dia: number, depth = 3): PlanInputLayer {
  return {
    layer: `DRILL_D${dia}`,
    operation: "drill",
    start_depth: 0,
    cut_depth: depth,
    diameter: dia,
    centres: [[0, 0]],
    est: { hole_dia_mm: dia, hole_count: 1, depth_mm: depth },
  };
}

describe("bore rh gate (v426borefallback)", () => {
  test("rh <= 0.05 bore is never assigned: dia 0.375 / EM0.30 force-drills", () => {
    // rh = 0.0375: generator fails bore_too_small. Base Plan A
    // was the fallback-priced bore (EM0.30, 4.6 s).
    const r = planTools([drill(0.375)], toolplanSettings(TINY));
    expect(r.error).toBeNull();
    for (const p of r.plans) {
      for (const l of p.layers) expect(l.kind).not.toBe("bore");
    }
    const a = r.plans[0]!;
    expect(a.tools.map((t) => t.id)).toEqual(["D0.38"]);
    expect(a.layers[0]!.kind).toBe("drill");
    expect(a.cutting_seconds + a.change_seconds).toBeCloseTo(14.4, 6);
  });

  test("mixed: tiny diameter drills while dia 12 still bores in some plan", () => {
    const cfg: ToolplanConfig = { ...CFG, standard_endmills_in: [], standard_endmills_mm: [0.3, 6.35] };
    const r = planTools([drill(0.375), drill(12, 7)], toolplanSettings(cfg));
    expect(r.error).toBeNull();
    for (const p of r.plans) {
      const tiny = p.layers.find((l) => l.layer === "DRILL_D0.375")!;
      expect(tiny.kind).toBe("drill");
    }
    const boreBig = r.plans.some((p) =>
      p.layers.some((l) => l.layer === "DRILL_D12" && l.kind === "bore" && l.tool_id === "EM6.35"),
    );
    expect(boreBig).toBe(true);
  });

  test("control: rh just above 0.05 still bores (dia 0.41 / EM0.30, rh 0.055)", () => {
    const r = planTools([drill(0.41)], toolplanSettings(TINY));
    expect(r.error).toBeNull();
    const a = r.plans[0]!;
    expect(a.layers[0]!.kind).toBe("bore");
    expect(a.layers[0]!.tool_id).toBe("EM0.30");
    expect(a.cutting_seconds + a.change_seconds).toBeCloseTo(3.0, 6);
  });

  test("control: default sizes cannot reach rh <= 0.05 (min rh 0.0625)", () => {
    // Fitting gate d <= 0.8*dia minimises rh at dia = d/0.8,
    // rh = 0.125*d; smallest default size is 0.5 mm.
    const sizes = standardEndmillSizesMm(toolplanSettings(CFG));
    expect(Math.min(...sizes)).toBe(0.5);
    for (const d of sizes) expect(0.125 * d).toBeGreaterThan(0.05);
    // Boundary instance flies and bores on base and branch:
    // dia 0.625 / EM0.50, rh = 0.0625.
    const r = planTools([drill(0.625)], toolplanSettings(CFG));
    expect(r.error).toBeNull();
    expect(r.plans[0]!.layers[0]!.kind).toBe("bore");
    expect(r.plans[0]!.layers[0]!.tool_id).toBe("EM0.50");
    expect(r.plans[0]!.cutting_seconds).toBeCloseTo(2.8, 6);
  });

  test("decision pin: estBore fallback stays total + horizontal for direct callers", () => {
    // Never assigned after the gate fix; price is the filed
    // horizontal form pi*dia*passes/feed + depth/plunge + 0.5
    // (passes(3, 0.15) = 20, EM0.30 feed 8, plunge 2.67).
    const st = toolplanSettings(TINY);
    st._part_z_top = {};
    const got = estBore(drill(0.375), makeEndmill(0.3, st), st);
    expect(got).toBeCloseTo((Math.PI * 0.375 * 20) / 8 + 3 / 2.67 + 0.5, 6);
  });
});
