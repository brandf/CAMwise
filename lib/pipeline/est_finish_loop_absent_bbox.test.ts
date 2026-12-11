// Absent merged bbox in child-host island attribution
// (loopislandchildclip §4.1, v426loopislandabsentbbox).
//
// The child-host rule (childattrib / loopislandchildclip)
// validates a child outer as an island host against the
// merged layer bbox: valid bbox, inside the merged bbox,
// smaller than it. With the merged bbox absent or bogus
// (stored/hand ests predating the field) the host is
// unprovable under that rule, so a child clipped by its own
// island prices beside a subtracted parent, a child island's
// wall_gap_mm can falsely prove the parent clipped, and the
// single-loop child subtraction never engages at all.
//
// Measured §0 (battery_v426loopislandabsentbbox_2026-12-10
// .log, probe ~/workspace/tmp-scratch/
// v426loopislandabsentbbox/probe.ts, EM6.35 feed 30 plunge
// 10, depth 8, stored/hand finish, sharp rects; flown from
// toolpathsEnvelope, est on base 919b377): parent + child
// clipped + clean loop, merged bbox absent — flies clean
// loop only (11 moves, 2 finish_clipped_by_island), nominal
// 15.272 s; base est 25.213 (phantom child 9.941), same
// with a NaN merged bbox. Child clipped only, absent:
// flies 62.167 nominal; base 27.878 with the child island's
// wall_gap_mm (false parent subtraction) and 81.077 without
// it. Clean child + clean island beside a subtracted
// parent, absent: flies 41 moves, nominal 31.516; base
// 25.213 (the flown child island dropped with its
// loop_index loop). Single-loop child clipped, absent:
// flies 30 moves, nominal 46.896; base 65.806. Single-loop
// parent + child clipped (wall_gap proofs), absent: flies
// 0; base 63.141. Parent clipped only (wall_gap), absent:
// flies child only, nominal 9.941; base 56.838. Five-job
// stored census: no child_outers / loop_index / island
// records in any bench job.json — stored/hand form, zero
// production delta expected.
//
// Model: absent/bogus merged bbox only (merged-present
// child-host composition is the adjacent
// v426loopislandchildclip line). A child is a host when its
// bbox is valid and geometrically bounded by a record that
// must contain it: a loop_rings bbox or an island bbox
// (the child pocket sits in island material, so its bbox
// lies inside that island's bbox), strictly smaller than
// the bound, with perimeter/bbox consistency on child,
// bound, and proving island (a loop attaining its bbox has
// perim >= 2*max(w,h)). Invalid / outside-bound /
// bound-sized children are not hosts and price as today,
// per child — valid siblings still subtract, and a bogus
// competitor reaching outside the bound cannot steal the
// island. A child-hosted island proves only its child
// (bbox gap / wall_gap_mm / sub-toolR band under the
// step-edge guard, no outline-profile exemption — without
// the merged bbox no profile can be proven the part
// outline); it never proves its loop_index loop, and a
// clean child's islands stand. Single-loop parent proof
// absent the merged bbox is wall_gap_mm only (no bbox gap
// without a parent bbox). No bound record (child island
// only) prices as today — decision pin.
//
// Run: bun test lib/pipeline/est_finish_loop_absent_bbox.test.ts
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
function sibling(bbox: Bbox, operation: "pocket" | "profile" = "pocket"): PlanInputLayer {
  return {
    layer: operation === "profile" ? "PROFILE_THRU" : "POCKET_D12.00",
    operation, part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

// Parent + child clipped + clean loop, NO merged bbox (§0):
// flown clean loop only, nominal 15.272. Base: 25.213.
const PARENT_CHILD_CLIP = {
  perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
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
// Child clipped only, no merged bbox (§0): flown 62.167.
// Base: 27.878 with wall_gap, 81.077 without.
const CHILD_CLIP_ONLY = {
  perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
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
// Single-loop child clipped, no merged bbox (§0): flown
// parent + island, nominal 46.896. Base: 65.806.
const FALL_CHILD_CLIP = {
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  island_count: 2,
  islands: [island(280, [35, 35, 105, 105]), island(60, [80, 60, 90, 80])],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as Bbox, perimeter_mm: 200,
    shrink: 8, start_mm: [95, 70] as [number, number],
  }],
};

describe("estFinish: absent merged bbox, clipped child subtracts", () => {
  test("attributed parent + child clipped: clean loop only (15.272)", () => {
    expect(estFinish(pocket({ ...PARENT_CHILD_CLIP }), tool, st, []))
      .toBeCloseTo(15.272, 3);
  });

  test("bogus merged bbox (NaN / reversed): same subtraction", () => {
    for (const bbox_mm of [[NaN, 20, 220, 120], [220, 20, 20, 120]] as Bbox[]) {
      expect(estFinish(pocket({ ...PARENT_CHILD_CLIP, bbox_mm }), tool, st, []))
        .toBeCloseTo(15.272, 3);
    }
  });

  test("child clipped only, wall_gap: no false parent subtraction (62.167)", () => {
    expect(estFinish(pocket({ ...CHILD_CLIP_ONLY }), tool, st, []))
      .toBeCloseTo(62.168, 3); /* B+C stack measured fresh */
  });

  test("child clipped only, no wall_gap: bbox proof subtracts (62.167)", () => {
    const est = {
      ...CHILD_CLIP_ONLY,
      islands: [
        island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(62.168, 3);
  });

  test("clean child + island stand beside subtracted parent (31.516)", () => {
    // Base 25.213 under-prices: the flown child island drops
    // with its loop_index loop though its host child flies.
    const est = {
      ...PARENT_CHILD_CLIP,
      islands: [
        island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
        island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 10 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(31.516, 3);
  });

  test("single-loop child clipped: parent + island only (46.896)", () => {
    expect(estFinish(pocket({ ...FALL_CHILD_CLIP }), tool, st, []))
      .toBeCloseTo(46.896, 3);
  });

  test("single-loop parent + child clipped (wall_gap): est 0", () => {
    const est = {
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      island_count: 2,
      islands: [
        island(280, [45, 35, 115, 105], { wall_gap_mm: 5 }),
        island(60, [85, 60, 95, 80], { wall_gap_mm: 5 }),
      ],
      child_outers: PARENT_CHILD_CLIP.child_outers,
    };
    expect(estFinish(pocket(est), tool, st, [])).toBe(0);
  });

  test("single-loop parent clipped (wall_gap), child clean: child only (9.941)", () => {
    const est = {
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      island_count: 1,
      islands: [island(280, [45, 35, 115, 105], { wall_gap_mm: 5 })],
      child_outers: PARENT_CHILD_CLIP.child_outers,
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(9.941, 3);
  });

  test("parent clipped, clean child + island stand (16.245)", () => {
    const est = {
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      island_count: 2,
      islands: [
        island(280, [45, 35, 115, 105], { wall_gap_mm: 5 }),
        island(60, [80, 60, 90, 80], { wall_gap_mm: 10 }),
      ],
      child_outers: PARENT_CHILD_CLIP.child_outers,
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(16.245, 3);
  });

  test("sub-toolR wall_gap subtracts with siblings unknown (46.896)", () => {
    const est = {
      ...FALL_CHILD_CLIP,
      islands: [
        island(280, [35, 35, 105, 105]),
        island(60, [80, 60, 90, 80], { wall_gap_mm: 2 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(46.896, 3);
  });
});

describe("estFinish: absent merged bbox, unprovable prices as today", () => {
  test("no bound record (child island only): priced as today (44.846)", () => {
    // Decision pin: nothing bounds the child inside the
    // layer, so the host stays unprovable.
    const est = {
      ...FALL_CHILD_CLIP, island_count: 1,
      islands: [island(60, [80, 60, 90, 80])],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(44.846, 3);
  });

  test("siblings unknown, bbox proof only: priced as today (65.806)", () => {
    expect(estFinish(pocket({ ...FALL_CHILD_CLIP }), tool, st))
      .toBeCloseTo(65.806, 3);
  });

  test("step edge sharing the child wall guards (65.806)", () => {
    expect(estFinish(pocket({ ...FALL_CHILD_CLIP }), tool, st,
      [sibling([95, 45, 145, 95])])).toBeCloseTo(65.806, 3);
  });

  test("outline profile sibling guards absent merged bbox (65.806)", () => {
    // No merged bbox: no profile can be proven the part
    // outline, so a reaching profile prices as today.
    expect(estFinish(pocket({ ...FALL_CHILD_CLIP }), tool, st,
      [sibling([0, 0, 140, 140], "profile")])).toBeCloseTo(65.806, 3);
  });

  test("inconsistent bound island perim: not a bound, priced as today", () => {
    const est = {
      ...FALL_CHILD_CLIP,
      islands: [island(10, [35, 35, 105, 105]), island(60, [80, 60, 90, 80])],
    };
    expect(estFinish(pocket(est), tool, st, []))
      .toBeCloseTo(estFinish(pocket(est), tool, st), 9);
  });

  test("inconsistent child perim: not a host, priced as today", () => {
    const est = {
      ...FALL_CHILD_CLIP,
      child_outers: [{
        bbox_mm: [45, 45, 95, 95] as Bbox, perimeter_mm: 10,
        shrink: 8, start_mm: [95, 70] as [number, number],
      }],
    };
    expect(estFinish(pocket(est), tool, st, []))
      .toBeCloseTo(estFinish(pocket(est), tool, st), 9);
  });

  test("bogus proving island (perim <= 0) proves nothing", () => {
    const est = {
      ...FALL_CHILD_CLIP,
      islands: [island(280, [35, 35, 105, 105]), island(0, [80, 60, 90, 80])],
    };
    expect(estFinish(pocket(est), tool, st, []))
      .toBeCloseTo(estFinish(pocket(est), tool, st), 9);
  });
});

describe("estFinish: absent merged bbox, per-child hosts", () => {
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

  test("bound-sized second child prices, valid child subtracts (41.208)", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      child_outers: [
        ...PARENT_CHILD_CLIP.child_outers,
        {
          bbox_mm: [20, 20, 120, 120] as Bbox, perimeter_mm: 400,
          shrink: 8, start_mm: [120, 70] as [number, number],
        },
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(41.208, 3);
  });

  test("outside-bound second child prices, valid child subtracts (27.878)", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      child_outers: [
        ...PARENT_CHILD_CLIP.child_outers,
        {
          bbox_mm: [160, 45, 210, 95] as Bbox, perimeter_mm: 200,
          shrink: 8, start_mm: [210, 70] as [number, number],
        },
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(27.878, 3);
  });

  test("competitor reaching outside the bound cannot steal the island (58.170)", () => {
    // Competitor [75,50,125,90] is smaller than the valid
    // child and contains its island, but reaches outside the
    // bounding island: not a host. Base: 77.079.
    const est = {
      ...FALL_CHILD_CLIP,
      child_outers: [
        ...FALL_CHILD_CLIP.child_outers,
        {
          bbox_mm: [75, 50, 125, 90] as Bbox, perimeter_mm: 180,
          shrink: 8, start_mm: [125, 70] as [number, number],
        },
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(58.170, 3);
  });
});

// Generator-level hostile (§0 first-hand): the rects fly the
// nominals above regardless of the est's merged bbox; the
// absent-bbox est must price what flies.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426loopislandabsentbbox");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function flyFinish(name: string, loops: Bbox[], est: object) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  const rect = (layer: string, b: Bbox) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const ents = loops.map((b) => rect("POCKET_D8.00", b)).join("");
  const layers = [pocket(est as PlanInputLayer["est"])];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8.0,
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
    estS: estFinish(layers[0]!, tool, st, []),
  };
}

describe("generator hostile: absent-bbox est prices what flies", () => {
  test("parent + child clipped: flies 11 + 2 skips, est clean loop", () => {
    const { moves, skipped, estS } = flyFinish("p1",
      [[20, 20, 120, 120], [45, 35, 115, 105], [60, 50, 100, 90],
       [85, 60, 95, 80], [160, 20, 220, 80]],
      { ...PARENT_CHILD_CLIP });
    expect(moves).toBe(11);
    expect(skipped).toEqual([
      "finish_clipped_by_island", "finish_clipped_by_island",
    ]);
    expect(estS).toBeCloseTo(15.272, 3);
  });

  test("single-loop child clipped: flies 30 + skip, est parent + island", () => {
    const { moves, skipped, estS } = flyFinish("fall",
      [[20, 20, 120, 120], [35, 35, 105, 105], [45, 45, 95, 95],
       [80, 60, 90, 80]],
      { ...FALL_CHILD_CLIP });
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(46.896, 3);
  });

  test("clean child: flies 41 + 1 skip, est includes child island", () => {
    const est = {
      ...PARENT_CHILD_CLIP,
      islands: [
        island(280, [45, 35, 115, 105], { loop_index: 0, wall_gap_mm: 5 }),
        island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 10 }),
      ],
    };
    const { moves, skipped, estS } = flyFinish("clean",
      [[20, 20, 120, 120], [45, 35, 115, 105], [60, 50, 100, 90],
       [80, 60, 90, 80], [160, 20, 220, 80]],
      est);
    expect(moves).toBe(41);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(31.516, 3);
  });
});
