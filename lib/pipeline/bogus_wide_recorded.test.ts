// Bogus-wide recorded wall_gap on a merged multi-loop layer
// (recordedgapinfer §4.2, v426boguswiderecorded).
//
// v426boguswallgap clamps an overstated wall_gap_mm to the
// island's bbox side gap — but on a merged layer the planner
// clamps against the MERGED bbox and estFinish only reads the
// host ring bbox under complete loop_index attribution. An
// island in loop 0 with host bbox gap 4.5 carrying recorded
// wall_gap 20 (= the merged-bbox gap) and no loop_index:
// the planner admits EM6.35/EM4.76 full and silent, estFinish
// prices full, while the generator clips loop 0 whole and
// flies only the clean loop. Recorded 6 (still > host gap
// 4.5) refuses EM6.35 whole and admits EM4.76 full. The
// attributed form prices partial (est bbox proof) but the
// planner note/corner gate stay silent — gapMm never fires.
//
// Measured §0 (battery_v426boguswiderecorded_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426boguswiderecorded/probe.ts,
// two R30 loops, island R10 east gap 4.5 in loop 0, stale
// min_width 14): bogus 20 unattributed — EM6.35 finish 30.9
// silent / est 30.897, EM4.76 39.0 / 38.990; generator
// EM6.35 and EM4.76 fly 5 moves (clean loop only, skipped
// finish_clipped_by_island), EM3.17 flies 15. Attributed
// control: EM6.35 partial 12.2 / est 12.203, EM4.76 15.7 /
// 15.674. Stored five-job census: 0 islands in any stored
// job, so no production plan moves; exposure is stored/hand
// records (loop_index stripped, ring bboxes retained, or a
// hand-overstated wall_gap_mm).
//
// Decision (census): clamp to the PROVEN host, never invent
// one. A recorded gap above the host ring's bbox side gap
// (+ 0.002) with the host proven — attributed loop_index, or
// loop_index absent and the island inside exactly one ring
// bbox with every ring bbox plausible inside the merged
// bbox, not child-hosted — clamps to the host gap and feeds
// the existing partial admission / per-loop subtraction
// (disjoint from recordedgapinfer's consistent-gap arm:
// recorded <= host gap + 0.002 unattributed is untouched
// here). Ambiguous complete candidates clamp to the largest
// candidate gap (the sound upper bound) and refuse whole
// when that clips; no host / straddle / missing or bogus
// ring bbox / bogus loop_index proves nothing and stands
// byte-identical.
//
// Run: bun test lib/pipeline/bogus_wide_recorded.test.ts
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
const em635 = makeEndmill(6.35, st);
const em476 = makeEndmill(4.7625, st);
const em317 = makeEndmill(3.175, st);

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
// East bbox gap 4.5 inside loop 0 [20,20,80,80]; merged gap 20.
const MAIN: Bbox = [55.5, 40, 75.5, 60];

function layer(opts: {
  fillet?: number | null;
  minWidth?: number;
  islands?: ReturnType<typeof island>[];
  rings?: ReturnType<typeof ring>[];
  est?: Partial<PlanInputLayer["est"]>;
} = {}): PlanInputLayer {
  const islands = opts.islands ?? [island(MAIN, { wall_gap_mm: 20 })];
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

function finishes(L: PlanInputLayer, settings = st) {
  const { plans, error } = planTools([L], settings, 70, { P01: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  const seen = new Map<string, { tool_id: string; seconds: number; note: string; dia: number }>();
  for (const p of plans) {
    for (const l of p.layers.filter((x) => x.kind === "finish")) {
      if (!seen.has(l.tool_id)) {
        seen.set(l.tool_id, {
          tool_id: l.tool_id, seconds: l.seconds, note: l.note,
          dia: p.tools.find((t) => t.id === l.tool_id)!.dia_mm,
        });
      }
    }
  }
  return [...seen.values()];
}
const fin = (L: PlanInputLayer, tool: string, settings = st) =>
  finishes(L, settings).find((f) => f.tool_id === tool);

describe("planner: bogus-wide recorded gap clamps to the proven host", () => {
  test("recorded 20 unattributed: EM6.35/EM4.76 partial, clean-loop price, note", () => {
    const L = layer();
    const f635 = fin(L, "EM6.35")!;
    expect(f635.seconds).toBeCloseTo(12.2, 1);
    expect(f635.note).toContain("island wall gap 4.50 mm clips loop 1 of 2");
    const f476 = fin(L, "EM4.76")!;
    expect(f476.seconds).toBeCloseTo(15.7, 1);
    expect(f476.note).toContain("clips loop 1 of 2");
    // EM3.17 flies both loops: full price, no clip note.
    const f317 = fin(L, "EM3.17")!;
    expect(f317.seconds).toBeCloseTo(58.4, 1);
    expect(f317.note).not.toContain("clips loop");
  });

  test("recorded 6 / 1e9 unattributed: same clamp, note names host gap", () => {
    for (const gap of [6, 1e9]) {
      const L = layer({ islands: [island(MAIN, { wall_gap_mm: gap })] });
      const f635 = fin(L, "EM6.35")!;
      expect(f635.seconds).toBeCloseTo(12.2, 1);
      expect(f635.note).toContain("island wall gap 4.50 mm clips loop 1 of 2");
      expect(fin(L, "EM4.76")!.seconds).toBeCloseTo(15.7, 1);
    }
  });

  test("host is loop 1: note names loop 2", () => {
    const L = layer({ islands: [island([175.5, 40, 195.5, 60], { wall_gap_mm: 20 })] });
    const f635 = fin(L, "EM6.35")!;
    expect(f635.seconds).toBeCloseTo(12.2, 1);
    expect(f635.note).toContain("clips loop 2 of 2");
  });

  test("attributed bogus 20 / 6: partial note fires (price already partial)", () => {
    for (const gap of [20, 6]) {
      const L = layer({ islands: [island(MAIN, { loop_index: 0, wall_gap_mm: gap })] });
      const f635 = fin(L, "EM6.35")!;
      expect(f635.seconds).toBeCloseTo(12.2, 1);
      expect(f635.note).toContain("island wall gap 4.50 mm clips loop 1 of 2");
      expect(fin(L, "EM4.76")!.note).toContain("clips loop 1 of 2");
    }
  });

  test("partial finish does not satisfy the corner gate for the clipped loop", () => {
    // Host gap 3.0 recorded 20: EM3.17 finish clips loop 0;
    // its R1.59 would pass max_corner 2.0, the clipped loop
    // keeps rough corners, so the partial variant must fail.
    const gated = toolplanSettings({ ...CFG, max_corner_radius_mm: 2.0 });
    const L = layer({ islands: [island([57, 40, 77, 60], { wall_gap_mm: 20 })] });
    expect(fin(L, "EM3.17", gated)).toBeUndefined();
    expect(fin(L, "EM1.59", gated)).toBeDefined();
  });

  test("bull-nose fillet R2 bogus 20: BR pair partial at clean-loop price", () => {
    const L = layer({ fillet: 2 });
    for (const [tool, sec] of [["BR9.53R2.00", 11.5], ["BR6.35R2.00", 12.2], ["BR4.76R2.00", 15.7]] as const) {
      const f = fin(L, tool)!;
      expect(f.seconds).toBeCloseTo(sec, 1);
      expect(f.note).toContain("clips loop 1 of 2");
    }
  });

  test("boundary host gap 6.30 recorded 20: EM6.35 partial; 6.34: full stands", () => {
    const clip = layer({ islands: [island([53.7, 40, 73.7, 60], { wall_gap_mm: 20 })] });
    expect(fin(clip, "EM6.35")!.seconds).toBeCloseTo(12.2, 1);
    expect(fin(clip, "EM6.35")!.note).toContain("clips loop 1 of 2");
    expect(fin(clip, "EM4.76")!.seconds).toBeCloseTo(39.0, 1);
    const wide = layer({ islands: [island([53.66, 40, 73.66, 60], { wall_gap_mm: 20 })] });
    expect(fin(wide, "EM6.35")!.seconds).toBeCloseTo(30.9, 1);
    expect(fin(wide, "EM6.35")!.note).not.toContain("clips loop");
  });

  test("hairline host gap 0 recorded 20: partial note, est full (attributed gap-0 mirror)", () => {
    const L = layer({ minWidth: 60, islands: [island([60, 40, 80, 60], { wall_gap_mm: 20 })] });
    const f635 = fin(L, "EM6.35")!;
    expect(f635.seconds).toBeCloseTo(30.9, 1);
    expect(f635.note).toContain("island wall gap 0.00 mm clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("both loops bogus 20: clipped dias refused, EM3.17 stands", () => {
    const L = layer({ islands: [
      island(MAIN, { wall_gap_mm: 20 }),
      island([175.5, 40, 195.5, 60], { wall_gap_mm: 20 }),
    ] });
    expect(finishes(L).filter((f) => f.dia > 4.51)).toEqual([]);
    expect(fin(L, "EM3.17")).toBeDefined();
  });

  test("mixed bogus clip + attributed wide: partial, clean loop + island price", () => {
    const L = layer({ islands: [
      island(MAIN, { wall_gap_mm: 20 }),
      island([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
    ] });
    const f635 = fin(L, "EM6.35")!;
    expect(f635.seconds).toBeCloseTo(18.7, 1);
    expect(f635.note).toContain("clips loop 1 of 2");
  });

  test("ambiguous complete candidates, both gaps clip: refuse whole", () => {
    // Island inside both ring bboxes, candidate gaps 4.5/4.5:
    // whichever loop hosts it clips, identity unproven.
    const L = layer({ rings: [ring([20, 20, 80, 80]), ring([30, 20, 80, 80])] });
    expect(finishes(L).filter((f) => f.dia > 4.51)).toEqual([]);
    expect(fin(L, "EM3.17")).toBeDefined();
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("incomplete consistency refuses whole, never admits full", () => {
    // Perim sum mismatch / island_count mismatch / clean loop
    // collapsed: host clip proven, partial price unproven.
    for (const L of [
      layer({ est: { perimeter_mm: 300 } }),
      layer({ est: { island_count: 2 } }),
      layer({ rings: [ring([20, 20, 80, 80]), ring([140, 20, 200, 80], 2.0)] }),
    ]) {
      expect(finishes(L).filter((f) => f.dia > 4.51)).toEqual([]);
      expect(fin(L, "EM3.17")).toBeDefined();
    }
    // Mixed bogus clip + absent-gap island: attribution
    // incomplete, refuse whole (absent arm untouched).
    const mixed = layer({ islands: [
      island(MAIN, { wall_gap_mm: 20 }),
      island([175.5, 40, 195.5, 60]),
    ] });
    expect(finishes(mixed).filter((f) => f.dia > 4.51)).toEqual([]);
  });
});

describe("estFinish: bogus-wide recorded gap subtracts the proven host", () => {
  test("recorded 20 / 6 / 1e9 unattributed: clean loop only", () => {
    for (const gap of [20, 6, 1e9]) {
      const L = layer({ islands: [island(MAIN, { wall_gap_mm: gap })] });
      expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
      expect(estFinish(L, em476, st, [])).toBeCloseTo(15.674, 3);
      expect(estFinish(L, em317, st, [])).toBeCloseTo(58.403, 3);
    }
  });

  test("step-edge guard stands: unknown / reaching sibling prices full", () => {
    const L = layer();
    expect(estFinish(L, em635, st)).toBeCloseTo(30.897, 3);
    const sib = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: -4,
      est: { bbox_mm: [80, 20, 140, 80] as Bbox },
    } as PlanInputLayer;
    expect(estFinish(L, em635, st, [sib])).toBeCloseTo(30.897, 3);
  });

  test("both loops bogus / attributed clip + bogus: est 0", () => {
    const both = layer({ islands: [
      island(MAIN, { wall_gap_mm: 20 }),
      island([175.5, 40, 195.5, 60], { wall_gap_mm: 20 }),
    ] });
    expect(estFinish(both, em635, st, [])).toBeCloseTo(0, 3);
    expect(estFinish(both, em476, st, [])).toBeCloseTo(0, 3);
    const mixed = layer({ islands: [
      island(MAIN, { loop_index: 0, wall_gap_mm: 4.5 }),
      island([175.5, 40, 195.5, 60], { wall_gap_mm: 20 }),
    ] });
    expect(estFinish(mixed, em635, st, [])).toBeCloseTo(0, 3);
  });

  test("mixed bogus clip + attributed wide: clean loop + island", () => {
    const L = layer({ islands: [
      island(MAIN, { wall_gap_mm: 20 }),
      island([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
    ] });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(18.694, 3);
  });

  test("boundary host gap 6.30 subtracts, 6.34 prices full", () => {
    const clip = layer({ islands: [island([53.7, 40, 73.7, 60], { wall_gap_mm: 20 })] });
    expect(estFinish(clip, em635, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(clip, em476, st, [])).toBeCloseTo(38.990, 3);
    const wide = layer({ islands: [island([53.66, 40, 73.66, 60], { wall_gap_mm: 20 })] });
    expect(estFinish(wide, em635, st, [])).toBeCloseTo(30.897, 3);
  });
});

describe("standing forms byte-identical (no host invented)", () => {
  test("consistent recorded unattributed: recordedgapinfer arm admits partial (post-C composition)", () => {
    const L = layer({ islands: [island(MAIN, { wall_gap_mm: 4.5 })] });
    expect(fin(L, "EM6.35")!.seconds).toBeCloseTo(12.2, 1);
    expect(fin(L, "EM6.35")!.note).toContain("clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3);
    // Mixed bogus + consistent: both hosts proven, both clip.
    const mixed = layer({ islands: [
      island(MAIN, { wall_gap_mm: 20 }),
      island([175.5, 40, 195.5, 60], { wall_gap_mm: 4.5 }),
    ] });
    expect(finishes(mixed).filter((f) => f.dia > 4.51)).toEqual([]);
    expect(estFinish(mixed, em635, st, [])).toBeCloseTo(0, 3);
  });

  test("reentrant recorded 6 / narrow 2 / gap 0: never clamped away", () => {
    const reentrant = layer({ islands: [island([40, 40, 60, 60], { wall_gap_mm: 6 })] });
    // Post-C recordedgapinfer: consistent recorded gap is
    // the clip proof for the inferred host (never clamped).
    expect(fin(reentrant, "EM6.35")!.seconds).toBeCloseTo(12.2, 1);
    expect(fin(reentrant, "EM6.35")!.note).toContain("island wall gap 6.00 mm clips loop 1 of 2");
    expect(estFinish(reentrant, em635, st, [])).toBeCloseTo(12.203, 3);
    const narrow = layer({ islands: [island(MAIN, { wall_gap_mm: 2 })] });
    expect(fin(narrow, "EM6.35")!.seconds).toBeCloseTo(12.2, 1);
    expect(estFinish(narrow, em635, st, [])).toBeCloseTo(12.203, 3);
    const zero = layer({ minWidth: 60, islands: [island(MAIN, { wall_gap_mm: 0 })] });
    // Cohort D composition (v426gapzeroasym, same stack):
    // gap 0 unattributed now resolves its host by unique
    // containment in the ONE shared planner proof and
    // admits partial (note clips loop 1), priced full in
    // estFinish (hairline bound stands) — no longer the
    // base refuse-whole standing form.
    const zeroFin = finishes(zero);
    expect(zeroFin.length).toBeGreaterThan(0);
    expect(zeroFin.every((f) => f.note.includes("island wall gap 0.00 mm clips loop 1 of 2"))).toBe(true);
    expect(estFinish(zero, em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("reentrant bogus 25 vs host gap 20: clamp bound clips nothing, full stands", () => {
    const L = layer({ islands: [island([40, 40, 60, 60], { wall_gap_mm: 25 })] });
    expect(fin(L, "EM6.35")!.seconds).toBeCloseTo(30.9, 1);
    expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
  });

  test("absent / invalid wall_gap: post-B host inference refuses whole, est as today", () => {
    for (const extra of [{}, { wall_gap_mm: Number.NaN }, { wall_gap_mm: -3 }, { wall_gap_mm: Infinity }]) {
      const L = layer({ islands: [island(MAIN, extra)] });
      expect(fin(L, "EM6.35")).toBeUndefined();
      expect(estFinish(L, em635, st, [])).toBeCloseTo(12.203, 3); // post-B inferred-host subtraction
    }
  });

  test("no host / straddle / missing or bogus ring bbox / bogus loop_index: full stands", () => {
    const forms = [
      layer({ islands: [island([90, 40, 110, 60], { wall_gap_mm: 20 })] }),
      layer({ islands: [island([70, 40, 90, 60], { wall_gap_mm: 20 })] }),
      layer({ rings: [ring([20, 20, 80, 80]), ring()] }),
      layer({ rings: [ring(), ring()] }),
      layer({ rings: [ring([20, 20, 80, 80]), ring([140, 20, 260, 80])] }),
      layer({ rings: [ring([20, 20, 80, 80]), ring([200, 20, 140, 80])] }),
      layer({ islands: [island([210, 40, 230, 60], { wall_gap_mm: 20 })] }),
      layer({ islands: [island([75.5, 40, 55.5, 60], { wall_gap_mm: 20 })] }),
      // Ambiguous disparate candidates (gaps 4.5 / 15.5): the
      // sound bound 15.5 clips nothing at EM6.35.
      layer({ rings: [ring([20, 20, 80, 80]), ring([40, 20, 200, 80])] }),
      ...[2, -1, 0.5, Number.NaN].map((loop_index) =>
        layer({ islands: [island(MAIN, { loop_index, wall_gap_mm: 20 })] })),
    ];
    for (const L of forms) {
      expect(fin(L, "EM6.35")!.seconds).toBeCloseTo(30.9, 1);
      expect(fin(L, "EM6.35")!.note).not.toContain("clips loop");
      expect(estFinish(L, em635, st, [])).toBeCloseTo(30.897, 3);
    }
  });

  test("child-contained bogus 20: refuted child host, parent clamp composes", () => {
    // Suite-debt chunk51 composition: gap 20 exceeds the
    // child bbox side gap 4.5, so islandoutsidechild
    // refutes the child host (genuine child + overstated
    // gap prices as the parent island its record
    // describes) and the bogus-wide clamp then applies to
    // that parent form. Stacked price was 43.867 (full
    // loops + child + island, neither subtraction nor
    // clip); composed: loop 0 + island clipped, clean
    // loop + child contour stand, 25.172. Consistent-gap
    // child form (gap 4.5 / absent) still subtracts at
    // 24.406 with no clip note (probe chunk51).
    const L = layer({ est: { child_outers: [{
      bbox_mm: [30, 25, 80, 75] as Bbox, perimeter_mm: 200, shrink: 6.283,
      start_mm: [80, 50] as [number, number],
    }] } });
    expect(fin(L, "EM6.35")!.seconds).toBeCloseTo(25.2, 1);
    expect(fin(L, "EM6.35")!.note).toContain("clips loop 1 of 2");
    expect(estFinish(L, em635, st, [])).toBeCloseTo(25.172, 3);
  });
});

// Generator: the flown form the clamp must match.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426boguswiderecorded-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
const circle = (cx: number, cy: number, r: number) =>
  `  0\nCIRCLE\n  8\nPOCKET_D8.00\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;

describe("generator: bogus-wide geometry flies the clean loop only", () => {
  test("EM6.35 gap 4.5: moves 5, clip skip, est 12.203", () => {
    const dir = mkdtempSync(join(SCRATCH, "fly-"));
    DIRS.push(dir);
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${circle(50, 50, 30) + circle(65.5, 50, 10) + circle(170, 50, 30)}  0\nENDSEC\n  0\nEOF\n`);
    const L = layer();
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "fly", config_snapshot: {}, z_top: 8,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 320, y: 200, thickness: 8 },
      layers: [L],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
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
