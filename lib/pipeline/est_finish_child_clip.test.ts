// estFinish prices a child loop the generator clips away
// (childouterprice §4.1, v426childclipprice).
//
// v426finishclipprice taught estFinish the clipped-loop zero
// for a single loop with no child_outers, and
// v426childouterprice priced the child contour per record —
// but the two never composed: with child_outers present the
// clip guard disengages entirely, so a child loop whose
// outermost finish ring is clipped by ITS island (the
// generator skips that loop AND its islands,
// finish_clipped_by_island) still prices child + island
// contours, and a clipped parent loop still prices parent +
// island contours beside the flown child. Planner guards
// (finishVariant min_width / wall_gap, bull-nose fit) keep
// live plans out of the clip; stored/hand plans reach it.
//
// Measured §0 (battery_v426childclipprice_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426childclipprice/probe.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, stored/hand plan,
// sharp rects outer 100 / island 70 / child 50 / island2
// 10x20): island2 gap 5 to the child wall — generator flies
// outer + island contours only (30 moves, skipped
// finish_clipped_by_island on the child loop), flown nominal
// 46.896 s; base est 65.806, the clean-gap price — phantom
// 18.910 (child + island2). Boundary exact: gap 6.30
// clipped (30 moves), gap 6.34 flown (60 moves). Parent
// clipped (island gap 5), child clean: generator flies the
// child contour only (11 moves, nominal 9.941); base est
// 56.838. A deeper pocket sharing the child's island-side
// wall rescues the child ring via the F13 step overcut
// (64 moves, no skip) — the subtraction needs the same
// sibling step-edge guard as the parent zero; the child's
// own deeper layer (same outline) does not rescue (30 moves,
// still clipped).
//
// Model: single-loop pocket, known siblings, valid layer
// bbox, every child bbox valid inside it. Islands attribute
// to the smallest loop bbox containing them (parent or a
// child — the containing island of a child is bigger than
// the child, so it attributes to the parent; an island
// inside the child attributes to the child). A loop whose
// attributed island's bbox side gap proves the clip
// (gap < dia - 0.01, the finishclipprice proof) and whose
// proving side no qualifying sibling can step-overcut
// prices nothing — neither its wall contour nor its
// islands; the remaining loops price as today, entered
// count included. Everything unprovable prices as today.
//
// Run: bun test lib/pipeline/est_finish_child_clip.test.ts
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

// Rects outer 100 / island 70 / child 50 / island2 10x20 with
// island2's right gap to the child wall variable. Contours:
// outer 374.600, island 299.949, child 174.600, island2
// 79.949 — clean price 65.806, child-clipped 46.896 (§0).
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

describe("estFinish: clipped child loop prices nothing", () => {
  test("child island gap 5 < dia: parent + island only", () => {
    // Base: 65.806 (child + island2 phantom 18.910).
    expect(estFinish(pocket(childGap(5)), tool, st, [])).toBeCloseTo(46.896, 3);
  });

  test("control gap 10: full four-contour price, no clip leak", () => {
    expect(estFinish(pocket(childGap(10)), tool, st, [])).toBeCloseTo(65.806, 3);
  });

  test("boundary: gap 6.30 clipped, gap 6.34 flown at full price", () => {
    // Generator threshold dia - 0.01 = 6.34 (§0: 6.34 moves
    // 60, 6.30 moves 30).
    expect(estFinish(pocket(childGap(6.3)), tool, st, [])).toBeCloseTo(46.896, 3);
    expect(estFinish(pocket(childGap(6.34)), tool, st, [])).toBeCloseTo(65.806, 3);
  });

  test("parent clipped, child clean: child contour only", () => {
    // Island gap 5 to the parent wall; generator flies the
    // child only (11 moves, nominal 9.941). Base: 56.838.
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
    expect(estFinish(L, tool, st, [])).toBeCloseTo(9.941, 3);
  });

  test("both loops clipped: est 0, no approach terms", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120],
      island_count: 2,
      islands: [
        island(280, [45, 35, 115, 105]),
        island(60, [85, 60, 95, 80]),
      ],
      child_outers: [{
        bbox_mm: [60, 50, 100, 90] as B,
        perimeter_mm: 160, shrink: 8, start_mm: [100, 70] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("siblings unknown (absent): priced as today, never assumed none", () => {
    expect(estFinish(pocket(childGap(5)), tool, st)).toBeCloseTo(65.806, 3);
  });

  test("smaller tool fits the child gap: priced, not clipped", () => {
    const small = makeEndmill(3.175, st);
    expect(estFinish(pocket(childGap(5)), small, st, []))
      .toBeCloseTo(estFinish(pocket(childGap(10)), small, st, []), 9);
  });

  test("invalid child bbox: attribution unprovable, priced as today", () => {
    const est = childGap(5);
    est.child_outers[0]!.bbox_mm = [95, 45, 45, 95];
    expect(estFinish(pocket(est), tool, st, []))
      .toBeCloseTo(estFinish(pocket(est), tool, st), 9);
  });

  test("multi-loop merged layer: clipped child subtracts (childmultiloop)", () => {
    // Was priced-as-today (childclipprice §4.2 residual);
    // v426childmultiloop extends child attribution to merged
    // layers — the clipped child + island2 subtract, the
    // merged parent contour prices as today. Measured
    // 47.865 vs siblings-unknown 66.774 (phantom 18.909);
    // geometrically consistent form + generator hostile in
    // est_finish_child_multiloop.test.ts.
    const est = { ...childGap(5), loop_count: 2 };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(47.865, 3);
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(66.774, 3);
  });
});

// Step-edge guard: a deeper pocket sharing the child's
// island-side (right) wall rescues the child ring (§0: 64
// moves) — subtraction must not fire. A deeper pocket
// elsewhere leaves the subtraction standing.
function sibling(bbox: B): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

describe("estFinish: step edge on the child proving side guards", () => {
  test("deeper pocket sharing the child wall: priced as today", () => {
    const L = pocket(childGap(5));
    expect(estFinish(L, tool, st, [sibling([95, 45, 145, 95])]))
      .toBeCloseTo(65.806, 3);
  });

  test("deeper pocket disjoint: subtraction stands", () => {
    const L = pocket(childGap(5));
    expect(estFinish(L, tool, st, [sibling([200, 20, 260, 80])]))
      .toBeCloseTo(46.896, 3);
  });
});

// Generator-level hostile (§0 first-hand): the child-clip
// rects fly 30 moves with finish_clipped_by_island; a deeper
// pocket sharing the child's right wall flies 64 and must
// price in full.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childclipprice-fix");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function flyFinish(neighbour: "none" | "deeper-right") {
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
  if (neighbour === "deeper-right") {
    ents += rect("POCKET_D12.00", [95, 45, 145, 95]);
    layers.push(sibling([95, 45, 145, 95]));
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

describe("generator hostile: clipped child loop flies nothing", () => {
  test("control, no neighbour: flies 30 + clip skip, est parent+island", () => {
    const { moves, skipped, estS } = flyFinish("none");
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(46.896, 3);
  });

  test("deeper pocket sharing the child wall: flies 64, est priced", () => {
    const { moves, skipped, estS } = flyFinish("deeper-right");
    expect(moves).toBe(64);
    expect(skipped).toEqual([]);
    expect(estS).toBeCloseTo(65.806, 3);
  });
});

// Per-child attribution (childclipprice §4.4, v426childattrib):
// an invalid / outside / layer-sized child bbox used to
// disengage attribution for the WHOLE entry, so a second,
// valid child provably clipped by its island still priced
// child + island (phantom 18.910 on the rects above), and a
// clipped parent beside an invalid child priced in full too.
// Attribution is per child: valid hosts prove clips as above,
// invalid children are absent from the host list and price
// exactly as today in the fallthrough. Measured §0
// (battery_v426childattrib_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426childattrib/probe.ts): targets
// are the same est with the clipped child + island2 removed,
// measured on base f9d3b6e.
describe("estFinish: invalid child bbox does not shield a valid clip", () => {
  const validClipped = {
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  };
  const mixed = (extra: object, extraFirst = false) => pocket({
    perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
    bbox_mm: [20, 20, 120, 120] as B,
    island_count: 2,
    islands: [
      island(280, [35, 35, 105, 105]),
      island(60, [80, 60, 90, 80]),
    ],
    child_outers: (extraFirst ? [extra, validClipped] : [validClipped, extra]) as never,
  });
  const invalid = {
    bbox_mm: [95, 45, 45, 95] as B,
    perimeter_mm: 160, shrink: 8, start_mm: [95, 70] as [number, number],
  };

  test("invalid second child: valid clip subtracts, invalid prices", () => {
    // Base: 75.747 (today price); target parent + island +
    // invalid child 56.838.
    expect(estFinish(mixed(invalid), tool, st, [])).toBeCloseTo(56.838, 3);
  });

  test("invalid first child: index mapping subtracts the valid one", () => {
    expect(estFinish(mixed(invalid, true), tool, st, [])).toBeCloseTo(56.838, 3);
  });

  test("NaN child bbox: same per-child subtraction", () => {
    const nan = { ...invalid, bbox_mm: [NaN, 45, 95, 95] as B };
    expect(estFinish(mixed(nan), tool, st, [])).toBeCloseTo(56.838, 3);
  });

  test("outside child bbox: valid clip subtracts, outside prices", () => {
    // Base: 78.412; target 59.502.
    const outside = {
      bbox_mm: [100, 45, 150, 95] as B,
      perimeter_mm: 200, shrink: 8, start_mm: [150, 70] as [number, number],
    };
    expect(estFinish(mixed(outside), tool, st, [])).toBeCloseTo(59.502, 3);
  });

  test("layer-sized child bbox: valid clip subtracts, layer-sized prices", () => {
    // Base: 91.742; target 72.833. The layer-sized record
    // contains both islands — excluded from hosts, island2
    // still attributes to the valid child, island to parent.
    const layerSized = {
      bbox_mm: [20, 20, 120, 120] as B,
      perimeter_mm: 400, shrink: 8, start_mm: [120, 70] as [number, number],
    };
    expect(estFinish(mixed(layerSized), tool, st, [])).toBeCloseTo(72.833, 3);
  });

  test("outside host-competitor containing island2 does not steal it", () => {
    // Bbox [75,50,125,90] is smaller than the valid child and
    // contains island2, but reaches outside the layer: not a
    // host. Island2 attributes to the valid child (gap 5).
    // Base: 77.079; target 58.170.
    const competitor = {
      bbox_mm: [75, 50, 125, 90] as B,
      perimeter_mm: 180, shrink: 8, start_mm: [125, 70] as [number, number],
    };
    expect(estFinish(mixed(competitor), tool, st, [])).toBeCloseTo(58.170, 3);
  });

  test("parent clipped beside an invalid child: invalid child only", () => {
    // Base: 56.838 (today price); child-only 9.941.
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120],
      island_count: 1,
      islands: [island(280, [45, 35, 115, 105])],
      child_outers: [{
        bbox_mm: [100, 50, 60, 90] as B,
        perimeter_mm: 160, shrink: 8, start_mm: [100, 70] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(9.941, 3);
  });

  test("parent + valid child clipped beside invalid: invalid only, not zero", () => {
    // Base: 73.082; entered 1 (the invalid child), so the
    // entered===0 zero must not fire. Target 9.941.
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120],
      island_count: 2,
      islands: [
        island(280, [45, 35, 115, 105]),
        island(60, [85, 60, 95, 80]),
      ],
      child_outers: [
        {
          bbox_mm: [60, 50, 100, 90] as B,
          perimeter_mm: 160, shrink: 8, start_mm: [100, 70] as [number, number],
        },
        invalid,
      ],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(9.941, 3);
  });

  test("step edge on the valid child wall still guards beside invalid", () => {
    // Deeper pocket sharing the valid child's right wall
    // rescues its ring: full today price, invalid included.
    expect(estFinish(mixed(invalid), tool, st, [sibling([95, 45, 145, 95])]))
      .toBeCloseTo(75.747, 3);
  });

  test("siblings unknown beside invalid: priced as today", () => {
    expect(estFinish(mixed(invalid), tool, st)).toBeCloseTo(75.747, 3);
    expect(estFinish(mixed(invalid), tool, st, []))
      .not.toBeCloseTo(estFinish(mixed(invalid), tool, st), 3);
  });
});

// Hairline island in the child-loop form (wallgapsubr §4.1,
// v426hairlinisland): the child-loop bbox proof has the same
// non-monotone low end — a hairline island (gap + thickness
// < 0.01, recorded wall_gap_mm <= 0.01) escapes the uniform
// ring, so its loop flies and must price. Measured §0 on base
// a0f3ee6 (EM6.35 depth 8): parent hairline gap 0.004 est
// 9.941 (child only, false clip), full price 54.172; child
// hairline gap 0.004 est 46.896, full price 64.477.
describe("estFinish: hairline island loop prices in child form", () => {
  test("parent hairline gap 0.004: parent + child price", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120] as B,
      island_count: 1,
      islands: [{ ...island(240.002, [119.995, 35, 119.996, 105]), wall_gap_mm: 0.004 }],
      child_outers: [{
        bbox_mm: [60, 50, 100, 90] as B,
        perimeter_mm: 160, shrink: 8, start_mm: [100, 70] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(54.172, 3);
  });

  test("child hairline gap 0.004: all contours price", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120] as B,
      island_count: 2,
      islands: [
        island(280, [35, 35, 105, 105]),
        { ...island(40.002, [94.995, 60, 94.996, 80]), wall_gap_mm: 0.004 },
      ],
      child_outers: [{
        bbox_mm: [45, 45, 95, 95] as B,
        perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(64.477, 3);
  });
});

// Census/decision pins (v426invalidchildperchild): the
// childclipprice §4.4 / childreentrant §4.4 gap this slice
// was briefed on is already closed on base 919b377 —
// v426childattrib (ca9849d, in the 21-slice stack) made
// attribution per-child, pinned above. Census: the five
// bench stored jobs carry 0 child_outers across 61 layers,
// so production delta is zero; no new production code.
// The pins below close the hostile forms childattrib did
// not pin, measured first-hand on this base (probe
// ~/workspace/tmp-scratch/v426invalidchildperchild/probe.ts):
// absent/null/short/string/zero-width/zero-height/Infinity
// child bboxes beside the valid clipped child all price
// 56.838 (valid clip subtracts, bogus child prices as
// today); a bogus-perimeter invalid child prices nothing
// and the valid clip still subtracts (46.896); the
// reentrant wall_gap proof composes per-child (56.838
// beside an invalid child, control without wall_gap
// 65.806); all-invalid clean geometry is byte-identical
// to the unknown-siblings price (75.747); the loop_rings
// form prices an invalid-bbox child beside a clipped
// parent (9.941, bbox never read there).
describe("estFinish: bogus child records disengage per-child (decision pin)", () => {
  const validClipped = {
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  };
  const mixed = (extra: object, islands = [
    island(280, [35, 35, 105, 105]),
    island(60, [80, 60, 90, 80]),
  ]) => pocket({
    perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
    bbox_mm: [20, 20, 120, 120] as B,
    island_count: islands.length,
    islands,
    child_outers: [validClipped, extra] as never,
  });
  const bogus160 = (bbox_mm: unknown) => ({
    bbox_mm, perimeter_mm: 160, shrink: 8,
    start_mm: [95, 70] as [number, number],
  });

  test.each([
    ["absent bbox", { perimeter_mm: 160, shrink: 8, start_mm: [95, 70] }],
    ["null bbox", bogus160(null)],
    ["short bbox", bogus160([45, 45, 95])],
    ["string bbox", bogus160("bogus")],
    ["zero-width bbox", bogus160([70, 45, 70, 95])],
    ["zero-height bbox", bogus160([45, 70, 95, 70])],
    ["Infinity bbox", bogus160([45, 45, Infinity, 95])],
  ])("%s beside valid clip: subtracts, bogus child prices", (_n, extra) => {
    expect(estFinish(mixed(extra as object), tool, st, [])).toBeCloseTo(56.838, 3);
    expect(estFinish(mixed(extra as object), tool, st)).toBeCloseTo(75.747, 3);
  });

  test.each([NaN, -160, 0])(
    "invalid child perimeter %s: prices nothing, valid clip subtracts",
    (perimeter_mm) => {
      const extra = { bbox_mm: [95, 45, 45, 95] as B, perimeter_mm, shrink: 8, start_mm: [95, 70] as [number, number] };
      expect(estFinish(mixed(extra), tool, st, [])).toBeCloseTo(46.896, 3);
    },
  );

  test("reentrant wall_gap proof beside invalid child: per-child", () => {
    // Island2 bbox gaps to the child wall are wide (15/15);
    // only wall_gap_mm 6 proves the clip (childreentrant).
    const isl = (wallGap?: number) => [
      island(280, [35, 35, 105, 105]),
      { ...island(60, [70, 60, 80, 80]), ...(wallGap === undefined ? {} : { wall_gap_mm: wallGap }) },
    ];
    const invalid = bogus160([95, 45, 45, 95]);
    expect(estFinish(mixed(invalid, isl(6)), tool, st, [])).toBeCloseTo(56.838, 3);
    // Control: no wall_gap, no proof, full price.
    expect(estFinish(mixed(invalid, isl()), tool, st, [])).toBeCloseTo(75.747, 3);
  });

  test("all children invalid, clean gaps: identical to unknown-siblings", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120] as B,
      island_count: 2,
      islands: [island(280, [35, 35, 105, 105]), island(60, [75, 60, 85, 80])],
      child_outers: [
        { bbox_mm: [95, 45, 45, 95] as B, perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number] },
        { bbox_mm: null, perimeter_mm: 160, shrink: 8, start_mm: [95, 70] as [number, number] },
      ] as never,
    });
    expect(estFinish(L, tool, st, [])).toBe(estFinish(L, tool, st));
    expect(estFinish(L, tool, st, [])).toBeCloseTo(75.747, 3);
  });

  test("loop_rings form: invalid child bbox beside clipped parent prices", () => {
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120] as B,
      island_count: 1,
      islands: [{ ...island(280, [45, 35, 115, 105]), loop_index: 0 }],
      loop_rings: [{ perim_mm: 400, shrink: 8, bbox_mm: [20, 20, 120, 120] as B }],
      child_outers: [{
        bbox_mm: [100, 50, 60, 90] as B,
        perimeter_mm: 160, shrink: 8, start_mm: [100, 70] as [number, number],
      }],
    } as never);
    expect(estFinish(L, tool, st, [])).toBeCloseTo(9.941, 3);
  });
});
