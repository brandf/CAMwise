// Child-hosted recorded unattributed island beside an
// attributed clip (recordedgapinfer §4.4,
// v426childhostattrib).
//
// A child island whose record carries wall_gap_mm but no
// loop_index is already resolved to its child host by
// geometry (smallest valid child bbox containing it — the
// single-form child subtraction stands: parent clean +
// child clipped prices 62.168 with or without loop_index).
// Beside an attributed clipped loop, though, both
// attributed gates still require loop_index on EVERY
// island, so the child resolution does not complete
// attribution: estFinish falls through to the child-only
// subtraction and prices the clipped parent loop whole,
// and the planner refuses the partial finish whole.
//
// Measured §0 (battery_v426childhostattrib_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426childhostattrib/,
// EM6.35, depth 8, sharp rects): loop0 100x100 island
// gap 5 (clips), child 40x40 inside that island with its
// island gap 5 to the child wall (clips), clean loop1
// 60x60 — generator flies loop1 only, nominal 15.272.
// Attributed control (child island loop_index 0): est
// 15.272, planner EM6.35 partial 15.3 note "clips loop 1
// of 2", bull BR9.53/BR6.35 partial. Child island
// loop_index absent, wall_gap_mm 5 recorded: est 62.168
// (clipped loop0 + its island priced whole), no EM6.35
// finish, bull BR4.76 only. Clean child (gap 10):
// attributed 31.516, unattributed 78.412. Both loops
// attributed-clipped + unattributed child: est 68.471
// vs attributed 0 (planner refuses either way — every
// loop clips). Stored five-job census: 0 islands /
// 0 child_outers / 0 unattributed in every bench job.json
// — stored/hand form (loop_index stripped from the child
// island record only), no production delta expected.
//
// Model: loop_index completion via child host proof only
// — absent loop_index (bogus present never completes),
// recorded wall_gap_mm finite >= 0 and consistent with
// the host (<= child bbox side gap + 0.002; a reentrant
// parent island in a child notch records its gap to the
// PARENT wall, larger than the child bbox gap, and is
// never inferred child-hosted), and a unique smallest
// valid child host (ambiguous equal hosts refuse as
// today). The completed island then rides the existing
// child-hosted pricing/clipped-set paths in both
// consumers; attributed forms are byte-identical.
//
// Run: bun test lib/pipeline/child_host_attrib.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estFinish,
  makeEndmill,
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
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

type Bbox = [number, number, number, number];
function island(perim: number, bbox: Bbox, extra: object = {}) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}
function ring(perim: number, shrink: number, bbox: Bbox) {
  return { perim_mm: perim, shrink, notches: [], collapse_mm: 30, bbox_mm: bbox };
}
const CHILD = {
  bbox_mm: [60, 50, 100, 90] as Bbox, perimeter_mm: 160,
  shrink: 8, start_mm: [100, 70] as [number, number],
};
// Loop0 clipped (island gap 5, attributed), child inside
// that island, clean loop1. Child island record varies.
function form(childExtra: object, opts: {
  childBox?: Bbox;
  children?: typeof CHILD[];
  fillet?: number | null;
  parentGap?: number;
  extraIslands?: ReturnType<typeof island>[];
} = {}) {
  const islands = [
    island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: opts.parentGap ?? 5 }),
    island(60, opts.childBox ?? [85, 60, 95, 80], childExtra),
    ...(opts.extraIslands ?? []),
  ];
  return {
    perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
    bbox_mm: [20, 20, 220, 120] as Bbox,
    loop_rings: [ring(400, 8, [20, 20, 120, 120]), ring(240, 8, [160, 20, 220, 80])],
    island_count: islands.length,
    islands,
    child_outers: opts.children ?? [CHILD],
    area_mm2: 10100, min_width_mm: 14, corner_radius_mm: 0,
    floor_fillet_radius_mm: opts.fillet ?? null,
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est,
  };
}
function finishes(est: PlanInputLayer["est"]) {
  const { plans, error } = planTools([pocket(est)], st, 70, { P01: 10 });
  expect(error).toBeNull();
  return plans.flatMap((p) =>
    p.layers.filter((l) => l.kind === "finish").map((l) => ({
      tool_id: l.tool_id, seconds: l.seconds, note: l.note,
    })));
}
const est = (e: PlanInputLayer["est"], siblings: PlanInputLayer[] | undefined = []) =>
  estFinish(pocket(e), tool, st, siblings);

describe("estFinish: child host completes attribution beside attributed clip", () => {
  test("recorded unattributed clipped child: clean loop only (15.272)", () => {
    // Base: 62.168 — attributed gate refuses the missing
    // loop_index, clipped loop0 priced whole.
    expect(est(form({ wall_gap_mm: 5 }))).toBeCloseTo(15.272, 3);
    expect(est(form({ wall_gap_mm: 5 })))
      .toBeCloseTo(est(form({ loop_index: 0, wall_gap_mm: 5 })), 9);
  });

  test("recorded unattributed clean child stands (31.516)", () => {
    const opts = { childBox: [80, 60, 90, 80] as Bbox };
    // Base: 78.412 vs attributed 31.516.
    expect(est(form({ wall_gap_mm: 10 }, opts))).toBeCloseTo(31.516, 3);
  });

  test("reentrant child wall_gap 6 (bbox gap 10) completes (15.272)", () => {
    const opts = { childBox: [80, 60, 90, 80] as Bbox };
    expect(est(form({ wall_gap_mm: 6 }, opts))).toBeCloseTo(15.272, 3);
  });

  test("both loops attributed-clipped + unattributed child: est 0", () => {
    const extra = {
      extraIslands: [island(160, [175, 35, 215, 75], { loop_index: 1, wall_gap_mm: 5 })], // perim bbox-consistent (cohort A gate)
    };
    // Base: 68.471 vs attributed 0.
    expect(est(form({ wall_gap_mm: 5 }, extra))).toBe(0);
    // Planner still refuses: every loop clips.
    expect(finishes(form({ wall_gap_mm: 5 }, extra))
      .filter((f) => f.tool_id === "EM6.35")).toEqual([]);
  });

  test("nested children, unique smallest host: matches attributed", () => {
    const children = [
      { bbox_mm: [55, 45, 105, 95] as Bbox, perimeter_mm: 200, shrink: 8, start_mm: [105, 70] as [number, number] },
      CHILD,
    ];
    // Base: 74.774 unattributed.
    expect(est(form({ wall_gap_mm: 5 }, { children })))
      .toBeCloseTo(est(form({ loop_index: 0, wall_gap_mm: 5 }, { children })), 9);
  });

  test("step sibling reaching only the child: child stands (31.516)", () => {
    const sibling: PlanInputLayer = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: -4,
      est: { bbox_mm: [100, 50, 150, 90] as Bbox },
    };
    // Parent gap 2 is sub-toolR (unguarded); the sibling
    // reaches the child island, so only the child clip is
    // guarded and the child + its island stand.
    expect(est(form({ wall_gap_mm: 5 }, { parentGap: 2 }), [sibling]))
      .toBeCloseTo(31.516, 3);
  });
});

describe("planner: child host completes the partial gate", () => {
  test("EM6.35 partial admitted, clean-loop price + note", () => {
    // Base: no EM6.35 finish (whole-layer refusal).
    const fin = finishes(form({ wall_gap_mm: 5 }))
      .filter((f) => f.tool_id === "EM6.35");
    expect(fin.length).toBeGreaterThan(0);
    expect(fin[0]!.seconds).toBeCloseTo(15.3, 1);
    expect(fin[0]!.note).toContain("clips loop 1 of 2");
  });

  test("clean child: EM6.35 partial at clean+child price", () => {
    const fin = finishes(form(
      { wall_gap_mm: 10 }, { childBox: [80, 60, 90, 80] as Bbox },
    )).filter((f) => f.tool_id === "EM6.35");
    expect(fin.length).toBeGreaterThan(0);
    expect(fin[0]!.seconds).toBeCloseTo(31.5, 1);
    expect(fin[0]!.note).toContain("clips loop 1 of 2");
  });

  test("bull fillet R2: BR6.35 partial admitted", () => {
    // Base: BR4.76 only.
    const fin = finishes(form({ wall_gap_mm: 5 }, { fillet: 2 }))
      .filter((f) => f.tool_id === "BR6.35R2.00");
    expect(fin.length).toBeGreaterThan(0);
    expect(fin[0]!.seconds).toBeCloseTo(15.3, 1);
    expect(fin[0]!.note).toContain("clips loop 1 of 2");
  });
});

describe("standing: completion refuses as today", () => {
  test("attributed control byte-identical (15.272 / EM6.35 partial)", () => {
    expect(est(form({ loop_index: 0, wall_gap_mm: 5 }))).toBeCloseTo(15.272, 3);
    expect(finishes(form({ loop_index: 0, wall_gap_mm: 5 }))
      .some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("single-form child subtraction stands (parent clean, 62.168)", () => {
    const single = {
      perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
      bbox_mm: [20, 20, 220, 120] as Bbox,
      loop_rings: [ring(400, 8, [20, 20, 120, 120]), ring(240, 8, [160, 20, 220, 80])],
      island_count: 2,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { wall_gap_mm: 5 }),
      ],
      child_outers: [{
        bbox_mm: [45, 45, 95, 95] as Bbox, perimeter_mm: 200,
        shrink: 8, start_mm: [95, 70] as [number, number],
      }],
    };
    expect(est(single)).toBeCloseTo(62.168, 3);
  });

  test("ambiguous equal child hosts refuse (72.109, no EM6.35)", () => {
    const children = [CHILD, { ...CHILD }];
    expect(est(form({ wall_gap_mm: 5 }, { children }))).toBeCloseTo(72.109, 3);
    expect(finishes(form({ wall_gap_mm: 5 }, { children }))
      .filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    // Attributed ambiguous form is today's 25.213.
    expect(est(form({ loop_index: 0, wall_gap_mm: 5 }, { children })))
      .toBeCloseTo(25.213, 3);
  });

  test("bogus loop_index present never completes (62.168)", () => {
    for (const loop_index of [2, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(est(form({ loop_index, wall_gap_mm: 5 }))).toBeCloseTo(62.168, 3);
      expect(finishes(form({ loop_index, wall_gap_mm: 5 }))
        .filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    }
  });

  test("reentrant parent gap inconsistent with child never inferred (78.412)", () => {
    // wall_gap 27 is the gap to the parent wall; the child
    // bbox side gap is 5 — no genuine child island records
    // a gap above its host bbox bound. Completion still
    // refuses (no EM6.35 partial), but islandoutsidechild
    // host refutation superseded the 62.168 standing price:
    // the refuted child host attributes the island to the
    // parent, so the clean child + island contours stand
    // beside the whole-priced clipped parent
    // (62.168 + 16.244 child/island = 78.412, chunk M).
    expect(est(form({ wall_gap_mm: 27 }))).toBeCloseTo(78.412, 3);
    expect(finishes(form({ wall_gap_mm: 27 }))
      .filter((f) => f.tool_id === "EM6.35")).toEqual([]);
  });

  test("absent / invalid wall_gap never completes (62.168)", () => {
    // Absent/NaN/negative: indistinguishable genuine child
    // island, subtraction stands at 62.168. Recorded huge
    // (1e9; Inf is invalid, not recorded) refutes the child host like wall_gap 27
    // above: 78.412, completion still refuses.
    for (const extra of [{}, { wall_gap_mm: Number.NaN }, { wall_gap_mm: -1 },
      { wall_gap_mm: Number.POSITIVE_INFINITY }]) {
      expect(est(form(extra))).toBeCloseTo(62.168, 3);
      expect(finishes(form(extra))
        .filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    }
    for (const extra of [{ wall_gap_mm: 1e9 }]) {
      expect(est(form(extra))).toBeCloseTo(78.412, 3);
      expect(finishes(form(extra))
        .filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    }
  });

  test("unknown siblings: guarded proofs price as attributed today", () => {
    expect(estFinish(pocket(form({ wall_gap_mm: 5 })), tool, st))
      .toBeCloseTo(estFinish(pocket(form({ loop_index: 0, wall_gap_mm: 5 })), tool, st), 9);
  });
});

// Generator pin: the rect geometry flies the clean loop
// only; the unattributed record must price what flies.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childhostattrib-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
const rectEnt = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator: unattributed child record prices what flies", () => {
  test("parent + child clipped: flies 11, est 15.272", () => {
    const L8 = "POCKET_D8.00";
    const dir = mkdtempSync(join(SCRATCH, "fly-"));
    DIRS.push(dir);
    const ents =
      rectEnt(L8, 20, 20, 120, 120) + rectEnt(L8, 45, 35, 115, 105) +
      rectEnt(L8, 60, 50, 100, 90) + rectEnt(L8, 85, 60, 95, 80) +
      rectEnt(L8, 160, 20, 220, 80);
    const layers = [pocket(form({ wall_gap_mm: 5 }))];
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "childhostattrib", config_snapshot: {}, z_top: 8.0,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 400, y: 200, thickness: 8 },
      layers,
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
        layers: [{ operation: "pocket", kind: "finish", layer: L8,
          tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
      cut_order: ["drill", "pocket", "profile"],
    }, null, 2));
    const env = toolpathsEnvelope(dir) as {
      ok: boolean;
      toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
    };
    expect(env.ok).toBe(true);
    const op = env.toolpaths!.operations[0]!;
    expect(op.moves.length).toBe(11);
    expect(op.skipped.map((s) => s.reason))
      .toEqual(["finish_clipped_by_island", "finish_clipped_by_island"]);
    expect(estFinish(layers[0]!, tool, st, [])).toBeCloseTo(15.272, 3);
  });
});
