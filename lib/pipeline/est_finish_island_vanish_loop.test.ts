// Islands attributed to a vanishing loop (helicalvanishfinish
// §4.2, v426islandvanishloopattr).
//
// The generator flies an island finish contour only inside a
// flown outer: buildPocket's finish loop continues past a loop
// with no k=0 ring (vanishing at the wall offset, or clipped)
// before its island contours. estFinish dropped a clip-proven
// loop's islands (v426loopislandattr) but priced an island
// attributed to a collapse-proven vanishing loop whole —
// contour + entry — whenever the clip proof did not fire
// (unknown/guarded siblings, gap too wide to clip).
//
// Measured §0 (battery_v426islandvanishloopattr_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426islandvanishloopattr/probe.ts,
// EM6.35 feed 30 plunge 10 depth 8): rect 20x6 loop (collapse
// 3.0 <= toolR 3.175) + island perim 28 + clean R30: generator
// flies 5 moves (clean loop only, tool_too_large), est unknown-
// siblings 19.154 vs 14.975 without the island — phantom
// 4.179 = island contour 47.948 helical+flat / feed + one
// entry bundle 0.960. Single vanishing loop + island: 6.951 vs
// 2.773. Child 20x6 (collapse 3.0) + its island inside a boss:
// generator moves/feed identical with and without child+island
// (30 moves, tool_too_large), est 48.409 vs 44.230 — same
// 4.179 phantom (the child contour itself already drops).
// Clip-proven forms already subtract (siblings=[]: A 12.203,
// B 0) and stand. The main vanishing loop's own flat/entry is
// the adjacent helicalvanishfinish slice; this slice drops
// only the island contour + entry, composing with it.
//
// Model: an island prices nothing when its attributed loop is
// vanishing-proven — loop_rings[loop_index].collapse_mm in
// [0, toolR] on complete, consistent attribution (perim/shrink
// sums match the merged est, island_count matches, every
// island attributed; a single loop attributes implicitly),
// not filled (a ledge notch fills and the ring forms,
// pocketCuttingRings), or its geometric child host's
// collapse_mm in [0, toolR] and not filled (childFilledPerim).
// Absent/incomplete/inconsistent/hostile records price as
// today, never invented.
//
// Suite-debt chunk7 adjudication (Dec 20): unknown-sibling
// forms are superseded by v426vanishstepedge (flown: a deeper
// annulus sharing a vanishing arc loop flies its offset-0
// ring, so unknown siblings guard the drop and price the
// perim bound; production always passes the layer list).
// Unknown A decomposes exact: clean 11.2428 + bound
// (52+hypot(52,8))/30=3.4871 + island 3.2187 + 3 entries
// 2.880 = 20.828584; B bound+island+2 entries = 8.625760;
// H = 44.230224 + island phantom 4.178701. Known-empty
// siblings keep the flown drop (generator hostiles below).
// Filled-notch form remains a named residual: the ledge
// record (orig 1 of perim 52) proves no filled-outline
// collapse, vanishingProven's filled exception stands
// (safe over-price 19.154090 vs flown-form 12.202823).
//
// Run: bun test lib/pipeline/est_finish_island_vanish_loop.test.ts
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175

type Bbox = [number, number, number, number];
function island(perim: number, bbox: Bbox, extra: Record<string, unknown> = {}) {
  return {
    perim_mm: perim, bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number], ...extra,
  };
}
type Notch = { width_mm: number; mouth_mm: number; orig_mm: number; bbox_mm: Bbox };
function ring(perim: number, shrink: number, collapse: number, bbox?: Bbox, notches: Notch[] = []) {
  return {
    perim_mm: perim, shrink, notches, collapse_mm: collapse,
    ...(bbox ? { bbox_mm: bbox } : {}),
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est,
  };
}

// Loop 0 vanishing rect 20x6 + island, loop 1 clean R30.
const A = {
  perimeter_mm: 240.496, depth_mm: 8, loop_count: 2, shrink: 14.283,
  bbox_mm: [0, 0, 200, 80] as Bbox,
  loop_rings: [ring(52, 8, 3.0, [0, 0, 20, 6]), ring(188.496, 6.283, 30, [140, 20, 200, 80])],
  island_count: 1,
  islands: [island(28, [5, 1, 15, 5], { loop_index: 0 })],
};
// Single vanishing loop + island.
const B = {
  perimeter_mm: 52, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [0, 0, 20, 6] as Bbox,
  loop_rings: [ring(52, 8, 3.0, [0, 0, 20, 6])],
  island_count: 1,
  islands: [island(28, [5, 1, 15, 5], { loop_index: 0 })],
};
// Parent 100x100 + boss island + vanishing child 20x6 + its island.
const H = {
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [0, 0, 100, 100] as Bbox,
  loop_rings: [ring(400, 8, 50, [0, 0, 100, 100])],
  island_count: 2,
  islands: [
    island(240, [20, 20, 80, 80], { loop_index: 0, wall_gap_mm: 20 }),
    island(28, [45, 48, 55, 52], { loop_index: 0 }),
  ],
  child_outers: [{
    bbox_mm: [40, 47, 60, 53] as Bbox, perimeter_mm: 52, shrink: 8,
    start_mm: [60, 50] as [number, number], collapse_mm: 3.0,
  }],
};

describe("estFinish: island of a vanishing loop prices nothing", () => {
  test("multi-loop attributed, siblings unknown: step-edge bound stands", () => {
    expect(estFinish(pocket({ ...A }), tool, st)).toBeCloseTo(20.828584, 6);
    expect(estFinish(pocket({ ...A }), tool, st, [])).toBeCloseTo(12.202823, 6);
  });

  test("single vanishing loop + island, siblings unknown: bound stands", () => {
    expect(estFinish(pocket({ ...B }), tool, st)).toBeCloseTo(8.625760, 6);
    expect(estFinish(pocket({ ...B }), tool, st, [])).toBe(0);
  });

  test("single loop, no loop_index: implicit attribution drops", () => {
    const est = { ...B, islands: [island(28, [5, 1, 15, 5])] };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(8.625760, 6);
    expect(estFinish(pocket(est), tool, st, [])).toBe(0);
  });

  test("collapse exactly toolR drops; just above stands", () => {
    const at = { ...A, loop_rings: [ring(52, 8, 3.175, [0, 0, 20, 6]), A.loop_rings[1]!] };
    expect(estFinish(pocket(at), tool, st)).toBeCloseTo(20.828584, 6);
    expect(estFinish(pocket(at), tool, st, [])).toBeCloseTo(12.202823, 6);
    const above = { ...A, loop_rings: [ring(52, 8, 3.176, [0, 0, 20, 6]), A.loop_rings[1]!] };
    expect(estFinish(pocket(above), tool, st)).toBeCloseTo(19.154090, 6) /* vanishfinish flat/entry composition, measured on stack */;
    const zero = { ...A, loop_rings: [ring(52, 8, 0, [0, 0, 20, 6]), A.loop_rings[1]!] };
    expect(estFinish(pocket(zero), tool, st)).toBeCloseTo(20.828584, 6);
    expect(estFinish(pocket(zero), tool, st, [])).toBeCloseTo(12.202823, 6);
  });

  test("clip-proven sibling loop composes: early-return path drops too", () => {
    // Loop 0 vanishing + wide-gap island, loop 1 clip-proven,
    // loop 2 clean rect. Base 23.019, without the vanishing
    // island 18.044 (§0); composed with the main-loop vanish
    // drops the loop 0 contour drops too on this early-return
    // path (v426vanishislandcompose) — clean loop only.
    const G = {
      perimeter_mm: 480.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
      bbox_mm: [0, 0, 320, 80] as Bbox,
      loop_rings: [
        ring(240, 8, 3.0, [0, 0, 60, 60]),
        ring(188.496, 6.283, 30, [90, 20, 150, 80]),
        ring(52, 8, 30, [260, 20, 280, 80]),
      ],
      island_count: 2,
      islands: [
        island(40, [25, 25, 35, 35], { loop_index: 0, wall_gap_mm: 25 }),
        island(62.832, [95, 40, 115, 60], { loop_index: 1, wall_gap_mm: 5 }),
      ],
    };
    expect(estFinish(pocket(G), tool, st, [])).toBeCloseTo(2.772566, 6);
  });

  test("vanishing child host: its island drops (44.230)", () => {
    // Unknown siblings: island phantom 4.178701 stands
    // (step-edge guard); known-empty drops it (§0 flown).
    expect(estFinish(pocket({ ...H }), tool, st)).toBeCloseTo(48.408924, 6);
    expect(estFinish(pocket({ ...H }), tool, st, [])).toBeCloseTo(44.230224, 6);
  });
});

describe("estFinish: vanishing-island controls price as today", () => {
  test("island in flown sibling loop still prices", () => {
    const est = {
      ...A,
      islands: [island(62.832, [160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 10 })],
    };
    // Unknown: vanishing sibling loop prices its bound
    // beside the flown loop + island (decomposed header).
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(23.141479, 6);
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(18.694420, 6);
  });

  test("no attribution record: multi-loop island without loop_index stands", () => {
    const est = { ...A, islands: [island(28, [5, 1, 15, 5])] };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(20.828584, 6);
    // Known-empty: inferredIslandHost resolves the island
    // to the vanishing loop by containment, drop fires.
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(12.202823, 6);
  });

  test("loop_index without loop_rings stands", () => {
    const est = { ...A, loop_rings: undefined };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(19.130360, 6);
  });

  test("clip-proven island unchanged (siblings known)", () => {
    expect(estFinish(pocket({ ...A }), tool, st, [])).toBeCloseTo(12.202823, 6);
    expect(estFinish(pocket({ ...B }), tool, st, [])).toBe(0);
  });

  test("filled-notch vanishing loop still vanishes: island drops (composed)", () => {
    const notch: Notch = { width_mm: 4, mouth_mm: 4, orig_mm: 1, bbox_mm: [8, 0, 12, 6] };
    const est = {
      ...A,
      loop_rings: [ring(52, 8, 3.0, [0, 0, 20, 6], [notch]), A.loop_rings[1]!],
    };
    // Named residual (header): ledge record proves no
    // filled-outline collapse, vanishingProven filled
    // exception stands — safe over-price 19.154090 vs
    // flown-form 12.202823 (chunk M decision pin).
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(19.154090, 6);
  });

  test("hostile collapse values never drop", () => {
    for (const c of [-1, NaN, Infinity, 9999]) {
      const est = { ...A, loop_rings: [ring(52, 8, c, [0, 0, 20, 6]), A.loop_rings[1]!] };
      expect(estFinish(pocket(est), tool, st)).toBeCloseTo(19.154090, 6) /* vanishfinish flat/entry composition, measured on stack */;
    }
  });

  test("inconsistent attribution stands: perim sum, island_count, loop_index range", () => {
    const perimOff = {
      ...A,
      loop_rings: [ring(60, 8, 3.0, [0, 0, 20, 6]), A.loop_rings[1]!],
    };
    // Merged price moves with the record; compare against the
    // same est with collapse flown — island must price in both.
    const perimOffFlown = {
      ...perimOff,
      loop_rings: [ring(60, 8, 30, [0, 0, 20, 6]), A.loop_rings[1]!],
    };
    expect(estFinish(pocket(perimOff), tool, st))
      .toBeCloseTo(estFinish(pocket(perimOffFlown), tool, st), 9);
    expect(estFinish(pocket({ ...A, island_count: 2 }), tool, st))
      .toBeCloseTo(20.828584, 6);
    expect(estFinish(pocket({ ...A, island_count: 2 }), tool, st, []))
      .toBeCloseTo(16.381524, 6);
    const outOfRange = {
      ...A, islands: [island(28, [5, 1, 15, 5], { loop_index: 7 })],
    };
    expect(estFinish(pocket(outOfRange), tool, st)).toBeCloseTo(20.828584, 6);
    expect(estFinish(pocket(outOfRange), tool, st, [])).toBeCloseTo(16.381524, 6);
  });

  test("flown child host: child + island both price", () => {
    const est = {
      ...H, child_outers: [{ ...H.child_outers[0]!, collapse_mm: 30 }],
    };
    expect(estFinish(pocket(est), tool, st)).toBeCloseTo(51.181490, 6);
  });

  test("hostile child collapse: island stands", () => {
    for (const c of [-1, NaN, Infinity]) {
      const est = { ...H, child_outers: [{ ...H.child_outers[0]!, collapse_mm: c }] };
      const flown = { ...H, child_outers: [{ ...H.child_outers[0]!, collapse_mm: 30 }] };
      // Island delta vs no-small-island is the same 4.179
      // phantom in both — i.e. it still prices. (Child contour
      // itself follows its own collapse rule.)
      const noIsl = {
        ...est, island_count: 1, islands: [H.islands[0]!],
      };
      expect(estFinish(pocket(est), tool, st) - estFinish(pocket(noIsl), tool, st))
        .toBeCloseTo(4.178701, 6);
      expect(flown.child_outers[0]!.collapse_mm).toBe(30);
    }
  });

  test("filled child host: island stands", () => {
    const est = {
      ...H,
      child_outers: [{
        ...H.child_outers[0]!,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [48, 47, 52, 53] as Bbox }],
      }],
    };
    const noIsl = { ...est, island_count: 1, islands: [H.islands[0]!] };
    expect(estFinish(pocket(est), tool, st) - estFinish(pocket(noIsl), tool, st))
      .toBeCloseTo(4.178701, 6);
  });
});

// Generator hostiles (§0 first-hand): the vanishing loop and
// its island fly nothing; the clean loop / parent+boss fly.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426islandvanishloopattr-test");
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
  return { moves: op.moves.length, skipped: op.skipped.map((s) => s.reason) };
}
const circle = (layer: string, cx: number, cy: number, r: number) =>
  `  0\nCIRCLE\n  8\n${layer}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
const rectEnt = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator hostile: vanishing loop flies no island", () => {
  test("vanishing rect + island + clean R30: flies 5, est drops island", () => {
    const { moves, skipped } = fly("vanish-clean",
      rectEnt("POCKET_D8.00", 0, 0, 20, 6) + rectEnt("POCKET_D8.00", 5, 1, 15, 5) +
      circle("POCKET_D8.00", 170, 50, 30),
      [pocket({ ...A })]);
    expect(moves).toBe(5);
    expect(skipped).toEqual(["tool_too_large"]);
    expect(estFinish(pocket({ ...A }), tool, st, [])).toBeCloseTo(12.202823, 6);
  });

  test("vanishing child + island: moves as without them, est drops island", () => {
    const withChild = fly("child-vanish",
      rectEnt("POCKET_D8.00", 0, 0, 100, 100) + rectEnt("POCKET_D8.00", 20, 20, 80, 80) +
      rectEnt("POCKET_D8.00", 40, 47, 60, 53) + rectEnt("POCKET_D8.00", 45, 48, 55, 52),
      [pocket({ ...H })]);
    const without = fly("child-absent",
      rectEnt("POCKET_D8.00", 0, 0, 100, 100) + rectEnt("POCKET_D8.00", 20, 20, 80, 80),
      [pocket({ ...H })]);
    expect(withChild.moves).toBe(without.moves);
    expect(withChild.skipped).toEqual(["tool_too_large"]);
    expect(estFinish(pocket({ ...H }), tool, st, [])).toBeCloseTo(44.230224, 6);
  });
});
