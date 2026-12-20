// Absent wall_gap unattributed island host inference
// (absentwallgapplanner §4.2, v426islandhostinfer).
//
// The absent-gap planner bbox guard proves a clip against
// the layer bbox or the attributed loop's bbox. An island
// with no loop_index near an INTERNAL loop edge (merged
// bbox gap wide) had no host bbox to prove against: the
// planner admitted the clipped finish and estFinish priced
// it full, though the island bbox sits inside exactly one
// loop_rings bbox — ring containment already in the record
// names the host (an island inside one loop's bbox and
// outside every other loop's bbox cannot belong to another
// loop, whose outline lies inside its own bbox).
//
// Measured §0 (battery_v426islandhostinfer_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426islandhostinfer/
// probe.ts, base 19d97c2, two R30 loops, island gap 4.5 to
// loop 0's east edge, merged gap 20, stale min_width 14):
// unattributed + absent wall_gap — EM6.35 finish admitted
// priced 30.9, EM4.76 priced 39.0, estFinish EM6.35
// 30.897 full; generator flies 5 moves (clean loop only,
// finish_clipped_by_island). Attributed control est
// 12.203; recorded-wall_gap unattributed planner refuses
// as today (est full — recorded form out of scope).
// Fresh classify always emits loop_index + wall_gap_mm
// and a ring bbox only on island loops, so exposure is
// stored/hand records carrying every ring bbox with the
// attribution/gap stripped; stored five-job census:
// 0 islands in any stored job.
//
// Inference is strict: loop_index absent (bogus present
// stands), wall_gap_mm absent/invalid (recorded stands),
// every loop_rings bbox present and valid, island inside
// exactly one of them (no-loop / overlapping / straddling
// stands), not child-hosted, bbox gap in (0.01, dia-0.01)
// (hairline/touching stands). Planner refusal is whole-
// layer — partial admission still requires recorded
// wall_gap_mm (absentwallgapplanner §4.1 not widened);
// estFinish subtracts the inferred loop under the usual
// step-edge guard (unknown/step siblings price full).
//
// Run: bun test lib/pipeline/island_host_infer.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  planTools,
  estFinish,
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
const em635 = makeEndmill(6.35, st);
const em476 = makeEndmill(4.7625, st);

type Bbox = [number, number, number, number];
const ring = (bbox?: Bbox) => ({
  perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30,
  ...(bbox ? { bbox_mm: bbox } : {}),
});
const island = (bbox: Bbox, extra: object = {}) => ({
  perim_mm: 62.832, bbox_mm: bbox,
  start_mm: [bbox[2], 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});

// Two R30 loops; default island gap 4.5 to loop 0's east
// edge, merged bbox gap 20, no loop_index, no wall_gap_mm.
function layer(opts: {
  fillet?: number | null;
  islands?: ReturnType<typeof island>[];
  rings?: ReturnType<typeof ring>[];
  est?: Partial<PlanInputLayer["est"]>;
} = {}): PlanInputLayer {
  const islands = opts.islands ?? [island([55.5, 40, 75.5, 60])];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
      min_width_mm: 14, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      bbox_mm: [20, 20, 200, 80] as Bbox, loop_count: 2,
      shrink: 12.566,
      loop_rings: opts.rings ?? [
        ring([20, 20, 80, 80]),
        ring([140, 20, 200, 80]),
      ],
      island_count: islands.length,
      islands,
      ...opts.est,
    },
  };
}

function finishes(L: PlanInputLayer) {
  const { plans, error } = planTools([L], st, 70, { P01: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return {
    fin: plans.flatMap((p) =>
      p.layers.filter((l) => l.kind === "finish").map((l) => ({
        tool_id: l.tool_id, seconds: l.seconds, note: l.note,
      }))),
    singles: plans.flatMap((p) =>
      p.layers.filter((l) => l.kind === "endmill").map((l) => l.note)),
  };
}

describe("planner: inferred host refuses the clipped finish whole", () => {
  test("unattributed absent gap 4.5: EM6.35/EM4.76 refused, EM3.17 stands", () => {
    const { fin } = finishes(layer());
    // Base: EM6.35 admitted 30.9, EM4.76 admitted 39.0 (§0).
    expect(fin.filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
  });

  test("invalid wall_gap (NaN / negative / Infinity): refused as absent", () => {
    for (const wall_gap_mm of [Number.NaN, -3, Number.POSITIVE_INFINITY]) {
      const { fin } = finishes(layer({
        islands: [island([55.5, 40, 75.5, 60], { wall_gap_mm })],
      }));
      expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    }
  });

  test("bull-nose fillet R2 gap 5: BR6.35 refused, BR4.76 stands, note names bbox gap", () => {
    const { fin } = finishes(layer({
      fillet: 2, islands: [island([55, 40, 75, 60])],
    }));
    // Base: BR9.53/BR6.35/BR4.76 all admitted (§0).
    expect(fin.filter((f) => f.tool_id === "BR6.35R2.00")).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
    // Gap 4.5 clips every BR dia: no pair, and the
    // single-pass note names the bbox source.
    const clipped = finishes(layer({ fillet: 2 }));
    expect(clipped.fin.filter((f) => f.tool_id.startsWith("BR"))).toEqual([]);
    expect(clipped.singles.some((n) =>
      n.includes("island bbox gap 4.50 mm (no usable wall_gap_mm)"))).toBe(true);
  });

  test("mixed inferred + attributed recorded wide: partial not widened, refused whole", () => {
    const { fin } = finishes(layer({
      islands: [
        island([55.5, 40, 75.5, 60]),
        island([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    }));
    expect(fin.filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
  });

  test("both loops inferred absent: clipped dias refused, EM3.17 stands", () => {
    const { fin } = finishes(layer({
      islands: [island([55.5, 40, 75.5, 60]), island([175.5, 40, 195.5, 60])],
    }));
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
  });

  test("boundary gap 6.30 refuses EM6.35 only; gap 6.34 admits as today", () => {
    const at = (bbox: Bbox) => finishes(layer({ islands: [island(bbox)] })).fin;
    const clipped = at([53.7, 40, 73.7, 60]);
    expect(clipped.filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    expect(clipped.some((f) => f.tool_id === "EM4.76")).toBe(true);
    expect(at([53.66, 40, 73.66, 60])
      .some((f) => f.tool_id === "EM6.35")).toBe(true);
  });
});

describe("estFinish: inferred host loop subtracts under the step guard", () => {
  test("unattributed absent gap 4.5: clean loop only (12.203 / 15.674)", () => {
    // Base: 30.897 / 38.990 full (§0, generator flies 5).
    expect(estFinish(layer(), em635, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(layer(), em476, st, [])).toBeCloseTo(15.674, 3);
  });

  test("invalid wall_gap: subtracts as absent", () => {
    for (const wall_gap_mm of [Number.NaN, -3, Number.POSITIVE_INFINITY]) {
      const L = layer({
        islands: [island([55.5, 40, 75.5, 60], { wall_gap_mm })],
      });
      expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
    }
  });

  test("both loops inferred: est 0; mixed inferred + clean island: 18.694", () => {
    expect(estFinish(layer({
      islands: [island([55.5, 40, 75.5, 60]), island([175.5, 40, 195.5, 60])],
    }), em635, st, [])).toBe(0);
    expect(estFinish(layer({
      islands: [
        island([55.5, 40, 75.5, 60]),
        island([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    }), em635, st, [])).toBeCloseTo(18.694, 3);
  });

  test("boundary gap 6.30 subtracts, 6.34 full", () => {
    expect(estFinish(layer({ islands: [island([53.7, 40, 73.7, 60])] }),
      em635, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(layer({ islands: [island([53.66, 40, 73.66, 60])] }),
      em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("unknown siblings / step sibling on the proving wall: priced full", () => {
    // Bbox proof stays guarded (sharedsteprecord surface):
    // a deeper sibling sharing loop 0's east wall can rescue
    // the ring; unknown siblings are never assumed none.
    expect(estFinish(layer(), em635, st)).toBeCloseTo(30.897, 3);
    const deeper: PlanInputLayer = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: -4,
      est: { bbox_mm: [80, 20, 140, 80] },
    };
    expect(estFinish(layer(), em635, st, [deeper])).toBeCloseTo(30.897, 3);
  });
});

describe("host inference stands down: no unique host, no proof", () => {
  const full = 30.897;
  const stands = (L: PlanInputLayer) => {
    expect(estFinish(L, em635, st, [])).toBeCloseTo(full, 3);
    expect(finishes(L).fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  };

  test("island in no loop / overlapping ring bboxes / straddling edge", () => {
    stands(layer({ islands: [island([90, 40, 110, 60])] }));
    stands(layer({ rings: [ring([20, 20, 80, 80]), ring([40, 20, 200, 80])] }));
    stands(layer({ islands: [island([70, 40, 90, 60])] }));
  });

  test("touching / hairline bbox gap <= 0.01 selects and prices as today", () => {
    stands(layer({ islands: [island([60, 40, 80, 60])] }));
    stands(layer({ islands: [island([59.996, 40, 79.996, 60])] }));
  });

  test("degenerate / outside-merged island bbox; missing ring bbox", () => {
    stands(layer({ islands: [island([75.5, 40, 55.5, 60])] }));
    // Outside-merged bbox is perim-inconsistent (62.832 <
    // 2*154.5): bogus-island guard drops its contour,
    // loops price full (stacked measured 24.406).
    expect(estFinish(layer({ islands: [island([55.5, 40, 210, 60])] }), em635, st, []))
      .toBeCloseTo(24.406, 3);
    stands(layer({ rings: [ring([20, 20, 80, 80]), ring()] }));
    stands(layer({ rings: [ring(), ring()] }));
  });

  test("bogus loop_index present: never inferred", () => {
    for (const loop_index of [2, -1, 0.5, Number.NaN]) {
      stands(layer({
        islands: [island([55.5, 40, 75.5, 60], { loop_index })],
      }));
    }
  });

  test("wide gap centred in loop 0: admitted and priced full", () => {
    stands(layer({ islands: [island([40, 40, 60, 60])] }));
  });

  test("recorded wall_gap: recordedgapinfer arm admits partial (composed)", () => {
    // Cohort-C v426recordedgapinfer supersedes the
    // recorded-stands pin: recorded 4.5 consistent with the
    // unique host resolves as attributed — est subtracts
    // (12.203) and EM6.35/EM4.76 partial-admit, measured
    // fresh on the B+C stack.
    const L = layer({
      islands: [island([55.5, 40, 75.5, 60], { wall_gap_mm: 4.5 })],
    });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
    expect(finishes(L).fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
    // Recorded hairline: clip-aware finish partial-admits
    // (note names clipped loop), est full stands.
    const hair = layer({
      islands: [island([55.5, 40, 75.5, 60], { wall_gap_mm: 0.004 })],
    });
    expect(estFinish(hair, em635, st, [])).toBeCloseTo(full, 3);
    expect(finishes(hair).fin.length).toBeGreaterThan(0);
    expect(finishes(hair).fin[0]!.note).toContain("clips loop 1 of 2");
  });

  test("child-hosted island: child subtracts, parent loop not inferred", () => {
    const L = layer({
      est: {
        child_outers: [{
          bbox_mm: [30, 25, 80, 75] as Bbox, perimeter_mm: 200,
          shrink: 6.283, start_mm: [80, 50] as [number, number],
        }],
      },
    });
    // Base §0: est 24.406 (child clipped), EM6.35 admitted.
    expect(estFinish(L, em635, st, [])).toBeCloseTo(24.406, 3);
    expect(finishes(L).fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });
});

// Generator-level pin (§0 first-hand): the inferred loop
// is the one the generator skips.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426islandhostinfer-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

describe("generator hostile: inferred loop is the skipped loop", () => {
  test("gap 4.5 unattributed absent record: flies 5, est 12.203", () => {
    const dir = mkdtempSync(join(SCRATCH, "fly-"));
    DIRS.push(dir);
    const circle = (cx: number, cy: number, r: number) =>
      `  0\nCIRCLE\n  8\nPOCKET_D8.00\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
    const ents = circle(50, 50, 30) + circle(65.5, 50, 10) + circle(170, 50, 30);
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
    const L = layer();
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "fly", config_snapshot: {}, z_top: 8.0,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 320, y: 200, thickness: 8 },
      layers: [L],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
        layers: [{ operation: "pocket", kind: "finish", layer: L.layer,
          tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
      cut_order: ["drill", "pocket", "profile"],
    }, null, 2));
    const env = toolpathsEnvelope(dir) as {
      ok: boolean;
      toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
    };
    expect(env.ok).toBe(true);
    const op = env.toolpaths!.operations[0]!;
    expect(op.moves.length).toBe(5);
    expect(op.skipped.map((s) => s.reason)).toEqual(["finish_clipped_by_island"]);
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
  });
});
