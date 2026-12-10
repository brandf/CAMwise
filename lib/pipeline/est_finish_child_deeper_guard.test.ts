// estFinish: the host loop's own deeper layer does not guard
// the clip proof (childclipprice §4.3, v426childdeeperguard).
//
// v426childclipprice subtracts a clipped child loop under
// the sibling step-edge guard, but the child's own deeper
// layer — a deeper pocket with the child's exact outline,
// the classifier-shaped sibling for a stepped child pocket —
// trips the guard: its bbox is flush with the child bbox
// (touching the proving side) and reaches the island. The
// generator's F13 step overcut fires only where the loop's
// outward normal marches INTO a deeper region
// (step_overcut.ts stepExtent); a same-outline deeper
// region lies inside the loop, the outward march exits it
// at once, extent 0 — it cannot rescue the ring.
//
// Measured §0 (battery_v426childdeeperguard_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426childdeeperguard/
// probe.ts, EM6.35 feed 30 plunge 10, depth 8, the
// childclipprice rects outer 100 / island 70 / child 50 /
// island2 10x20 gap 5): child clipped + own deeper (D12 =
// child rect + island2) flies 30 moves +
// finish_clipped_by_island, nominal 46.896; base est
// 65.806, phantom 18.910. Adjacent deeper sharing the wall
// flies 64, est 65.806 — that guard stands. The same
// over-price on the other host forms: parent single-loop
// clipped + own deeper, base 46.896 vs 0; L-notch wall_gap
// 6 + own deeper flies 0, base 28.235 vs 0; attributed ring
// clipped + own deeper of that ring, base 34.852 vs 12.118
// (clean loop only).
//
// Model: a qualifying deeper pocket sibling is exempt from
// the step-edge guard when it is the host loop's own deeper
// layer by stored-field identity — bbox equal to the host
// loop bbox (all sides within the guard's 0.01 TOL),
// loop_count 1, perimeter_mm and shrink matching the host
// loop's (child record / parent est / attributed ring)
// within 0.002 (3 dp rounding). Bbox equality alone does
// not exempt: an equal-bbox multi-loop sibling (merged bbox
// coincidence, one loop a notch strip sharing a reentrant
// wall) can rescue, so identity-incomplete siblings guard
// exactly as today.
//
// Run: bun test lib/pipeline/est_finish_child_deeper_guard.test.ts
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

type B = [number, number, number, number];
function island(perim: number, bbox: B) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 0,
    est,
  };
}

// The childclipprice rects: island2 right gap to the child
// wall variable; gap 5 clips the child (flown 46.896),
// gap 10 flies all four contours (65.806).
const childGap = (gap: number) => ({
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [20, 20, 120, 120] as B,
  island_count: 2,
  islands: [
    island(280, [35, 35, 105, 105]),
    island(60, [85 - gap, 60, 95 - gap, 80]),
  ],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  }],
});

// A deeper pocket sibling; identity fields ride in estExtra.
function deeper(bbox: B, estExtra: Partial<PlanInputLayer["est"]> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4,
    est: { bbox_mm: bbox, ...estExtra },
  };
}
// The child's own deeper layer, classifier-shaped: same
// outline (bbox/perimeter/shrink of the child record),
// loop_count 1, island2 still its island.
const childOwnDeeper = () => deeper([45, 45, 95, 95], {
  perimeter_mm: 200, loop_count: 1, shrink: 8,
  island_count: 1, islands: [island(60, [80, 60, 90, 80])],
});

describe("estFinish: child's own deeper layer does not guard", () => {
  test("own deeper beside clipped child: subtraction stands", () => {
    // Base: 65.806 (phantom 18.910); generator flies 30 (§0).
    expect(estFinish(pocket(childGap(5)), tool, st, [childOwnDeeper()]))
      .toBeCloseTo(46.896, 3);
  });

  test("own deeper + disjoint deeper: subtraction stands", () => {
    const disjoint = deeper([200, 20, 260, 80],
      { perimeter_mm: 240, loop_count: 1, shrink: 8 });
    expect(estFinish(pocket(childGap(5)), tool, st, [childOwnDeeper(), disjoint]))
      .toBeCloseTo(46.896, 3);
  });

  test("own deeper + adjacent deeper sharing the wall: guard stands", () => {
    // The adjacent pocket rescues (§0: 64 moves); the
    // exemption is per sibling, never blanket.
    const adjacent = deeper([95, 45, 145, 95],
      { perimeter_mm: 200, loop_count: 1, shrink: 8 });
    expect(estFinish(pocket(childGap(5)), tool, st, [childOwnDeeper(), adjacent]))
      .toBeCloseTo(65.806, 3);
  });

  test("clean child gap 10 + own deeper: full price, no leak", () => {
    expect(estFinish(pocket(childGap(10)), tool, st, [childOwnDeeper()]))
      .toBeCloseTo(65.806, 3);
  });
});

describe("estFinish: identity-incomplete siblings still guard", () => {
  const L = () => pocket(childGap(5));
  test("bbox only (no perimeter/loop_count/shrink): priced as today", () => {
    expect(estFinish(L(), tool, st, [deeper([45, 45, 95, 95])]))
      .toBeCloseTo(65.806, 3);
  });

  test("equal-bbox multi-loop sibling: priced as today", () => {
    // Merged bbox coincidence — one of its loops can be a
    // notch strip sharing a reentrant wall and rescue.
    const multi = deeper([45, 45, 95, 95],
      { perimeter_mm: 132, loop_count: 3, shrink: 24 });
    expect(estFinish(L(), tool, st, [multi])).toBeCloseTo(65.806, 3);
  });

  test("perimeter mismatch: priced as today", () => {
    const s = deeper([45, 45, 95, 95],
      { perimeter_mm: 180, loop_count: 1, shrink: 8 });
    expect(estFinish(L(), tool, st, [s])).toBeCloseTo(65.806, 3);
  });

  test("shrink mismatch: priced as today", () => {
    const s = deeper([45, 45, 95, 95],
      { perimeter_mm: 200, loop_count: 1, shrink: 6.283 });
    expect(estFinish(L(), tool, st, [s])).toBeCloseTo(65.806, 3);
  });

  test("loop_count absent or 2: priced as today", () => {
    for (const loop_count of [undefined, 2]) {
      const s = deeper([45, 45, 95, 95],
        { perimeter_mm: 200, shrink: 8, ...(loop_count ? { loop_count } : {}) });
      expect(estFinish(L(), tool, st, [s])).toBeCloseTo(65.806, 3);
    }
  });

  test("profile with the child's identity: priced as today", () => {
    // Pocket-only exemption: a profile's stored identity is
    // not classifier-shaped (PROFILE_THRU carries no shrink),
    // so it guards as today (residual, battery §4).
    const prof: PlanInputLayer = {
      layer: "PROFILE_THRU", operation: "profile", part: "P01",
      start_depth: 0, cut_depth: 12,
      est: { bbox_mm: [45, 45, 95, 95], perimeter_mm: 200, loop_count: 1, shrink: 8 },
    };
    expect(estFinish(L(), tool, st, [prof])).toBeCloseTo(65.806, 3);
  });
});

// The same exemption on the other host forms the guard
// serves: parent loop (child attribution + single-loop
// zero), wall_gap proof, attributed ring.
describe("estFinish: own deeper on the other host forms", () => {
  test("parent clipped, child clean, parent's own deeper: child only", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120],
      island_count: 1,
      islands: [island(280, [45, 35, 115, 105])],
      child_outers: [{
        bbox_mm: [60, 50, 100, 90] as B,
        perimeter_mm: 160, shrink: 8, start_mm: [100, 70] as [number, number],
      }],
    });
    const own = deeper([20, 20, 120, 120],
      { perimeter_mm: 400, loop_count: 1, shrink: 8 });
    // Base: 56.838; flown child only 9.941 (childclipprice §0).
    expect(estFinish(L, tool, st, [own])).toBeCloseTo(9.941, 3);
  });

  test("single-loop clipped + own deeper: est 0", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120],
      island_count: 1,
      islands: [island(280, [45, 35, 115, 105])],
    });
    const own = deeper([20, 20, 120, 120],
      { perimeter_mm: 400, loop_count: 1, shrink: 8 });
    // Base: 46.896 (§0).
    expect(estFinish(L, tool, st, [own])).toBe(0);
  });

  test("L-notch wall_gap 6 + own deeper: est 0", () => {
    const L: PlanInputLayer = {
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 2,
      est: {
        perimeter_mm: 280, area_mm2: 3756, depth_mm: 8, min_width_mm: 14,
        corner_radius_mm: 0, bbox_mm: [0, 0, 70, 70], loop_count: 1,
        shrink: 8, island_count: 1,
        islands: [{
          perim_mm: 120, bbox_mm: [14, 18, 54, 38],
          start_mm: [54, 28], outward_mm: [1, 0], wall_gap_mm: 6,
        }],
      },
    };
    const own: PlanInputLayer = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: 0,
      est: { bbox_mm: [0, 0, 70, 70], perimeter_mm: 280, loop_count: 1, shrink: 8 },
    };
    // Base: 28.235; generator flies 0 (§0).
    expect(estFinish(L, tool, st, [own])).toBe(0);
  });

  test("attributed ring clipped + own deeper of that ring: clean loop only", () => {
    const ring = (perim: number, shrink: number, bbox: B) => ({
      perim_mm: perim, shrink, notches: [], collapse_mm: 30, bbox_mm: bbox,
    });
    const L: PlanInputLayer = {
      layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: {
        perimeter_mm: 428.496, depth_mm: 4, loop_count: 2, shrink: 14.283,
        bbox_mm: [20, 20, 250, 80],
        loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(188.496, 6.283, [190, 20, 250, 80])],
        island_count: 1,
        islands: [{
          perim_mm: 80, bbox_mm: [55, 40, 75, 60],
          start_mm: [75, 50], outward_mm: [1, 0], loop_index: 0, wall_gap_mm: 5,
        }],
      },
    };
    const own: PlanInputLayer = {
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: { bbox_mm: [20, 20, 80, 80], perimeter_mm: 240, loop_count: 1, shrink: 8 },
    };
    // Base: 34.852; clean loop only 12.118 (§0).
    expect(estFinish(L, tool, st, [own])).toBeCloseTo(12.118, 3);
  });
});

// Generator-level hostile (§0 first-hand): own deeper flies
// 30 + clip skip and must subtract; adjacent deeper flies
// 64 and must price in full.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childdeeperguard-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function flyFinish(neighbour: "own-deeper" | "adjacent") {
  const dir = mkdtempSync(join(SCRATCH, neighbour + "-"));
  DIRS.push(dir);
  const rect = (layer: string, b: B) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const loops: B[] = [
    [20, 20, 120, 120], [35, 35, 105, 105],
    [45, 45, 95, 95], [80, 60, 90, 80],
  ];
  let ents = loops.map((b) => rect("POCKET_D8.00", b)).join("");
  const layers: PlanInputLayer[] = [pocket(childGap(5))];
  if (neighbour === "own-deeper") {
    ents += rect("POCKET_D12.00", [45, 45, 95, 95]);
    ents += rect("POCKET_D12.00", [80, 60, 90, 80]);
    layers.push(childOwnDeeper());
  } else {
    ents += rect("POCKET_D12.00", [95, 45, 145, 95]);
    layers.push(deeper([95, 45, 145, 95],
      { perimeter_mm: 200, loop_count: 1, shrink: 8 }));
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: neighbour, config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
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

describe("generator hostile: own deeper does not rescue", () => {
  test("own deeper: flies 30 + clip skip, est parent+island", () => {
    const { moves, skipped, estS } = flyFinish("own-deeper");
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(46.896, 3);
  });

  test("adjacent deeper sharing the child wall: flies 64, est priced", () => {
    const { moves, skipped, estS } = flyFinish("adjacent");
    expect(moves).toBe(64);
    expect(skipped).toEqual([]);
    expect(estS).toBeCloseTo(65.806, 3);
  });
});
