// Multi-loop island attribution for the clipped-finish price
// (clipmultipin §4 / finishclipprice §4.2, v426loopislandattr).
//
// The generator skips an island-clipped loop whole (wall +
// island contours, finish_clipped_by_island) and flies the
// merged layer's other loops. estFinish's bbox zero is
// single-loop only — the merged est carried no island-to-loop
// attribution, so a multi-loop layer priced the clipped loop
// + island whole.
//
// Measured §0 (battery_v426loopislandattr_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426loopislandattr/probe.ts,
// EM6.35 feed 30 plunge 10, stored/hand finish):
//   R30/island R10 gap 5 + clean R30, depth 8: moves 5
//     (clean loop only, feedLen 337.283), est 30.897 — over
//     by 18.694, the clipped loop + island. Remaining
//     nominal 12.203 (one R30 loop).
//   both loops clipped: moves 0, est 37.389.
//   rect island gap 5 + clean R30: moves 5, est 35.108.
//   step hostile (rect gap 5 depth 4, deeper pocket sharing
//     the island-side wall + clean R30): moves 39, no skip —
//     the step-overcut ring rescues the clipped loop, so the
//     subtraction must stay guarded (price as today 34.852).
//     Far-y deeper (touches the proving wall away from the
//     island): moves 5, clipped loop still skipped — the
//     wall_gap proof's reaching guard is the rescuing form.
//   child outer inside the clipped loop's island + clean
//     R30: moves 10 (child + clean), est 37.686, remaining
//     nominal 14.808.
//   single L-notch wall_gap 6 / bbox gap 14: moves 0, est
//     28.235 (notchgap §4.1); multi notch + clean: moves 5,
//     est 40.437.
//
// Model: islands[].loop_index attributes each island to a
// loop_rings record (which carries bbox_mm on island loops).
// An island proves its loop clipped via the bbox side gap
// against its loop bbox or via wall_gap_mm, each under the
// finishclipprice step-edge sibling guard — except the
// sub-toolR wall_gap band (0.01 < g < toolR - 0.01,
// v426wallgapsubr), which no step ring rescues and which
// subtracts without known siblings. Subtraction only on
// complete, consistent attribution; absent/incomplete
// attribution prices exactly as today.
//
// Run: bun test lib/pipeline/est_finish_loop_island_attr.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

type Bbox = [number, number, number, number];
function island(
  perim: number,
  bbox: Bbox,
  extra: { loop_index?: number; wall_gap_mm?: number } = {},
) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}
function ring(perim: number, shrink: number, bbox?: Bbox) {
  return {
    perim_mm: perim, shrink, notches: [], collapse_mm: 30,
    ...(bbox ? { bbox_mm: bbox } : {}),
  };
}
function pocket(est: PlanInputLayer["est"], extra: Partial<PlanInputLayer> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est, ...extra,
  };
}

// Two R30 loops; loop 0 carries the gap-5 island, loop 1 clean.
const TWO_LOOPS = {
  perimeter_mm: 376.992, depth_mm: 8, loop_count: 2, shrink: 12.566,
  bbox_mm: [20, 20, 200, 80] as Bbox,
  loop_rings: [ring(188.496, 6.283, [20, 20, 80, 80]), ring(188.496, 6.283, [140, 20, 200, 80])],
  island_count: 1,
  islands: [island(62.832, [55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 })],
};
// Rect 60x60 island gap 5 (loop 0) + clean R30 (loop 1), depth 4.
const RECT_PLUS_CLEAN_D4 = {
  perimeter_mm: 428.496, depth_mm: 4, loop_count: 2, shrink: 14.283,
  bbox_mm: [20, 20, 250, 80] as Bbox,
  loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(188.496, 6.283, [190, 20, 250, 80])],
  island_count: 1,
  islands: [island(80, [55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 })],
};
const shallowRect = (est: PlanInputLayer["est"] = RECT_PLUS_CLEAN_D4): PlanInputLayer =>
  pocket(est, { layer: "POCKET_D4.00", cut_depth: 4, floor_z: 4 });
function sibling(
  layer: string,
  operation: PlanInputLayer["operation"],
  bbox: Bbox | null,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return {
    layer, operation, part: "P01", start_depth: 0, cut_depth: 8,
    est: bbox ? { bbox_mm: bbox } : {}, ...extra,
  };
}

describe("estFinish: attributed clipped loop subtracts, clean loop stands", () => {
  test("multi-loop one clipped: est is the clean loop only (12.203)", () => {
    // Base: 30.897 (over by 18.694, §0 moves 5).
    expect(estFinish(pocket({ ...TWO_LOOPS }), tool, st, [])).toBeCloseTo(12.203, 3);
  });

  test("both loops clipped: est 0", () => {
    // Base: 37.389 (§0 moves 0).
    const L = pocket({
      ...TWO_LOOPS, island_count: 2,
      islands: [
        island(62.832, [55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 }),
        island(62.832, [175, 40, 195, 60], { loop_index: 1, wall_gap_mm: 5 }),
      ],
    });
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("island on loop 1 only: loop 0 stands", () => {
    const L = pocket({
      ...TWO_LOOPS,
      islands: [island(62.832, [175, 40, 195, 60], { loop_index: 1, wall_gap_mm: 5 })],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(12.203, 3);
  });

  test("unequal loops: rect clipped + clean circle (12.203); circle clipped + clean rect", () => {
    // Base rect+clean at depth 8: 35.108 (§0). Remaining is
    // the clean R30 alone. Swapped: remaining is the rect
    // alone (its single-loop price, composed).
    const rectClean = pocket({
      ...RECT_PLUS_CLEAN_D4, depth_mm: 8,
      bbox_mm: [20, 20, 200, 80] as Bbox,
      loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(188.496, 6.283, [140, 20, 200, 80])],
    });
    expect(estFinish(rectClean, tool, st, [])).toBeCloseTo(12.203, 3);
    const circleClipped = pocket({
      ...RECT_PLUS_CLEAN_D4, depth_mm: 8,
      bbox_mm: [20, 20, 200, 80] as Bbox,
      loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(188.496, 6.283, [140, 20, 200, 80])],
      islands: [island(62.832, [175, 40, 195, 60], { loop_index: 1, wall_gap_mm: 5 })],
    });
    const rectAlone = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estFinish(circleClipped, tool, st, []))
      .toBeCloseTo(estFinish(rectAlone, tool, st), 9);
  });

  test("notch loop: wall_gap proves where the loop bbox gap is wide", () => {
    // L-notch loop (bbox gap 14, wall_gap 6) + clean R30.
    // Base: 40.437 (§0 moves 5).
    const L = pocket({
      perimeter_mm: 468.496, depth_mm: 8, loop_count: 2, shrink: 14.283,
      bbox_mm: [0, 0, 200, 70] as Bbox,
      loop_rings: [ring(280, 8, [0, 0, 70, 70]), ring(188.496, 6.283, [140, 20, 200, 80])],
      island_count: 1,
      islands: [island(120, [14, 18, 54, 38], { loop_index: 0, wall_gap_mm: 6 })],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(12.203, 3);
  });

  test("bbox proof alone (no wall_gap): loop side gap subtracts", () => {
    const L = pocket({
      ...TWO_LOOPS,
      islands: [island(62.832, [55, 40, 75, 60], { loop_index: 0 })],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(12.203, 3);
  });

  test("wall_gap proof alone (no loop bbox): subtracts", () => {
    const L = pocket({
      ...TWO_LOOPS,
      loop_rings: [ring(188.496, 6.283), ring(188.496, 6.283)],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(12.203, 3);
  });

  test("single-loop notch wall_gap: est 0 (notchgap §4.1)", () => {
    // Base: 28.235 (§0 moves 0).
    const L = pocket({
      perimeter_mm: 280, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [0, 0, 70, 70] as Bbox,
      loop_rings: [ring(280, 8, [0, 0, 70, 70])],
      island_count: 1,
      islands: [island(120, [14, 18, 54, 38], { loop_index: 0, wall_gap_mm: 6 })],
    });
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("child outer in clipped loop's island: child + clean stand (14.808)", () => {
    // Base: 37.686 (§0 moves 10).
    const L = pocket({
      ...TWO_LOOPS,
      islands: [island(125.664, [35, 30, 75, 70], { loop_index: 0, wall_gap_mm: 5 })],
      child_outers: [{
        bbox_mm: [48, 43, 62, 57] as Bbox, perimeter_mm: 43.982,
        shrink: 6.283, start_mm: [62, 50] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(14.808, 3);
  });

  test("single clipped loop + child: child alone stands (2.605)", () => {
    const L = pocket({
      perimeter_mm: 188.496, depth_mm: 8, loop_count: 1, shrink: 6.283,
      bbox_mm: [20, 20, 80, 80] as Bbox,
      loop_rings: [ring(188.496, 6.283, [20, 20, 80, 80])],
      island_count: 1,
      islands: [island(125.664, [35, 30, 75, 70], { loop_index: 0, wall_gap_mm: 5 })],
      child_outers: [{
        bbox_mm: [48, 43, 62, 57] as Bbox, perimeter_mm: 43.982,
        shrink: 6.283, start_mm: [62, 50] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(2.605, 3);
  });

  test("island on the clean loop stands with it (18.694)", () => {
    const L = pocket({
      ...TWO_LOOPS, island_count: 2,
      islands: [
        island(62.832, [55, 40, 75, 60], { loop_index: 0, wall_gap_mm: 5 }),
        island(62.832, [160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(18.694, 3);
  });

  test("two islands, one loop: one guarded proof, one unguarded — subtracts", () => {
    // Rect loop, islands at both side gaps 5, no wall_gap
    // (bbox proofs only); deeper pocket guards the right
    // proof, the left proof still clips the loop.
    const L = shallowRect({
      ...RECT_PLUS_CLEAN_D4, island_count: 2,
      islands: [
        island(80, [55, 40, 75, 60], { loop_index: 0 }),
        island(80, [25, 40, 45, 60], { loop_index: 0 }),
      ],
    });
    const deeperRight = sibling("POCKET_D8.00", "pocket", [80, 20, 140, 80], { floor_z: 0 });
    expect(estFinish(L, tool, st, [deeperRight])).toBeCloseTo(12.118, 3);
  });

  test("wall_gap boundary: 6.30 clips, 6.34 flies at full price", () => {
    // Island centred (bbox gap 20): only the wall_gap proof
    // can fire. Generator flies gap >= dia - 0.01.
    const at = (gap: number) => pocket({
      ...TWO_LOOPS,
      islands: [island(62.832, [40, 40, 60, 60], { loop_index: 0, wall_gap_mm: gap })],
    });
    expect(estFinish(at(6.3), tool, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(at(6.34), tool, st, [])).toBeCloseTo(30.897, 3);
  });
});

describe("estFinish: absent/incomplete attribution prices as today", () => {
  const today = 30.897;
  test("no loop_index, recorded gap: inferred host subtracts (v426recordedgapinfer)", () => {
    // Island bbox gap 5 to loop 0, recorded 5 consistent,
    // inside exactly one ring bbox — containment proves the
    // host; full bounds in recorded_gap_infer.test.ts.
    const L = pocket({
      ...TWO_LOOPS,
      islands: [island(62.832, [55, 40, 75, 60], { wall_gap_mm: 5 })],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(12.203, 3);
  });

  test("no loop_rings: today", () => {
    const { loop_rings: _drop, ...est } = TWO_LOOPS;
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(today, 3);
  });

  test("loop_rings length / perim sum / shrink sum mismatch: today", () => {
    const short = pocket({ ...TWO_LOOPS, loop_rings: [ring(188.496, 6.283, [20, 20, 80, 80])] });
    expect(estFinish(short, tool, st, [])).toBeCloseTo(today, 3);
    const perimOff = pocket({
      ...TWO_LOOPS,
      loop_rings: [ring(150, 6.283, [20, 20, 80, 80]), ring(188.496, 6.283, [140, 20, 200, 80])],
    });
    expect(estFinish(perimOff, tool, st, [])).toBeCloseTo(today, 3);
    const shrinkOff = pocket({
      ...TWO_LOOPS,
      loop_rings: [ring(188.496, 2, [20, 20, 80, 80]), ring(188.496, 6.283, [140, 20, 200, 80])],
    });
    expect(estFinish(shrinkOff, tool, st, [])).toBeCloseTo(today, 3);
  });

  test("island_count mismatch / bad loop_index: today", () => {
    const countOff = pocket({ ...TWO_LOOPS, island_count: 2 });
    expect(estFinish(countOff, tool, st, [])).toBeCloseTo(today, 3);
    for (const loop_index of [2, -1, 0.5, Number.NaN]) {
      const L = pocket({
        ...TWO_LOOPS,
        islands: [island(62.832, [55, 40, 75, 60], { loop_index, wall_gap_mm: 5 })],
      });
      expect(estFinish(L, tool, st, [])).toBeCloseTo(today, 3);
    }
  });

  test("island bbox outside its attributed loop: today", () => {
    const L = pocket({
      ...TWO_LOOPS,
      islands: [island(62.832, [155, 40, 175, 60], { loop_index: 0, wall_gap_mm: 5 })],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(today, 3);
  });

  test("degenerate loop contour: attribution today, helical per-loop", () => {
    // Clip attribution stays inconsistent (contour_i <= 0), so
    // no subtraction; the helical term prices per-loop since
    // v426helicalunequalfinish: contour_i -129.004 (skipped,
    // no helical length) + 168.547 vs the merged even split
    // of contourPerim 39.543 — the only delta vs merged.
    const L = pocket({
      ...TWO_LOOPS, shrink: 106.283,
      loop_rings: [ring(188.496, 100, [20, 20, 80, 80]), ring(188.496, 6.283, [140, 20, 200, 80])],
    });
    const { loop_rings: _r, islands: _i, ...merged } = L.est;
    const c2 = 188.496 - 6.283 * 3.175;
    const per = (376.992 - 106.283 * 3.175) / 2;
    expect(
      estFinish(L, tool, st, []) -
        estFinish(pocket({ ...merged, island_count: 1, islands: L.est.islands }), tool, st),
    ).toBeCloseTo((Math.hypot(c2, 8) - 2 * Math.hypot(per, 8)) / 30, 9);
  });

  test("siblings absent: today, never assumed none", () => {
    expect(estFinish(pocket({ ...TWO_LOOPS }), tool, st)).toBeCloseTo(today, 3);
  });

  test("smaller tool fits the gap: full price, no subtraction", () => {
    const small = makeEndmill(3.175, st);
    const { loop_rings: _r, ...merged } = TWO_LOOPS;
    expect(estFinish(pocket({ ...TWO_LOOPS }), small, st, []))
      .toBeCloseTo(estFinish(pocket(merged), small, st), 9);
  });
});

describe("estFinish: step-edge guard composes per loop", () => {
  const todayD4 = 34.852;
  test("deeper pocket sharing the clipped loop's island wall: today", () => {
    // §0: moves 39, the finish flies both loops.
    const deeper = sibling("POCKET_D8.00", "pocket", [80, 20, 140, 80], { floor_z: 0 });
    expect(estFinish(shallowRect(), tool, st, [deeper])).toBeCloseTo(todayD4, 3);
  });

  test("through profile sharing the island wall: today", () => {
    const prof = sibling("PROFILE_THRU", "profile", [80, 20, 140, 80]);
    expect(estFinish(shallowRect(), tool, st, [prof])).toBeCloseTo(todayD4, 3);
  });

  test("qualifying sibling with no bbox: today", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(shallowRect(), tool, st, [tc])).toBeCloseTo(todayD4, 3);
  });

  test("annular deeper pocket containing the clipped loop: today", () => {
    const annulus = sibling("POCKET_D8.00", "pocket", [0, 0, 120, 120], { floor_z: 0 });
    expect(estFinish(shallowRect(), tool, st, [annulus])).toBeCloseTo(todayD4, 3);
  });

  test("profile containing only the clipped loop: today (not the outline)", () => {
    const inner = sibling("PROFILE_THRU", "profile", [10, 10, 90, 90]);
    expect(estFinish(shallowRect(), tool, st, [inner])).toBeCloseTo(todayD4, 3);
  });

  test("outline profile containing the merged layer: subtraction stands", () => {
    const outer = sibling("PROFILE_THRU", "profile", [0, 0, 300, 120]);
    expect(estFinish(shallowRect(), tool, st, [outer])).toBeCloseTo(12.118, 3);
  });

  test("deeper pocket on the clean loop / far wall only: subtraction stands", () => {
    const cleanSide = sibling("POCKET_D8.00", "pocket", [250, 20, 310, 80], { floor_z: 0 });
    expect(estFinish(shallowRect(), tool, st, [cleanSide])).toBeCloseTo(12.118, 3);
    const far = sibling("POCKET_D8.00", "pocket", [-40, 20, 20, 80], { floor_z: 0 });
    expect(estFinish(shallowRect(), tool, st, [far])).toBeCloseTo(12.118, 3);
  });

  test("far-y deeper on the proving wall: wall_gap proof subtracts (§0 moves 5)", () => {
    const fary = sibling("POCKET_D8.00", "pocket", [80, 70, 140, 80], { floor_z: 0 });
    expect(estFinish(shallowRect(), tool, st, [fary])).toBeCloseTo(12.118, 3);
  });

  test("far-y deeper without wall_gap: bbox proof guarded, today", () => {
    const est = {
      ...RECT_PLUS_CLEAN_D4,
      islands: [island(80, [55, 40, 75, 60], { loop_index: 0 })],
    };
    const fary = sibling("POCKET_D8.00", "pocket", [80, 70, 140, 80], { floor_z: 0 });
    expect(estFinish(shallowRect(est), tool, st, [fary])).toBeCloseTo(todayD4, 3);
  });
});

// Generator-level hostiles (§0 first-hand): the subtraction
// must match what flies, and the guarded case must fly.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426loopislandattr-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 320, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: layers[0]!.layer,
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: op.skipped.map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}
const circle = (layer: string, cx: number, cy: number, r: number) =>
  `  0\nCIRCLE\n  8\n${layer}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
const rectEnt = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator hostile: per-loop subtraction matches what flies", () => {
  test("one clipped + clean: flies 5, est 12.203", () => {
    const { moves, skipped, estS } = fly("one-clipped",
      circle("POCKET_D8.00", 50, 50, 30) + circle("POCKET_D8.00", 65, 50, 10) +
      circle("POCKET_D8.00", 170, 50, 30),
      [pocket({ ...TWO_LOOPS })]);
    expect(moves).toBe(5);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(12.203, 3);
  });

  test("deeper sharing the island wall: flies 39, est priced as today", () => {
    const { moves, skipped, estS } = fly("step-deeper",
      rectEnt("POCKET_D4.00", 20, 20, 80, 80) + rectEnt("POCKET_D4.00", 55, 40, 75, 60) +
      circle("POCKET_D4.00", 220, 50, 30) + rectEnt("POCKET_D8.00", 80, 20, 140, 80),
      [shallowRect(),
       sibling("POCKET_D8.00", "pocket", [80, 20, 140, 80], { floor_z: 0 })]);
    expect(moves).toBe(39);
    expect(skipped).toEqual([]);
    expect(estS).toBeCloseTo(34.852, 3);
  });

  test("far-y deeper: flies 5, est subtracts to the clean loop", () => {
    const { moves, estS } = fly("step-fary",
      rectEnt("POCKET_D4.00", 20, 20, 80, 80) + rectEnt("POCKET_D4.00", 55, 40, 75, 60) +
      circle("POCKET_D4.00", 220, 50, 30) + rectEnt("POCKET_D8.00", 80, 70, 140, 80),
      [shallowRect(),
       sibling("POCKET_D8.00", "pocket", [80, 70, 140, 80], { floor_z: 0 })]);
    expect(moves).toBe(5);
    expect(estS).toBeCloseTo(12.118, 3);
  });

  test("child in clipped island + clean: flies 10, est 14.808", () => {
    const L = pocket({
      ...TWO_LOOPS,
      islands: [island(125.664, [35, 30, 75, 70], { loop_index: 0, wall_gap_mm: 5 })],
      child_outers: [{
        bbox_mm: [48, 43, 62, 57] as Bbox, perimeter_mm: 43.982,
        shrink: 6.283, start_mm: [62, 50] as [number, number],
      }],
    });
    const { moves, estS } = fly("child",
      circle("POCKET_D8.00", 50, 50, 30) + circle("POCKET_D8.00", 55, 50, 20) +
      circle("POCKET_D8.00", 55, 50, 7) + circle("POCKET_D8.00", 170, 50, 30),
      [L]);
    expect(moves).toBe(10);
    expect(estS).toBeCloseTo(14.808, 3);
  });
});

// Sub-toolR wall_gap (wallgapphantom §4.3, v426wallgapsubr):
// 0.01 < wall_gap_mm < toolR - 0.01 clips for every ring offset
// d in [0, toolR] (|d - g| < toolR - 0.01), step ring included,
// so the attributed subtraction needs neither known siblings
// nor the step guard in that band. Measured §0
// (battery_v426wallgapsubr_2026-12-10.log): two-loop wall_gap 2
// est [] 12.203, unknown / no-bbox 30.897 on base.
describe("estFinish: sub-toolR wall_gap subtracts unconditionally", () => {
  const subR = () => pocket({
    ...TWO_LOOPS,
    islands: [island(62.832, [58, 40, 78, 60], { loop_index: 0, wall_gap_mm: 2 })],
  });

  test("wall_gap 2, siblings unknown: clean loop only (12.203)", () => {
    expect(estFinish(subR(), tool, st)).toBeCloseTo(12.203, 3);
  });

  test("wall_gap 2, qualifying sibling with no bbox: subtracts", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(subR(), tool, st, [tc])).toBeCloseTo(12.203, 3);
  });

  test("wall_gap 5, siblings unknown: priced as today (guard stands)", () => {
    expect(estFinish(pocket({ ...TWO_LOOPS }), tool, st)).toBeCloseTo(30.897, 3);
  });
});

// Hairline island attribution (wallgapsubr §4.1,
// v426hairlinisland): a hairline island (gap + thickness
// < 0.01, recorded wall_gap_mm <= 0.01) escapes the uniform
// ring, so its loop flies — the attributed subtraction must
// not remove it. Measured §0 on base a0f3ee6 (EM6.35 depth 8,
// two rect loops, loop 0 sliver): wall_gap 0.004 est 15.272
// (loop 1 only, false subtraction), unknown-siblings full
// price 35.518; wall_gap 0.02 / 5 subtract to 15.272 as today.
describe("estFinish: hairline island loop is not subtracted", () => {
  const hairlineLoops = (wallGap: number) => pocket({
    perimeter_mm: 480, depth_mm: 8, loop_count: 2, shrink: 16,
    bbox_mm: [20, 20, 200, 80] as Bbox,
    loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(240, 8, [140, 20, 200, 80])],
    island_count: 1,
    islands: [island(40.002, [79.999 - wallGap, 40, 80 - wallGap, 60],
      { loop_index: 0, wall_gap_mm: wallGap })],
  });

  test("wall_gap 0.004: both loops price (35.518)", () => {
    expect(estFinish(hairlineLoops(0.004), tool, st, [])).toBeCloseTo(35.518, 3);
  });

  test("wall_gap 0.02: subtraction stands (15.272)", () => {
    expect(estFinish(hairlineLoops(0.02), tool, st, [])).toBeCloseTo(15.272, 3);
  });
});
