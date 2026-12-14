// Recorded gap 0 / hairline <= 0.01 unattributed host
// inference (recordedgapinfer §4.1, v426gapzeroasym).
//
// Measured §0 on base 19d97c2 (battery
// battery_v426gapzeroasym_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426gapzeroasym/probe.ts, two R30
// loops, island tangent to loop 0, min_width 60): recorded
// wall_gap_mm 0 / 0.004 / 0.01 with no loop_index selects NO
// finish at any dia and estFinish EM6.35 prices full
// 30.897; the attributed control admits the partial finish
// (EM6.35 30.9, note clips loop 1 of 2) priced full — the
// hairline bound (v426hairlinisland) proves nothing in
// estFinish because island thickness is unrecorded, so the
// estimator must keep pricing full either way. Generator
// (rect thick touching island + clean rect, EM6.35): flies
// 11 moves, clipped loop skipped
// (finish_clipped_by_island) — the clean loop's finish is
// real and the whole-layer refusal loses it. Stored
// five-job census: 0 islands in any stored job, so no
// production plan moves; exposure is stored/hand records
// with loop_index stripped but every ring bbox retained.
//
// Fix: planner-only. islandFinishClip resolves a host for
// an island with loop_index absent and recorded wall_gap
// in [0, 0.01] by unique ring-bbox containment (every ring
// bbox present, inside the merged bbox; island inside
// exactly one; not child-hosted; complete consistent
// rings) and feeds the existing partial admission. Mixed
// forms resolve per island: attributed islands as today,
// gap <= 0.01 unattributed by inference; any other
// unattributed island (recorded > 0.01 — recordedgapinfer
// arm, absent — islandhostinfer arm, bogus loop_index)
// refuses as today, disjoint arms composing at stack.
// estFinish is untouched: hairline still prices full,
// never under-pricing a flown clip.
//
// Run: bun test lib/pipeline/gap_zero_asym.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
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
(st as { _part_z_top?: Record<string, number> })._part_z_top = {};
const em635 = makeEndmill(6.35, st);
const em476 = makeEndmill(4.7625, st);

type Bbox = [number, number, number, number];
const ring = (bbox?: Bbox, collapse = 30) => ({
  perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: collapse,
  ...(bbox ? { bbox_mm: bbox } : {}),
});
const island = (bbox: Bbox, extra: object = {}) => ({
  perim_mm: 62.832, bbox_mm: bbox,
  start_mm: [bbox[2], 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});

// Two R30 loops; island tangent to loop 0 (gap 0 does not
// fold into min_width, fresh form carries 60).
function layer(opts: {
  fillet?: number | null;
  minWidth?: number;
  islands?: ReturnType<typeof island>[];
  rings?: ReturnType<typeof ring>[];
  est?: Partial<PlanInputLayer["est"]>;
} = {}): PlanInputLayer {
  const islands = opts.islands ??
    [island([60, 40, 80, 60], { wall_gap_mm: 0 })];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
      min_width_mm: opts.minWidth ?? 60, corner_radius_mm: 0,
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

describe("planner: gap 0 / hairline unattributed admits partial, priced full", () => {
  test("gap 0 loop 0: EM6.35 partial 30.9, note clips loop 1 of 2, est full", () => {
    // Base: no finish at any dia (§0).
    const L = layer();
    const fin = finishes(L);
    const em = fin.filter((f) => f.tool_id === "EM6.35");
    expect(em.length).toBe(1);
    expect(em[0]!.seconds).toBeCloseTo(30.9, 1);
    expect(em[0]!.note).toContain("island wall gap 0.00 mm clips loop 1 of 2");
    // Hairline bound: estimator prices full, exactly as the
    // attributed control — never the clean loop alone.
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
    expect(estFinish(L, em476, st, [])).toBeCloseTo(38.990, 3);
  });

  test("hairline 0.004 / 0.01: partial admitted, est full", () => {
    for (const g of [0.004, 0.01]) {
      const L = layer({ islands: [island([60, 40, 80, 60], { wall_gap_mm: g })] });
      const em = finishes(L).filter((f) => f.tool_id === "EM6.35");
      expect(em.length).toBe(1);
      expect(em[0]!.note).toContain("clips loop 1 of 2");
      expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
    }
  });

  test("gap 0 on loop 1: note clips loop 2 of 2", () => {
    const fin = finishes(layer({
      islands: [island([180, 40, 200, 60], { wall_gap_mm: 0 })],
    }));
    const em = fin.filter((f) => f.tool_id === "EM6.35");
    expect(em.length).toBe(1);
    expect(em[0]!.note).toContain("clips loop 2 of 2");
  });

  test("reentrant gap 0 (centred, bbox gap 20): never inferred away, partial", () => {
    const L = layer({ islands: [island([40, 40, 60, 60], { wall_gap_mm: 0 })] });
    const em = finishes(L).filter((f) => f.tool_id === "EM6.35");
    expect(em.length).toBe(1);
    expect(em[0]!.note).toContain("clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("bull-nose fillet R2 gap 0: BR6.35 partial priced full", () => {
    const fin = finishes(layer({ fillet: 2 }));
    const br = fin.filter((f) => f.tool_id === "BR6.35R2.00");
    expect(br.length).toBe(1);
    expect(br[0]!.seconds).toBeCloseTo(30.9, 1);
    expect(br[0]!.note).toContain("clips loop 1 of 2");
    expect(br[0]!.note).toContain("allowance + fillet");
  });

  test("mixed unattributed gap 0 + attributed wide loop 1: partial", () => {
    const L = layer({
      islands: [
        island([60, 40, 80, 60], { wall_gap_mm: 0 }),
        island([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    });
    const em = finishes(L).filter((f) => f.tool_id === "EM6.35");
    expect(em.length).toBe(1);
    expect(em[0]!.note).toContain("clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(37.389, 3);
  });

  test("attributed control byte-identical: partial priced full", () => {
    const L = layer({
      islands: [island([60, 40, 80, 60], { loop_index: 0, wall_gap_mm: 0 })],
    });
    const em = finishes(L).filter((f) => f.tool_id === "EM6.35");
    expect(em.length).toBe(1);
    expect(em[0]!.seconds).toBeCloseTo(30.9, 1);
    expect(em[0]!.note).toContain("clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  });
});

describe("planner: ambiguous / disjoint / hostile refuse as today", () => {
  test("both loops gap 0 unattributed: every loop clips, no finish", () => {
    const L = layer({
      islands: [
        island([60, 40, 80, 60], { wall_gap_mm: 0 }),
        island([180, 40, 200, 60], { wall_gap_mm: 0 }),
      ],
    });
    expect(finishes(L)).toEqual([]);
    expect(estFinish(L, em635, st, [])).toBeCloseTo(37.389, 3);
  });

  test("attributed clip loop 0 + unattributed gap 0 loop 1: clipped dias refuse, EM3.17 partial", () => {
    // EM6.35/EM4.76 clip both loops; EM3.17 flies loop 0
    // (gap 4.5) and clips only loop 1 — per-dia clipped set,
    // exactly as attributed. Base: no finish at any dia.
    const L = layer({
      minWidth: 14,
      islands: [
        island([55.5, 40, 75.5, 60], { loop_index: 0, wall_gap_mm: 4.5 }),
        island([180, 40, 200, 60], { wall_gap_mm: 0 }),
      ],
    });
    const fin = finishes(L);
    expect(fin.filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    expect(fin.filter((f) => f.tool_id === "EM4.76")).toEqual([]);
    const em = fin.filter((f) => f.tool_id === "EM3.17");
    expect(em.length).toBe(1);
    expect(em[0]!.note).toContain("clips loop 2 of 2");
  });

  test("ambiguous overlapping rings / no host / straddle: no finish", () => {
    expect(finishes(layer({
      rings: [ring([20, 20, 80, 80]), ring([40, 20, 200, 80])],
    }))).toEqual([]);
    expect(finishes(layer({
      islands: [island([90, 40, 110, 60], { wall_gap_mm: 0 })],
    }))).toEqual([]);
    expect(finishes(layer({
      islands: [island([70, 40, 90, 60], { wall_gap_mm: 0 })],
    }))).toEqual([]);
  });

  test("missing ring bbox(es): host cannot be excluded, no finish", () => {
    expect(finishes(layer({
      rings: [ring([20, 20, 80, 80]), ring()],
    }))).toEqual([]);
    expect(finishes(layer({ rings: [ring(), ring()] }))).toEqual([]);
  });

  test("bogus loop_index never infers", () => {
    for (const loop_index of [2, -1, 0.5, Number.NaN]) {
      expect(finishes(layer({
        islands: [island([60, 40, 80, 60], { loop_index, wall_gap_mm: 0 })],
      }))).toEqual([]);
    }
  });

  test("disjoint arms stand: recorded 0.011 / wide / absent unattributed refuse whole", () => {
    // Recorded > 0.01 is recordedgapinfer's arm; absent is
    // islandhostinfer's — this slice does not fork them.
    // Cohort D composition (v426boguswiderecorded, same
    // stack): recorded 0.011 against host bbox gap 0 is
    // bogus-wide, clamps to the proven host bound 0 in the
    // ONE shared proof and admits partial clips loop 1.
    const hairline = finishes(layer({
      islands: [island([60, 40, 80, 60], { wall_gap_mm: 0.011 })],
    }));
    expect(hairline.length).toBeGreaterThan(0);
    expect(hairline.every((f) => f.note.includes("clips loop 1 of 2"))).toBe(true);
    // Post-C composition: the wide recorded / absent
    // sibling resolves its host (recordedgapinfer /
    // islandhostinfer) and does not clip, so the gap-0
    // partial admission stands beside it.
    const wide = finishes(layer({
      islands: [
        island([60, 40, 80, 60], { wall_gap_mm: 0 }),
        island([160, 40, 180, 60], { wall_gap_mm: 20 }),
      ],
    }));
    expect(wide.length).toBeGreaterThan(0);
    expect(wide.every((f) => f.note.includes("clips loop 1 of 2"))).toBe(true);
    const absentSibling = finishes(layer({
      islands: [
        island([60, 40, 80, 60], { wall_gap_mm: 0 }),
        island([160, 40, 180, 60]),
      ],
    }));
    // Absent sibling: absentProofGap requires attribution,
    // so the partial gate still refuses whole.
    expect(absentSibling).toEqual([]);
    // Absent alone: no clip recorded, finish stands full.
    const absent = finishes(layer({ islands: [island([60, 40, 80, 60])] }));
    expect(absent.some((f) => f.tool_id === "EM6.35" && !f.note.includes("clips"))).toBe(true);
  });

  test("hostile wall_gap values invent nothing", () => {
    for (const g of [Number.NaN, -3, Infinity]) {
      const fin = finishes(layer({
        islands: [island([60, 40, 80, 60], { wall_gap_mm: g })],
      }));
      expect(fin.some((f) => f.tool_id === "EM6.35" && !f.note.includes("clips"))).toBe(true);
    }
    // Cohort D composition (v426boguswiderecorded): a finite
    // 1e9 recorded gap is bogus-wide against host gap 0 and
    // clamps to the proven bound — partial, never full.
    const huge = finishes(layer({
      islands: [island([60, 40, 80, 60], { wall_gap_mm: 1e9 })],
    }));
    expect(huge.length).toBeGreaterThan(0);
    expect(huge.every((f) => f.note.includes("clips loop 1 of 2"))).toBe(true);
  });

  test("child-hosted gap 0: no planner clip, as today", () => {
    const L = layer({
      est: {
        child_outers: [{
          bbox_mm: [30, 25, 80, 75] as Bbox, perimeter_mm: 200,
          shrink: 6.283, start_mm: [80, 50] as [number, number],
        }],
      },
    });
    const fin = finishes(L);
    expect(fin.some((f) => f.tool_id === "EM6.35" && !f.note.includes("clips"))).toBe(true);
    expect(estFinish(L, em635, st, [])).toBeCloseTo(43.867, 3);
  });

  test("clean loop collapsed / island_count mismatch: no EM6.35 finish", () => {
    // Collapse 2 <= EM6.35 toolR: no clean ring forms at
    // that dia (EM3.17 toolR 1.59 still forms, as
    // attributed). island_count mismatch refuses whole.
    const fin = finishes(layer({
      rings: [ring([20, 20, 80, 80]), ring([140, 20, 200, 80], 2)],
    }));
    expect(fin.filter((f) => f.tool_id === "EM6.35")).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM3.17")).toBe(true);
    expect(finishes(layer({ est: { island_count: 2 } }))).toEqual([]);
  });
});

// Generator pin: thick touching island clips its loop, the
// clean loop flies — the partial admission is real, and
// estFinish pricing full never under-prices the flown part.
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

describe("generator: thick gap 0 loop skipped, clean loop flies", () => {
  test("rect thick touching + clean rect EM6.35: moves 11, skip recorded", () => {
    const dir = mkdtempSync(join(process.env.HOME!, "workspace/tmp-scratch/gapzero-"));
    DIRS.push(dir);
    const poly = (pts: [number, number][]) =>
      `  0\nLWPOLYLINE\n  8\nPOCKET_D8.00\n 90\n${pts.length}\n 70\n1\n` +
      pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${
        poly([[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]]) +
        poly([[60, 40], [80, 40], [80, 60], [60, 60], [60, 40]]) +
        poly([[140, 20], [200, 20], [200, 80], [140, 80], [140, 20]])
      }  0\nENDSEC\n  0\nEOF\n`);
    const L = layer();
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "gapzero", config_snapshot: {}, z_top: 8,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 320, y: 200, thickness: 8 },
      layers: [L],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
        layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
          tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
      cut_order: ["drill", "pocket", "profile"],
    }, null, 2));
    const env = toolpathsEnvelope(dir) as {
      ok: boolean;
      toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
    };
    expect(env.ok).toBe(true);
    const op = env.toolpaths!.operations[0]!;
    expect(op.moves.length).toBe(11);
    expect((op.skipped ?? []).map((s) => s.reason)).toContain("finish_clipped_by_island");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  });
});
