// estFinish: own deeper layer merged with another pocket at
// the same depth (childdeeperguard §4.1,
// v426deepermergedguard).
//
// v426childdeeperguard exempts a single-loop deeper sibling
// that is the host loop's own deeper layer by stored-field
// identity. When that deeper pocket merges with another
// pocket at the same depth, the sibling is multi-loop: its
// bbox/perimeter/shrink are the union/sums, identity fails,
// and the step-edge guard prices the phantom (child clipped
// + merged own/disjoint deeper: generator 30 moves + clip
// skip, flown 46.896, base est 65.806, phantom 18.910 —
// battery §0 probe). The adjacent-loop merged form also
// flies clipped in the generator (touching loops group as
// outer/island), but a classifier union outline is a single
// loop, so the estimator keeps guarding any other ring its
// bbox geometry cannot prove non-rescuing.
//
// Model: per-loop sibling identity. A merged pocket sibling
// is exempt only when its loop_rings are complete and
// consistent (pocketLoopRings: length == loop_count > 1,
// perim/shrink sums), every ring carries a bbox, the ring
// bboxes union to the sibling bbox, exactly one ring is the
// host loop by identity (bbox equal, perim/shrink match),
// every other ring is non-rescuing under the same bbox
// geometry the guard applies to a whole sibling, and every
// island/child sub-loop bbox lies inside a ring bbox. Ring
// bbox is emitted only on island-carrying loops today, so a
// merged sibling whose other loop carries no island (no ring
// bbox) still guards — safe over-price, filed residual.
// Single-loop own-deeper behaviour is byte-identical.
//
// Run: bun test lib/pipeline/est_finish_deeper_merged_guard.test.ts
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
function island(perim: number, bbox: B, extra: object = {}) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est,
  };
}

// childclipprice rects: gap 5 clips the child (flown
// 46.896), gap 10 flies all four contours (65.806).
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

const ring = (perim: number, shrink: number, bbox?: B) => ({
  perim_mm: perim, shrink, notches: [], collapse_mm: 30,
  ...(bbox ? { bbox_mm: bbox } : {}),
});

// The child's own deeper loop [45,45,95,95] merged with one
// other 50x50 pocket at the same depth. Both loops carry an
// island, so both ring bboxes are classifier-shaped.
function merged(other: B, opts: {
  op?: "pocket" | "profile";
  perim?: number; shrink?: number; loop_count?: number;
  rings?: ReturnType<typeof ring>[];
  bbox?: B;
  islands?: ReturnType<typeof island>[];
} = {}): PlanInputLayer {
  const own: B = [45, 45, 95, 95];
  const union: B = [
    Math.min(own[0], other[0]), Math.min(own[1], other[1]),
    Math.max(own[2], other[2]), Math.max(own[3], other[3]),
  ];
  return {
    layer: "POCKET_D12.00", operation: opts.op ?? "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4,
    est: {
      bbox_mm: opts.bbox ?? union,
      perimeter_mm: opts.perim ?? 400,
      loop_count: opts.loop_count ?? 2,
      shrink: opts.shrink ?? 16,
      loop_rings: opts.rings ?? [ring(200, 8, own), ring(200, 8, other)],
      island_count: 2,
      islands: opts.islands ?? [
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
        island(80, [other[0] + 15, 60, other[0] + 35, 80], { loop_index: 1 }),
      ],
    },
  };
}
const DISJOINT: B = [200, 45, 250, 95];

describe("estFinish: merged own deeper, other loop proven disjoint", () => {
  test("merged disjoint: subtraction stands", () => {
    // Base: 65.806 (phantom 18.910); generator flies 30 (§0).
    expect(estFinish(pocket(childGap(5)), tool, st, [merged(DISJOINT)]))
      .toBeCloseTo(46.896, 3);
  });

  test("merged other touching proving side far in y: subtraction stands", () => {
    // Other ring bbox shares the x=95 plane but its y range
    // misses the loop and the island — non-rescuing under
    // the guard's own side-overlap + reach geometry.
    const sib = merged([95, 200, 145, 250], {
      islands: [
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
        island(80, [110, 215, 130, 235], { loop_index: 1 }),
      ],
    });
    expect(estFinish(pocket(childGap(5)), tool, st, [sib]))
      .toBeCloseTo(46.896, 3);
  });

  test("merged disjoint + separate adjacent sibling: guard stands", () => {
    const adjacent: PlanInputLayer = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: -4,
      est: { bbox_mm: [95, 45, 145, 95], perimeter_mm: 200, loop_count: 1, shrink: 8 },
    };
    expect(estFinish(pocket(childGap(5)), tool, st, [merged(DISJOINT), adjacent]))
      .toBeCloseTo(65.806, 3);
  });

  test("clean child gap 10 + merged disjoint: full price, no leak", () => {
    expect(estFinish(pocket(childGap(10)), tool, st, [merged(DISJOINT)]))
      .toBeCloseTo(65.806, 3);
  });

  test("cross-shift: stored JSON round-trip + record reuse, same price", () => {
    // State carried across runs: the sibling/host records as
    // a stored job reloads them, and the same sibling object
    // read twice (estFinish must not mutate it).
    const sib = merged(DISJOINT);
    const host = pocket(childGap(5));
    const reloaded = JSON.parse(JSON.stringify({ host, sib })) as {
      host: PlanInputLayer; sib: PlanInputLayer;
    };
    expect(estFinish(reloaded.host, tool, st, [reloaded.sib]))
      .toBeCloseTo(46.896, 3);
    expect(estFinish(host, tool, st, [sib])).toBeCloseTo(46.896, 3);
    expect(estFinish(host, tool, st, [sib])).toBeCloseTo(46.896, 3);
  });
});

describe("estFinish: merged own deeper on the other host forms", () => {
  test("single-loop clipped + merged own deeper: est 0", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120],
      island_count: 1,
      islands: [island(280, [45, 35, 115, 105])],
    });
    const sib: PlanInputLayer = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: -4,
      est: {
        bbox_mm: [20, 20, 320, 120], perimeter_mm: 640, loop_count: 2, shrink: 16,
        loop_rings: [ring(400, 8, [20, 20, 120, 120]), ring(240, 8, [260, 20, 320, 80])],
      },
    };
    expect(estFinish(L, tool, st, [sib])).toBe(0);
  });

  test("attributed ring clipped + merged own deeper: clean loop only", () => {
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
    const sib: PlanInputLayer = {
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: {
        bbox_mm: [20, 20, 330, 80], perimeter_mm: 480, loop_count: 2, shrink: 16,
        loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(240, 8, [270, 20, 330, 80])],
      },
    };
    expect(estFinish(L, tool, st, [sib])).toBeCloseTo(12.118, 3);
  });
});

describe("estFinish: identity-incomplete merged siblings still guard", () => {
  const L = () => pocket(childGap(5));
  const guard = (sib: PlanInputLayer) =>
    expect(estFinish(L(), tool, st, [sib])).toBeCloseTo(65.806, 3);

  test("other ring adjacent sharing the wall: priced as today", () => {
    guard(merged([95, 45, 145, 95]));
  });

  test("other ring within a diameter of the island (gap 1 east): priced as today", () => {
    // Ring bbox reaches island bbox + dia — the guard's
    // reaching over-approx (annular/notch class) stands.
    guard(merged([96, 45, 146, 95]));
  });

  test("other ring without bbox (islandless loop form): priced as today", () => {
    guard(merged(DISJOINT, {
      rings: [ring(200, 8, [45, 45, 95, 95]), ring(200, 8)],
    }));
  });

  test("own ring without bbox: priced as today", () => {
    guard(merged(DISJOINT, {
      rings: [ring(200, 8), ring(200, 8, DISJOINT)],
    }));
  });

  test("no loop_rings: priced as today", () => {
    const sib = merged(DISJOINT);
    delete sib.est.loop_rings;
    guard(sib);
  });

  test("profile sibling with merged identity: priced as today", () => {
    guard(merged(DISJOINT, { op: "profile" }));
  });

  test("perimeter / shrink sum mismatch: priced as today", () => {
    guard(merged(DISJOINT, { perim: 401 }));
    guard(merged(DISJOINT, { shrink: 15 }));
  });

  test("loop_count mismatch: priced as today", () => {
    guard(merged(DISJOINT, { loop_count: 3 }));
  });

  test("duplicate own rings: priced as today", () => {
    guard(merged([45, 45, 95, 95]));
  });

  test("sibling bbox wider than ring union: priced as today", () => {
    guard(merged(DISJOINT, { bbox: [45, 45, 300, 95] }));
  });

  test("island bbox escaping every ring: priced as today", () => {
    guard(merged(DISJOINT, {
      islands: [
        island(60, [80, 60, 90, 80], { loop_index: 0 }),
        island(80, [95, 60, 115, 80], { loop_index: 1 }),
      ],
    }));
  });

  test("hostile ring values (NaN bbox / huge perim): priced as today", () => {
    guard(merged(DISJOINT, {
      rings: [ring(200, 8, [45, 45, 95, 95]),
        ring(200, 8, [NaN, 45, 250, 95] as unknown as B)],
    }));
    guard(merged(DISJOINT, {
      rings: [ring(200, 8, [45, 45, 95, 95]), ring(1e9, 8, DISJOINT)],
    }));
    guard(merged(DISJOINT, {
      rings: [ring(200, 8, [45, 45, 95, 95]), ring(200, -8, DISJOINT)],
      shrink: 0,
    }));
  });

  test("host shrink absent: priced as today", () => {
    const host = pocket(childGap(5));
    delete (host.est.child_outers![0] as { shrink?: number }).shrink;
    expect(estFinish(host, tool, st, [merged(DISJOINT)]))
      .toBeCloseTo(66.169, 3);
  });

  test("attributed ring without bbox + merged own: priced as today", () => {
    const host: PlanInputLayer = {
      layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: {
        perimeter_mm: 428.496, depth_mm: 4, loop_count: 2, shrink: 14.283,
        bbox_mm: [20, 20, 250, 80],
        loop_rings: [ring(240, 8), ring(188.496, 6.283, [190, 20, 250, 80])],
        island_count: 1,
        islands: [{
          perim_mm: 80, bbox_mm: [55, 40, 75, 60],
          start_mm: [75, 50], outward_mm: [1, 0], loop_index: 0, wall_gap_mm: 5,
        }],
      },
    };
    const sib: PlanInputLayer = {
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: {
        bbox_mm: [20, 20, 330, 80], perimeter_mm: 480, loop_count: 2, shrink: 16,
        loop_rings: [ring(240, 8, [20, 20, 80, 80]), ring(240, 8, [270, 20, 330, 80])],
      },
    };
    expect(estFinish(host, tool, st, [sib])).toBeCloseTo(34.852, 3);
  });
});

// Generator-level hostile (§0 first-hand): merged disjoint
// flies 30 + clip skip and must subtract; merged adjacent
// also flies 30 (touching loops group outer/island) but the
// estimator guard stands — a classifier union is one loop,
// and the other ring's bbox cannot prove non-rescue.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426deepermergedguard-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function flyFinish(name: string, other: B) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  const rect = (layer: string, b: B) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  let ents = ([[20, 20, 120, 120], [35, 35, 105, 105],
    [45, 45, 95, 95], [80, 60, 90, 80]] as B[])
    .map((b) => rect("POCKET_D8.00", b)).join("");
  ents += rect("POCKET_D12.00", [45, 45, 95, 95]);
  ents += rect("POCKET_D12.00", [80, 60, 90, 80]);
  ents += rect("POCKET_D12.00", other);
  ents += rect("POCKET_D12.00", [other[0] + 15, 60, other[0] + 35, 80]);
  const layers: PlanInputLayer[] = [pocket(childGap(5)), merged(other)];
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

describe("generator hostile: merged deeper", () => {
  test("merged disjoint: flies 30 + clip skip, est parent+island", () => {
    const { moves, skipped, estS } = flyFinish("merged-disjoint", DISJOINT);
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(46.896, 3);
  });

  test("merged adjacent: flies 30 + clip skip, est guard stands", () => {
    const { moves, skipped, estS } = flyFinish("merged-adjacent", [95, 45, 145, 95]);
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(65.806, 3);
  });
});
