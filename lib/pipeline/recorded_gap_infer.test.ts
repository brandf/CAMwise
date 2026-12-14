// Recorded wall_gap_mm unattributed: host inference
// (islandhostinfer §4.2, v426recordedgapinfer).
//
// islandhostinfer inferred the host loop only when
// wall_gap_mm was absent/invalid; a recorded value with no
// loop_index still refused the finish whole in the planner
// and priced full in estFinish, though strict ring-bbox
// containment places the island in exactly one loop (an
// island lies inside its host loop, which lies inside the
// host bbox — unique containment is the host, reentrant
// proving face or not). The recorded gap is then the clip
// proof for that host, exactly as attributed: a reentrant
// gap (bbox gap 20, recorded 6) is never inferred away by
// the wide bbox.
//
// Inference bounds (never invented): loop_index absent
// (bogus present never infers), recorded wall_gap_mm
// finite and > 0.01 (gap 0 / hairline still refuses whole
// and prices full — island thickness unrecorded), every
// ring bbox valid and inside the merged bbox, island valid
// and inside the merged bbox and inside exactly one ring
// bbox, not child-hosted, and the recorded gap consistent
// with that host (<= its bbox side gap + 0.002; a larger
// recorded value cannot be the gap to that host, so the
// record is inconsistent and reads as today). Absent /
// invalid wall_gap_mm is the islandhostinfer arm, byte-
// identical here.
//
// Measured §0 (battery_v426recordedgapinfer_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426recordedgapinfer/
// probe.ts, two R30 loops, island R10 bbox gap 4.5 to
// loop 0, recorded 4.5, no loop_index): planner max finish
// EM3.17 (EM6.35/EM4.76 refused whole), estFinish EM6.35
// 30.897 / EM4.76 38.990 full; attributed control EM6.35
// partial 12.2 / EM4.76 15.7, est 12.203 / 15.674;
// generator EM6.35 flies 5 moves, clean loop only,
// finish_clipped_by_island. Stored five-job census:
// 0 islands, 0 unattributed recorded — no production plan
// moves.
//
// Run: bun test lib/pipeline/recorded_gap_infer.test.ts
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
(st as { _part_z_top?: unknown })._part_z_top = {};
const em635 = makeEndmill(6.35, st);
const em476 = makeEndmill(4.7625, st);

type Bbox = [number, number, number, number];
const ring = (bbox?: Bbox) => ({
  perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30,
  ...(bbox ? { bbox_mm: bbox } : {}),
});
const isl = (bbox: Bbox, extra: object = {}) => ({
  perim_mm: 62.832, bbox_mm: bbox,
  start_mm: [bbox[2], 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});
function layer(opts: {
  islands?: ReturnType<typeof isl>[];
  rings?: ReturnType<typeof ring>[];
  fillet?: number | null;
  minWidth?: number;
  est?: Partial<PlanInputLayer["est"]>;
} = {}): PlanInputLayer {
  const islands = opts.islands ?? [isl([55.5, 40, 75.5, 60], { wall_gap_mm: 4.5 })];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
      min_width_mm: opts.minWidth ?? 14, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      bbox_mm: [20, 20, 200, 80] as Bbox, loop_count: 2, shrink: 12.566,
      loop_rings: opts.rings ?? [ring([20, 20, 80, 80]), ring([140, 20, 200, 80])],
      island_count: islands.length, islands,
      ...opts.est,
    },
  };
}
function finishes(L: PlanInputLayer) {
  const { plans, error } = planTools([L], st, 70, { P01: 10 });
  expect(error).toBeNull();
  const seen = new Map<string, { tool_id: string; seconds: number; note: string }>();
  for (const p of plans) {
    for (const l of p.layers.filter((x) => x.kind === "finish")) {
      if (!seen.has(l.tool_id)) {
        seen.set(l.tool_id, { tool_id: l.tool_id, seconds: l.seconds, note: l.note });
      }
    }
  }
  return [...seen.values()];
}
const siblingEast: PlanInputLayer = {
  layer: "POCKET_D12.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 12, floor_z: -4,
  est: { bbox_mm: [80, 20, 140, 80] as Bbox },
};

describe("planner: recorded unattributed admits partial on inferred host", () => {
  test("recorded 4.5 unique loop 0: EM6.35/EM4.76 partial at clean-loop price", () => {
    const fin = finishes(layer());
    const em6 = fin.find((f) => f.tool_id === "EM6.35");
    expect(em6).toBeDefined();
    expect(em6!.seconds).toBeCloseTo(12.2, 1);
    expect(em6!.note).toContain("clips loop 1 of 2");
    const em4 = fin.find((f) => f.tool_id === "EM4.76");
    expect(em4).toBeDefined();
    expect(em4!.seconds).toBeCloseTo(15.7, 1);
    // The flying-everywhere smaller finish stands, no note.
    const em3 = fin.find((f) => f.tool_id === "EM3.17");
    expect(em3).toBeDefined();
    expect(em3!.note).not.toContain("clips loop");
  });

  test("recorded 4.5 unique loop 1: note names loop 2", () => {
    const fin = finishes(layer({
      islands: [isl([175.5, 40, 195.5, 60], { wall_gap_mm: 4.5 })],
    }));
    const em6 = fin.find((f) => f.tool_id === "EM6.35");
    expect(em6).toBeDefined();
    expect(em6!.note).toContain("clips loop 2 of 2");
  });

  test("reentrant recorded 6, bbox gap 20: never inferred away", () => {
    const fin = finishes(layer({
      islands: [isl([40, 40, 60, 60], { wall_gap_mm: 6 })],
    }));
    const em6 = fin.find((f) => f.tool_id === "EM6.35");
    expect(em6).toBeDefined();
    expect(em6!.seconds).toBeCloseTo(12.2, 1);
    expect(em6!.note).toContain("island wall gap 6.00 mm clips loop 1 of 2");
    // EM4.76 flies both loops (6 > 4.76): full, no note.
    const em4 = fin.find((f) => f.tool_id === "EM4.76");
    expect(em4!.seconds).toBeCloseTo(39.0, 1);
    expect(em4!.note).not.toContain("clips loop");
  });

  test("bull-nose recorded 5: BR6.35 partial, BR4.76 stands full", () => {
    const fin = finishes(layer({
      fillet: 2, islands: [isl([55, 40, 75, 60], { wall_gap_mm: 5 })],
    }));
    const br6 = fin.find((f) => f.tool_id === "BR6.35R2.00");
    expect(br6).toBeDefined();
    expect(br6!.seconds).toBeCloseTo(12.2, 1);
    expect(br6!.note).toContain("clips loop 1 of 2");
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  });

  test("bull-nose recorded 4.5: every BR partial, none refused whole", () => {
    const fin = finishes(layer({ fillet: 2 }));
    const br4 = fin.find((f) => f.tool_id === "BR4.76R2.00");
    expect(br4).toBeDefined();
    expect(br4!.seconds).toBeCloseTo(15.7, 1);
    expect(br4!.note).toContain("clips loop 1 of 2");
  });

  test("mixed: recorded clip unattributed + attributed wide admits", () => {
    const fin = finishes(layer({
      islands: [
        isl([55.5, 40, 75.5, 60], { wall_gap_mm: 4.5 }),
        isl([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    }));
    const em6 = fin.find((f) => f.tool_id === "EM6.35");
    expect(em6).toBeDefined();
    expect(em6!.seconds).toBeCloseTo(18.7, 1);
    expect(em6!.note).toContain("clips loop 1 of 2");
  });

  test("mixed: attributed clip + recorded wide unattributed admits", () => {
    const fin = finishes(layer({
      islands: [
        isl([55.5, 40, 75.5, 60], { loop_index: 0, wall_gap_mm: 4.5 }),
        isl([160, 40, 180, 60], { wall_gap_mm: 20 }),
      ],
    }));
    const em6 = fin.find((f) => f.tool_id === "EM6.35");
    expect(em6).toBeDefined();
    expect(em6!.seconds).toBeCloseTo(18.7, 1);
  });

  test("both loops recorded unattributed: clipped dias refuse, EM3.17 stands", () => {
    const fin = finishes(layer({
      islands: [
        isl([55.5, 40, 75.5, 60], { wall_gap_mm: 4.5 }),
        isl([175.5, 40, 195.5, 60], { wall_gap_mm: 4.5 }),
      ],
    }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(false);
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(false);
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
  });
});

describe("estFinish: recorded unattributed subtracts inferred host", () => {
  test("recorded 4.5 unique: clean loop only", () => {
    expect(estFinish(layer(), em635, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(layer(), em476, st, [])).toBeCloseTo(15.674, 3);
  });

  test("reentrant recorded 6 bbox gap 20: subtracts; reaching step sibling guards", () => {
    const L = layer({ islands: [isl([40, 40, 60, 60], { wall_gap_mm: 6 })] });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
    // East sibling touches loop 0's wall but does not reach
    // within a diameter of the centred island: no guard.
    expect(estFinish(L, em635, st, [siblingEast])).toBeCloseTo(12.203, 3);
    const reaching: PlanInputLayer = {
      ...siblingEast, est: { bbox_mm: [66, 20, 126, 80] as Bbox },
    };
    expect(estFinish(L, em635, st, [reaching])).toBeCloseTo(30.897, 3);
    // Unknown siblings price as today (no face record).
    expect(estFinish(L, em635, st)).toBeCloseTo(30.897, 3);
  });

  test("step sibling on proving wall guards the bbox proof", () => {
    expect(estFinish(layer(), em635, st, [siblingEast])).toBeCloseTo(30.897, 3);
    expect(estFinish(layer(), em635, st)).toBeCloseTo(30.897, 3);
  });

  test("boundary recorded 6.30 subtracts, 6.34 full", () => {
    const at = (g: number) =>
      layer({ islands: [isl([40, 40, 60, 60], { wall_gap_mm: g })] });
    expect(estFinish(at(6.3), em635, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(at(6.34), em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("sub-toolR recorded 2: subtracts without known siblings", () => {
    const L = layer({ islands: [isl([40, 40, 60, 60], { wall_gap_mm: 2 })] });
    expect(estFinish(L, em635, st)).toBeCloseTo(12.203, 3);
    expect(estFinish(L, em635, st, [siblingEast])).toBeCloseTo(12.203, 3);
  });

  test("mixed forms price the flying remainder", () => {
    const a = layer({
      islands: [
        isl([55.5, 40, 75.5, 60], { wall_gap_mm: 4.5 }),
        isl([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    });
    const b = layer({
      islands: [
        isl([55.5, 40, 75.5, 60], { loop_index: 0, wall_gap_mm: 4.5 }),
        isl([160, 40, 180, 60], { wall_gap_mm: 20 }),
      ],
    });
    expect(estFinish(a, em635, st, [])).toBeCloseTo(18.694, 3);
    expect(estFinish(b, em635, st, [])).toBeCloseTo(18.694, 3);
  });

  test("both loops recorded unattributed: est 0", () => {
    const L = layer({
      islands: [
        isl([55.5, 40, 75.5, 60], { wall_gap_mm: 4.5 }),
        isl([175.5, 40, 195.5, 60], { wall_gap_mm: 4.5 }),
      ],
    });
    expect(estFinish(L, em635, st, [])).toBe(0);
  });
});

describe("standing: inference never fires outside its bounds", () => {
  const refused = (L: PlanInputLayer) => {
    const fin = finishes(L);
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(false);
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(false);
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  };

  test("recorded gap 0 / hairline: gapzero arm admits partial, est full (post-D composition)", () => {
    const zero = layer({
      minWidth: 60, islands: [isl([55.5, 40, 75.5, 60], { wall_gap_mm: 0 })],
    });
    const zeroFin = finishes(zero);
    expect(zeroFin.length).toBeGreaterThan(0);
    expect(zeroFin.every((f) => f.note.includes("clips loop 1 of 2"))).toBe(true);
    expect(estFinish(zero, em635, st, [])).toBeCloseTo(30.897, 3);
    const hair = layer({
      islands: [isl([55.5, 40, 75.5, 60], { wall_gap_mm: 0.004 })],
    });
    const hairFin = finishes(hair);
    expect(hairFin.length).toBeGreaterThan(0);
    expect(hairFin.every((f) => f.note.includes("clips loop 1 of 2"))).toBe(true);
    expect(estFinish(hair, em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("ambiguous / no host / straddling: refusal stands", () => {
    refused(layer({ rings: [ring([20, 20, 80, 80]), ring([40, 20, 200, 80])] }));
    refused(layer({ islands: [isl([90, 40, 110, 60], { wall_gap_mm: 4.5 })] }));
    refused(layer({ islands: [isl([70, 40, 90, 60], { wall_gap_mm: 4.5 })] }));
  });

  test("missing ring bbox(es): that loop cannot be excluded", () => {
    refused(layer({ rings: [ring([20, 20, 80, 80]), ring()] }));
    refused(layer({ rings: [ring(), ring()] }));
  });

  test("bogus loop_index present: never inferred", () => {
    for (const loop_index of [2, -1, 0.5, Number.NaN]) {
      refused(layer({
        islands: [isl([55.5, 40, 75.5, 60], { loop_index, wall_gap_mm: 4.5 })],
      }));
    }
  });

  test("recorded gap inconsistent with unique host: boguswide clamp partial (post-D composition)", () => {
    // Recorded 6 > bbox side gap 4.5: bogus-wide, clamps to
    // the proven host bound and admits partial.
    const L = layer({ islands: [isl([55.5, 40, 75.5, 60], { wall_gap_mm: 6 })] });
    const fin = finishes(L);
    const em6 = fin.find((f) => f.tool_id === "EM6.35");
    expect(em6).toBeDefined();
    expect(em6!.seconds).toBeCloseTo(12.2, 1);
    expect(em6!.note).toContain("clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
  });

  test("absent / invalid wall_gap: islandhostinfer arm (composed)", () => {
    // Cohort-B v426islandhostinfer arm, measured fresh on
    // the B+C stack: absent/invalid gap infers the host
    // from its bbox gap — est subtracts the inferred loop
    // (12.203) and the planner refuses EM6.35/EM4.76 whole
    // (partial admission stays recorded-only), EM3.17 max.
    for (const extra of [{}, { wall_gap_mm: Number.NaN },
      { wall_gap_mm: -3 }, { wall_gap_mm: Infinity }]) {
      const L = layer({ islands: [isl([55.5, 40, 75.5, 60], extra)] });
      const fin = finishes(L);
      expect(fin.find((f) => f.tool_id === "EM6.35")).toBeUndefined();
      expect(fin.find((f) => f.tool_id === "EM4.76")).toBeUndefined();
      expect(fin.find((f) => f.tool_id === "EM3.17")).toBeDefined();
      expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
    }
  });

  test("child-hosted recorded: child subtraction stands, no loop inference", () => {
    const L = layer({
      est: {
        child_outers: [{
          bbox_mm: [30, 25, 80, 75] as Bbox, perimeter_mm: 200,
          shrink: 6.283, start_mm: [80, 50] as [number, number],
        }],
      },
    });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(24.406, 3);
    const em6 = finishes(L).find((f) => f.tool_id === "EM6.35");
    expect(em6!.seconds).toBeCloseTo(24.4, 1);
    expect(em6!.note).not.toContain("clips loop");
  });

  test("attributed control byte-identical", () => {
    const L = layer({
      islands: [isl([55.5, 40, 75.5, 60], { loop_index: 0, wall_gap_mm: 4.5 })],
    });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
    const em6 = finishes(L).find((f) => f.tool_id === "EM6.35");
    expect(em6!.seconds).toBeCloseTo(12.2, 1);
    expect(em6!.note).toContain("clips loop 1 of 2");
  });
});

// Generator flown form: circles R30 (50,50) + R30 (170,50),
// island R10 (65.5,50) gap 4.5 — EM6.35 finish flies the
// clean loop only (5 moves, finish_clipped_by_island).
describe("generator: clipped loop skipped, clean loop flies", () => {
  const SCR = "/home/hatch/workspace/tmp-scratch/v426recordedgapinfer";
  mkdirSync(SCR, { recursive: true });
  const dir = mkdtempSync(join(SCR, "fly-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("EM6.35 finish: 5 moves, one skip; est prices the flown remainder", () => {
    const circle = (cx: number, cy: number, r: number) =>
      `  0\nCIRCLE\n  8\nPOCKET_D8.00\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${circle(50, 50, 30)}${circle(65.5, 50, 10)}${circle(170, 50, 30)}  0\nENDSEC\n  0\nEOF\n`);
    const L = layer();
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "fly", config_snapshot: {}, z_top: 8,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 320, y: 200, thickness: 8 },
      layers: [L],
      tool_plan: {
        chosen: "A",
        plans: [{
          id: "A",
          tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
          layers: [{ operation: "pocket", kind: "finish", layer: L.layer, tool_id: "EM6.35", allowance_mm: 0, tabs: null }],
        }],
      },
      cut_order: ["drill", "pocket", "profile"],
    }, null, 2));
    const env = toolpathsEnvelope(dir) as {
      toolpaths: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
    };
    const op = env.toolpaths.operations[0]!;
    expect(op.moves.length).toBe(5);
    expect(op.skipped.map((s) => s.reason)).toEqual(["finish_clipped_by_island"]);
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
  });
});
