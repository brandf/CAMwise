// Planner per-loop island finish admission
// (loopislandattr §4.1, v426loopislandplanner).
//
// islandFinishClipGapMm refuses a finishVariant / bull-nose
// finish for a merged multi-loop layer when ANY island's
// wall_gap_mm clips the finish dia, though the generator
// skips only the clipped loop (finish_clipped_by_island)
// and flies the other loops, and estFinish now prices that
// per loop (v426loopislandattr attribution:
// islands[].loop_index into loop_rings). Live plans lose
// the finish whole; the starkest form is a wall-touching
// island (wall_gap 0, which does not fold into min_width):
// every finish dia clips that loop, so no finish is
// selected at any dia though the clean loop would fly.
//
// Measured §0 (battery_v426loopislandplanner_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426loopislandplanner/
// probe.ts, two R30 loops, cap EM6.35): gap 4.5 on loop 0
// only — EM4.76 finishVariant finish absent (EM3.17, which
// flies both loops, stands), estFinish EM4.76 prices the
// clean loop only at 15.682 s; gap 0 / min_width 60 — no
// finish entry in any plan; bull-nose fillet R2 gap 5 on
// loop 0 only — only the BR4.76R2.00 pair, BR6.35R2.00
// refused though its clean-loop price is 12.203 s. Stored
// five-job census: 0 island layers in any stored job, so
// no production plan moves; the form is fresh-classify
// (gap 0) and stored/hand stale-min_width layers.
//
// The fix: planner admission reads the same attribution —
// refuse only when every loop clips (complete, consistent
// attribution only; absent/bogus attribution refuses as
// today). A partial finish is never silent: its note names
// the clipped loop(s) keeping the rough allowance, and it
// does not satisfy the corner gate for the clipped loop.
//
// Run: bun test lib/pipeline/planner_loop_island_admission.test.ts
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

type Bbox = [number, number, number, number];
const ring = (perim: number, shrink: number, bbox?: Bbox, collapse = 30) => ({
  perim_mm: perim, shrink, notches: [], collapse_mm: collapse,
  ...(bbox ? { bbox_mm: bbox } : {}),
});
const island = (bbox: Bbox, extra: object = {}) => ({
  perim_mm: 62.832, bbox_mm: bbox,
  start_mm: [bbox[2], 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});

// Two R30 loops (perim 188.496, shrink 6.283 each); loop 0
// carries the island unless islands are given. min_width 14
// is the stored/hand stale form (a fresh gap > 0 folds into
// min_width and caps the pocket tool below the clip dia);
// gap 0 does not fold, so its fresh form carries 60.
function layer(opts: {
  gap?: number;
  fillet?: number | null;
  minWidth?: number;
  islands?: ReturnType<typeof island>[];
  est?: Partial<PlanInputLayer["est"]>;
} = {}): PlanInputLayer {
  const islands = opts.islands ??
    [island([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: opts.gap ?? 4.5 })];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
      min_width_mm: opts.minWidth ?? 14, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      bbox_mm: [20, 20, 200, 80] as Bbox, loop_count: 2,
      shrink: 12.566,
      loop_rings: [
        ring(188.496, 6.283, [20, 20, 80, 80]),
        ring(188.496, 6.283, [140, 20, 200, 80]),
      ],
      island_count: islands.length,
      islands,
      ...opts.est,
    },
  };
}

function finishes(L: PlanInputLayer, settings = st) {
  const { plans, error } = planTools([L], settings, 70, { P01: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans.flatMap((p) =>
    p.layers.filter((l) => l.kind === "finish").map((l) => ({
      plan: p.id, tool_id: l.tool_id, seconds: l.seconds, note: l.note,
      dia: p.tools.find((t) => t.id === l.tool_id)!.dia_mm,
    })));
}

describe("planner: partial island clip admits the flying finish", () => {
  test("finishVariant gap 4.5 loop 0 only: EM4.76 admitted, clean-loop price, partial note", () => {
    const fin = finishes(layer({}));
    const em476 = fin.filter((f) => f.tool_id === "EM4.76");
    // Base: absent — whole-layer refusal (§0).
    expect(em476.length).toBeGreaterThan(0);
    // estFinish per-loop price 15.682 s, plan-rounded 15.7.
    expect(em476[0]!.seconds).toBeCloseTo(15.7, 1);
    expect(em476[0]!.note).toContain("clips loop 1 of 2");
    expect(em476[0]!.note).toContain("allowance");
    // The flying-everywhere smaller finish stands as today.
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
  });

  test("gap 0 (wall-touching island, fresh form): a finish is selected", () => {
    const fin = finishes(layer({ gap: 0, minWidth: 60 }));
    // Base: no finish entry in any plan (§0).
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
  });

  test("bull-nose fillet R2 gap 5 loop 0 only: BR6.35 pair admitted at clean-loop price", () => {
    const fin = finishes(layer({ gap: 5, fillet: 2 }));
    const br = fin.filter((f) => f.tool_id === "BR6.35R2.00");
    // Base: only BR4.76R2.00 (§0).
    expect(br.length).toBeGreaterThan(0);
    expect(br[0]!.seconds).toBeCloseTo(12.2, 1);
    expect(br[0]!.note).toContain("clips loop 1 of 2");
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  });

  test("island on loop 1 only: admitted, note names loop 2", () => {
    const fin = finishes(layer({
      islands: [island([175, 40, 195, 60], { loop_index: 1, wall_gap_mm: 4.5 })],
    }));
    const em476 = fin.filter((f) => f.tool_id === "EM4.76");
    expect(em476.length).toBeGreaterThan(0);
    expect(em476[0]!.note).toContain("clips loop 2 of 2");
  });

  test("partial finish does not satisfy the corner gate for the clipped loop", () => {
    // EM3.17 finish (rough EM4.76) clips loop 0 at gap 3.0;
    // its R1.59 would pass max_corner 2.0, but the clipped
    // loop keeps rough R2.38 + allowance corners, so the
    // partial variant must fail the gate. EM1.59 flies both
    // loops and passes legitimately.
    const gated = toolplanSettings({ ...CFG, max_corner_radius_mm: 2.0 });
    const fin = finishes(layer({ gap: 3.0 }), gated);
    expect(fin.filter((f) => f.tool_id === "EM3.17")).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM1.59")).toBe(true);
  });
});

describe("planner: every loop clips / attribution absent or bogus refuses as today", () => {
  test("both loops gap 4.5: no finish dia the gap clips; EM3.17 stands", () => {
    const fin = finishes(layer({
      islands: [
        island([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 4.5 }),
        island([175, 40, 195, 60], { loop_index: 1, wall_gap_mm: 4.5 }),
      ],
    }));
    expect(fin.filter((f) => f.dia > 4.51)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
  });

  test("both loops clip bull-nose: no BR dia the gap clips, note names the gap", () => {
    const L = layer({
      fillet: 2,
      islands: [
        island([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 }),
        island([175, 40, 195, 60], { loop_index: 1, wall_gap_mm: 5 }),
      ],
    });
    const fin = finishes(L);
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  });

  test("no loop_index: whole-layer refusal stands", () => {
    const fin = finishes(layer({
      islands: [island([55, 40, 75, 60], { wall_gap_mm: 4.5 })],
    }));
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
  });

  test("bogus loop_index: refusal stands", () => {
    for (const loop_index of [2, -1, 0.5, Number.NaN]) {
      const fin = finishes(layer({
        islands: [island([55, 40, 75, 60], { loop_index, wall_gap_mm: 4.5 })],
      }));
      expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    }
  });

  test("incomplete attribution: refusal stands", () => {
    // island_count mismatch (a record is missing).
    expect(finishes(layer({ est: { island_count: 2 } }))
      .filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    // loop_rings length mismatch.
    expect(finishes(layer({
      est: { loop_rings: [ring(188.496, 6.283, [20, 20, 80, 80])] },
    })).filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    // perim sum mismatch.
    expect(finishes(layer({
      est: {
        loop_rings: [
          ring(150, 6.283, [20, 20, 80, 80]),
          ring(188.496, 6.283, [140, 20, 200, 80]),
        ],
      },
    })).filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    // island bbox outside its attributed loop.
    expect(finishes(layer({
      islands: [island([155, 40, 175, 60], { loop_index: 0, wall_gap_mm: 4.5 })],
    })).filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    // wall_gap absent on the attributed island: the clip
    // set is unknown, never invented.
    expect(finishes(layer({
      islands: [
        island([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 4.5 }),
        island([160, 40, 180, 60], { loop_index: 1 }),
      ],
    })).filter((f) => f.tool_id === "EM4.76")).toEqual([]);
  });

  test("clean loop degenerate / collapsed: refusal stands", () => {
    // Loop 1 contour <= 0 at EM4.76 (perim 10, shrink 6.283),
    // sums consistent.
    expect(finishes(layer({
      est: {
        perimeter_mm: 198.496,
        loop_rings: [
          ring(188.496, 6.283, [20, 20, 80, 80]),
          ring(10, 6.283, [140, 20, 200, 80]),
        ],
      },
    })).filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    // Loop 1 collapse 2.0 <= EM4.76 toolR: no finish ring
    // forms on the only clean loop.
    expect(finishes(layer({
      est: {
        loop_rings: [
          ring(188.496, 6.283, [20, 20, 80, 80]),
          ring(188.496, 6.283, [140, 20, 200, 80], 2.0),
        ],
      },
    })).filter((f) => f.tool_id === "EM4.76")).toEqual([]);
  });

  test("bbox clip on the other loop (wall_gap wide): every loop clips, refusal", () => {
    // Loop 1 island bbox side gap 4.5 clips EM4.76 though
    // its recorded wall_gap reads wide — inconsistent
    // records, the bbox proof is the safe read.
    const fin = finishes(layer({
      islands: [
        island([55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 4.5 }),
        island([175.5, 40, 195.5, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    }));
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
  });

  test("single clipped loop + child outer: refusal stands (child form residual)", () => {
    const fin = finishes(layer({
      est: {
        perimeter_mm: 188.496, loop_count: 1, shrink: 6.283,
        bbox_mm: [20, 20, 80, 80] as Bbox,
        loop_rings: [ring(188.496, 6.283, [20, 20, 80, 80])],
        child_outers: [{
          bbox_mm: [48, 43, 62, 57] as Bbox, perimeter_mm: 43.982,
          shrink: 6.283, start_mm: [62, 50] as [number, number],
        }],
      },
    }));
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
  });
});
