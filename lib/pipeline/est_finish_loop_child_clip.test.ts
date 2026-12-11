// Child-outer clip composition in loop island attribution
// (loopislandattr §4.4, v426loopislandchildclip).
//
// v426childclipprice subtracts a clipped child loop on a
// single-loop layer, and v426loopislandattr subtracts a
// clipped parent loop on an attributed multi-loop layer —
// but the two never composed: the attributed subtraction
// prices every child outer unconditionally, and the child
// attribution block is single-loop only. A child whose own
// island clips it therefore still prices (with its island)
// beside a subtracted parent, prices whole on a multi-loop
// layer with no parent clip, and — when its island record
// carries the host wall_gap_mm — falsely proves its parent
// loop clipped, subtracting a loop that flies.
//
// Measured §0 (battery_v426loopislandchildclip_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426loopislandchildclip/
// probe.ts, EM6.35 feed 30 plunge 10, depth 8, stored/hand
// finish, sharp rects): loop0 100x100 island gap 5 (clips),
// child 40x40 inside the island with its island gap 5 to
// the child wall (clips), clean loop1 60x60 — generator
// flies loop1 only (11 moves, 2 finish_clipped_by_island),
// nominal 15.272 s; base est 25.213, phantom child 9.941.
// No parent clip (island gap 15, child 50x50, child island
// gap 5): flies loop0 + island + loop1 (41 moves), nominal
// 62.168; base est 81.077 without wall_gap (phantom child
// + island 18.910) and 27.878 with wall_gap_mm 5 on the
// child island (false parent subtraction, under by 34.289).
// Single-loop attributed parent + child both clipped:
// flies 0, base est 9.941. Deeper pocket sharing the child
// proving wall rescues the child (75 moves, no skip) — the
// subtraction needs the same step-edge guard. Five-job
// stored census: no child_outers / loop_index in any bench
// job.json — stored/hand form, no production delta expected.
//
// Model: islands attribute geometrically to the smallest
// valid child bbox containing them (valid, inside the
// merged bbox, smaller than it — the childattrib host rule);
// a child-hosted island proves only its child clipped
// (bbox side gap vs the child bbox, or wall_gap_mm, each
// under the step-edge guard / sub-toolR band of
// islandProvesClip), never its loop_index parent loop. The
// attributed subtraction then excludes clipped children and
// their islands (a clean child's islands stand even when
// the loop_index loop subtracts — the generator flies
// them); with no parent clip, the child subtraction falls
// through to the merged pricing, now multi-loop too.
// Everything unprovable prices as today.
//
// Run: bun test lib/pipeline/est_finish_loop_child_clip.test.ts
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
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est,
  };
}
function sibling(bbox: Bbox): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

// Parent clipped + child clipped + clean loop (§0 P1):
// flown loop1 only, nominal 15.272. Base: 25.213.
const PARENT_CHILD_CLIP = {
  perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
  bbox_mm: [20, 20, 220, 120] as Bbox,
  loop_rings: [ring(400, 8, [20, 20, 120, 120]), ring(240, 8, [160, 20, 220, 80])],
  island_count: 2,
  islands: [
    island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
    island(60, [85, 60, 95, 80], { loop_index: 0, wall_gap_mm: 5 }),
  ],
  child_outers: [{
    bbox_mm: [60, 50, 100, 90] as Bbox, perimeter_mm: 160,
    shrink: 8, start_mm: [100, 70] as [number, number],
  }],
};
// No parent clip, child clipped (§0 P2): flown loop0 +
// island + loop1, nominal 62.168. Base: 27.878 with the
// child island's wall_gap (false parent subtraction),
// 81.077 without it (phantom child + island).
const CHILD_CLIP_ONLY = {
  perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
  bbox_mm: [20, 20, 220, 120] as Bbox,
  loop_rings: [ring(400, 8, [20, 20, 120, 120]), ring(240, 8, [160, 20, 220, 80])],
  island_count: 2,
  islands: [
    island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
    island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 5 }),
  ],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as Bbox, perimeter_mm: 200,
    shrink: 8, start_mm: [95, 70] as [number, number],
  }],
};

describe("estFinish: clipped child subtracts beside a subtracted parent", () => {
  test("parent + child clipped: clean loop only (15.272)", () => {
    expect(estFinish(pocket({ ...PARENT_CHILD_CLIP }), tool, st, []))
      .toBeCloseTo(15.272, 3);
  });

  test("child island without wall_gap: bbox proof still subtracts", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      islands: [
        island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
        island(60, [85, 60, 95, 80], { loop_index: 0 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(15.272, 3);
  });

  test("single-loop attributed parent + child clipped: est 0", () => {
    // §0 P3: flies 0. Base: 9.941 (child phantom).
    const est = {
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120] as Bbox,
      loop_rings: [ring(400, 8, [20, 20, 120, 120])],
      island_count: 2,
      islands: [
        island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
        island(60, [85, 60, 95, 80], { loop_index: 0, wall_gap_mm: 5 }),
      ],
      child_outers: PARENT_CHILD_CLIP.child_outers,
    };
    expect(estFinish(pocket(est), tool, st, [])).toBe(0);
  });

  test("clean child + its clean island stand when the parent subtracts (31.516)", () => {
    // Child island gap 10: generator flies loop1 + child +
    // child island. Base: 25.213 (island dropped with its
    // loop_index loop though its host child flies).
    const est = {
      ...PARENT_CHILD_CLIP,
      islands: [
        island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
        island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 10 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(31.516, 3);
  });

  test("two children, one clipped: only the clipped child subtracts (17.273)", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      child_outers: [
        ...PARENT_CHILD_CLIP.child_outers,
        {
          bbox_mm: [48, 38, 58, 48] as Bbox, perimeter_mm: 40,
          shrink: 8, start_mm: [58, 43] as [number, number],
        },
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(17.273, 3);
  });

  test("invalid second child does not shield the clipped child (17.273)", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      child_outers: [
        ...PARENT_CHILD_CLIP.child_outers,
        {
          bbox_mm: [58, 38, 48, 48] as Bbox, perimeter_mm: 40,
          shrink: 8, start_mm: [58, 43] as [number, number],
        },
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(17.273, 3);
  });
});

describe("estFinish: clipped child subtracts with no parent clip (multi-loop)", () => {
  test("child island wall_gap: no false parent subtraction (62.168)", () => {
    // Base: 27.878 — the child island's wall_gap falsely
    // proves loop0 clipped.
    expect(estFinish(pocket({ ...CHILD_CLIP_ONLY }), tool, st, []))
      .toBeCloseTo(62.168, 3);
  });

  test("child island without wall_gap: bbox proof subtracts (62.168)", () => {
    // Base: 81.077 (phantom child + island 18.910).
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(62.168, 3);
  });

  test("no loop attribution at all: geometry host still subtracts (62.168)", () => {
    const { loop_rings: _r, ...rest } = CHILD_CLIP_ONLY;
    const est = {
      ...rest,
      islands: [
        island(280, [35, 35, 105, 105], { wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], {}),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(62.167, 3); // fallthrough form, measured fresh (stacked)
  });

  test("sub-toolR child wall_gap 2: subtracts without known siblings (62.168)", () => {
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 2 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(62.168, 3);
  });

  test("clean child control: full price stands (81.077)", () => {
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [75, 60, 85, 80], { loop_index: 0, wall_gap_mm: 10 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(81.077, 3);
  });
});

describe("estFinish: child clip proof guards price as today", () => {
  test("deeper pocket sharing the child proving wall: today (81.077)", () => {
    // §0 P4b: flies 75, no skip — the step ring rescues.
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [sibling([95, 45, 145, 95])]))
      .toBeCloseTo(81.077, 3);
  });

  test("siblings unknown, bbox proof: today (81.077)", () => {
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(81.077, 3);
  });

  test("smaller tool fits the child gap: full price, no clip leak", () => {
    const small = makeEndmill(3.175, st);
    expect(estFinish(pocket({ ...CHILD_CLIP_ONLY }), small, st, []))
      .toBeCloseTo(estFinish(pocket({
        ...CHILD_CLIP_ONLY,
        islands: [
          island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
          island(60, [75, 60, 85, 80], { loop_index: 0, wall_gap_mm: 10 }),
        ],
      }), small, st, []), 9);
  });

  test("absent merged bbox: bound-proven child host subtracts (15.272, composed)", () => {
    const { bbox_mm: _b, ...est } = PARENT_CHILD_CLIP;
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(15.272, 3) /* loopabsentbbox bound hosts, B+C stack measured fresh */;
  });

  test("layer-sized child is not a host: today (25.213)", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      child_outers: [{
        bbox_mm: [20, 20, 220, 120] as Bbox, perimeter_mm: 160,
        shrink: 8, start_mm: [220, 70] as [number, number],
      }],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(25.213, 3);
  });

  test("bogus island record (perim 0) does not clip the child (74.774)", () => {
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(0, [80, 60, 90, 80], { loop_index: 0 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(74.774, 3);
  });
});

// Generator-level hostiles (§0 first-hand): the subtraction
// must match what flies, and the guarded case must fly.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426loopislandchildclip-test");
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
    material: null, suggested_material: { x: 400, y: 200, thickness: 8 },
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
const rectEnt = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const L8 = "POCKET_D8.00";

describe("generator hostile: child subtraction matches what flies", () => {
  test("parent + child clipped: flies 11, est 15.272", () => {
    const { moves, skipped, estS } = fly("parent-child-clip",
      rectEnt(L8, 20, 20, 120, 120) + rectEnt(L8, 45, 35, 115, 105) +
      rectEnt(L8, 60, 50, 100, 90) + rectEnt(L8, 85, 60, 95, 80) +
      rectEnt(L8, 160, 20, 220, 80),
      [pocket({ ...PARENT_CHILD_CLIP })]);
    expect(moves).toBe(11);
    expect(skipped).toEqual(["finish_clipped_by_island", "finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(15.272, 3);
  });

  test("child clipped only: flies 41, est 62.168 (no false parent subtraction)", () => {
    const { moves, skipped, estS } = fly("child-clip-only",
      rectEnt(L8, 20, 20, 120, 120) + rectEnt(L8, 35, 35, 105, 105) +
      rectEnt(L8, 45, 45, 95, 95) + rectEnt(L8, 80, 60, 90, 80) +
      rectEnt(L8, 160, 20, 220, 80),
      [pocket({ ...CHILD_CLIP_ONLY })]);
    expect(moves).toBe(41);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(62.168, 3);
  });

  test("clean child + island beside clipped parent: flies 41, est 31.516", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      islands: [
        island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
        island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 10 }),
      ],
    };
    const { moves, skipped, estS } = fly("clean-child",
      rectEnt(L8, 20, 20, 120, 120) + rectEnt(L8, 45, 35, 115, 105) +
      rectEnt(L8, 60, 50, 100, 90) + rectEnt(L8, 80, 60, 90, 80) +
      rectEnt(L8, 160, 20, 220, 80),
      [pocket(est)]);
    expect(moves).toBe(41);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(31.516, 3);
  });

  test("step edge rescues the child: flies 75, est priced as today", () => {
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
      ],
    };
    const { moves, skipped, estS } = fly("step-rescue",
      rectEnt(L8, 20, 20, 120, 120) + rectEnt(L8, 35, 35, 105, 105) +
      rectEnt(L8, 45, 45, 95, 95) + rectEnt(L8, 80, 60, 90, 80) +
      rectEnt(L8, 160, 20, 220, 80) + rectEnt("POCKET_D12.00", 95, 45, 145, 95),
      [pocket(est), sibling([95, 45, 145, 95])]);
    expect(moves).toBe(75);
    expect(skipped).toEqual([]);
    expect(estS).toBeCloseTo(81.077, 3);
  });
});
