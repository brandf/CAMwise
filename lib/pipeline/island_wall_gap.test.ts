// L-notch true island-wall gap (finishclipprice §4.1,
// v426notchgap).
//
// The classifier folded the island BBOX side gap into
// min_width. At a reentrant wall the bbox gap overstates the
// true island-to-wall gap, so the planner admits a finish
// tool whose outermost ring the generator clips by the island
// (finish_clipped_by_island: ring-island gap < toolR - 0.01,
// i.e. true gap < dia - 0.01) — the whole loop's finish is
// skipped, wall and island contours alike, but the live plan
// prices it.
//
// Measured §0 (battery_v426notchgap_2026-12-09.log, probe
// ~/workspace/tmp-scratch/v426notchgap/probe.ts): L outer
// (0,0)(70,0)(70,70)(44,70)(44,44)(0,44), island rect
// (14,18)-(54,38). Bbox island gap 14 (left side), true gap 6
// (island top y38 to the notch face y44), pocketNarrowestGap
// 26, so min_width folds to 14. Live planTools on base:
// finishVariant rough EM9.53 -> finish EM6.35 priced 28.600 s;
// bull-nose fillet R2 pair BR9.53R2.00 / BR6.35R2.00 priced
// 28.600 s in every plan. Generator (toolpathsEnvelope, the
// finish-variant plan as stored): finish entry moves 0,
// skipped finish_clipped_by_island — the 28.600 s is phantom.
// EM4.76 (dia < gap) flies.
//
// The fix: the classifier emits the true gap as
// islands[].wall_gap_mm and folds it into min_width, and the
// planner refuses a finish (finishVariant / bull-nose pair)
// whose diameter the true gap clips, mirroring the generator
// rule dia > wall_gap + 0.01. These pins carry wall_gap_mm
// with the stale min_width 14 (a stored layer), so the
// planner guard itself is what is pinned, not the fold.
//
// Run: bun test lib/pipeline/island_wall_gap.test.ts
import { describe, test, expect } from "bun:test";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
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

// The §0 L-notch layer as the classifier emits it today
// (min_width 14 from the bbox gap), plus wall_gap_mm when
// given. Perimeter 280, area 3756, island perim 120.
function notchLayer(opts: {
  fillet?: number | null;
  wallGap?: number;
  minWidth?: number;
}): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 2,
    est: {
      perimeter_mm: 280,
      area_mm2: 3756,
      depth_mm: 8,
      min_width_mm: opts.minWidth ?? 14,
      corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      bbox_mm: [0, 0, 70, 70],
      loop_count: 1,
      island_count: 1,
      islands: [
        {
          perim_mm: 120,
          bbox_mm: [14, 18, 54, 38],
          start_mm: [54, 28],
          outward_mm: [1, 0],
          ...(opts.wallGap !== undefined ? { wall_gap_mm: opts.wallGap } : {}),
        },
      ],
    },
  };
}

function finishEntries(L: PlanInputLayer) {
  const { plans, error } = planTools([L], st, 70, { P01: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans.flatMap((p) =>
    p.layers
      .filter((l) => l.kind === "finish")
      .map((l) => ({
        plan: p.id,
        tool_id: l.tool_id,
        dia: p.tools.find((t) => t.id === l.tool_id)!.dia_mm,
        seconds: l.seconds,
        note: l.note,
      })),
  );
}

describe("planner: won't-fly island finish is not selected (L-notch)", () => {
  test("finishVariant: no finish dia the true gap clips; a flying finish remains", () => {
    const fin = finishEntries(notchLayer({ wallGap: 6 }));
    // Base: EM6.35 finish priced 28.600 s, generator flies 0.
    expect(fin.filter((f) => f.dia > 6.01)).toEqual([]);
    // Not a blanket ban: EM4.76 fits the 6 mm channel and flies.
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
  });

  test("bull-nose fillet pair: no BR dia the true gap clips; a flying pair remains", () => {
    const fin = finishEntries(notchLayer({ fillet: 2, wallGap: 6 }));
    // Base: BR9.53R2.00 / BR6.35R2.00 priced 28.600 s, flies 0.
    expect(fin.filter((f) => f.dia > 6.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  });

  test("bull-nose blocked by the gap: single pass names the uncut fillet", () => {
    const { plans, error } = planTools(
      [notchLayer({ fillet: 2, wallGap: 6 })],
      st,
      70,
      { P01: 10 },
    );
    expect(error).toBeNull();
    const big = plans.find((p) => p.tools.some((t) => t.id === "EM9.53"))!;
    expect(big.layers.some((l) => l.kind === "finish")).toBe(false);
    expect(big.layers[0]!.note).toContain("NOT cut");
    expect(big.layers[0]!.note).toContain("island");
  });

  test("boundary: wall_gap 6.34 admits EM6.35 (generator flies gap >= dia - 0.01)", () => {
    const fin = finishEntries(notchLayer({ wallGap: 6.34 }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("boundary: wall_gap 6.30 refuses EM6.35 (generator clips)", () => {
    const fin = finishEntries(notchLayer({ wallGap: 6.3 }));
    expect(fin.filter((f) => f.dia > 6.31)).toEqual([]);
  });

  test("island touching the wall (wall_gap 0): no finish selected at any dia", () => {
    const fin = finishEntries(notchLayer({ wallGap: 0 }));
    expect(fin).toEqual([]);
  });

  test("absent wall_gap_mm: selects as today, never invented", () => {
    const fin = finishEntries(notchLayer({}));
    expect(fin.some((f) => f.tool_id === "EM6.35" && Math.abs(f.seconds - 28.6) < 0.01)).toBe(true);
  });
});
