// estFinish prices a finish the generator clips away
// (estfinishisland §4.2, v426finishclipprice).
//
// The generator's pocket finish entry skips a loop whole — wall
// contour AND its island contours, recorded
// finish_clipped_by_island — when the outermost finish ring is
// clipped by an island (wall-island gap < dia - 0.01). estFinish
// priced both contours unconditionally: the whole price phantom
// on a clipped loop.
//
// Measured §0 (battery_v426finishclipprice_2026-12-09.log, probes
// ~/workspace/tmp-scratch/v426finishclipprice/probe{,2,3}.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, stored/hand plan):
//   circles R30 / island R10 offset to gap 5: generator moves 0
//     + finish_clipped_by_island, flown 0; base est 18.694.
//   rects 60x60 / island 20x20 gap 5: moves 0, flown 0;
//     base est 23.269. Boundary exact: gap 6.34 flown,
//     gap 6.30 clipped (threshold dia - 0.01).
//   L-notch true gap 6 / bbox gap 14: clipped, est 28.601, and
//     LIVE-reachable (min_width folds the island bbox gap, so
//     finishVariant EM9.53 and bull-nose BR12.70 both price a
//     phantom 28.600) — the bbox model below cannot see a
//     reentrant wall; that residual needs a classifier true-gap
//     field (battery §4.1).
//
// Model: single-loop pocket, no child_outers, valid layer bbox
// with the island bbox inside it — bbox side gap g proves the
// clip when g < dia - 0.01 (true wall-island gap <= g: the ray
// from the island's extreme point toward its bbox side exits
// the pocket within g). A clipped single loop flies no moves,
// so the price is 0. Everything unprovable prices as today.
//
// Fix round (battery §5, verifier NOT READY): the ring is not
// always the uniform toolR-offset ring — with a deeper neighbour
// (deeper pocket or through profile, same part) the F13 step
// overcut rides the shared wall, so ring-island gap = wall-island
// gap on that side and the finish FLIES (rect gap 5 right +
// deeper pocket sharing the right wall: 34 moves, flown nominal
// 23.422 s, est was 0 — a full-price false zero). The zero is
// therefore guarded: estFinish takes the sibling layers, and a
// step edge on the proving side being possible (qualifying
// deeper/profile sibling touching the proving side or reaching
// within a diameter of the proving island, a sibling with no
// bbox, or siblings unknown/absent) prices as today. Only a
// known sibling set with no possible step edge on the proving
// side zeroes. Generator-level pins below fly the hostile.
//
// Run: bun test lib/pipeline/est_finish_clip.test.ts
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
import { translateIslands } from "./nested_bbox.ts";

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

function island(perim: number, bbox: [number, number, number, number]) {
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
    est,
  };
}

// Circles R30 / island R10 offset: island bbox right gap 5.
const CIRCLE_CLIP = {
  perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
  bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
  island_count: 1, islands: [island(62.832, [55, 40, 75, 60])],
};
// Rects 60x60 / island 20x20, right gap variable.
const rectClip = (gap: number) => ({
  perimeter_mm: 240, depth_mm: 8, loop_count: 1,
  bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
  island_count: 1, islands: [island(80, [60 - gap, 40, 80 - gap, 60])],
});

describe("estFinish: clipped-by-island finish prices zero", () => {
  test("circle island gap 5 < dia: est 0, generator flies 0", () => {
    // Base: 18.694 (outer + island contours, both skipped).
    expect(estFinish(pocket({ ...CIRCLE_CLIP }), tool, st, [])).toBe(0);
  });

  test("rect island gap 5: est 0", () => {
    // Base: 23.269.
    expect(estFinish(pocket(rectClip(5)), tool, st, [])).toBe(0);
  });

  test("boundary: gap 6.30 clipped, gap 6.34 flown at full price", () => {
    // Generator threshold dia - 0.01 = 6.34 (§0: 6.34 moves 30,
    // 6.30 moves 0). The flown price is the rect island price.
    expect(estFinish(pocket(rectClip(6.3)), tool, st, [])).toBe(0);
    expect(estFinish(pocket(rectClip(6.34)), tool, st)).toBeCloseTo(23.269, 3);
  });

  test("control gap 20: full island price, no clip leak", () => {
    const L = pocket({
      ...CIRCLE_CLIP, islands: [island(62.832, [40, 40, 60, 60])],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(18.694, 3);
  });

  test("smaller tool fits the gap: priced, not clipped", () => {
    // EM3.175 (feed 15.88, plunge 5.29): dia 3.175 < gap 5, the
    // generator flies both contours; base price stands.
    const small = makeEndmill(3.175, st);
    expect(estFinish(pocket({ ...CIRCLE_CLIP }), small, st)).toBeCloseTo(34.503, 3);
  });

  test("two islands, one proves the clip: est 0", () => {
    // The generator skips the loop and ALL its islands.
    const L = pocket({
      ...CIRCLE_CLIP, island_count: 2,
      islands: [island(31.416, [40, 40, 50, 50]), island(62.832, [55, 40, 75, 60])],
    });
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("multi-loop merged layer: priced as today (no attribution)", () => {
    // Hostile: one loop clipped, one clean — generator flies the
    // clean loop only (§0: nominal 12.203), but the merged est
    // cannot attribute the island to a loop, so zeroing would
    // under-price the flown loop. Residual battery §4.2 —
    // closed for attributed ests at v426loopislandattr
    // (est_finish_loop_island_attr.test.ts); this input
    // carries no attribution and still prices as today.
    // Re-pinned measured 32.226 -> 30.897 at v426childouterprice
    // merge (base be5c6a8 itself 27 pass / 1 fail on this pin:
    // v426estfinish per-loop Steiner contour landed between the
    // clip measurement and its landing; no child_outers here).
    // Adjudicated legitimate at v426clipmultipin (decision pin
    // below): the re-pin already stands on HEAD, so the
    // notchgap battery §6 re-pin filing is stale — no further
    // re-pin or fix is owed on this value.
    const L = pocket({
      perimeter_mm: 376.992, depth_mm: 8, loop_count: 2,
      bbox_mm: [20, 20, 200, 80], island_count: 1,
      islands: [island(62.832, [55, 40, 75, 60])],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(30.897, 3);
  });

  test("multi-loop shrink is per loop: 30.897 adjudicated (clipmultipin)", () => {
    // Decision pin for the 32.226 -> 30.897 move: the mover is
    // v426estfinish's per-loop Steiner fallback (bisect: estfinish
    // M1 4874810 measures 32.226399 on this input, M2 104fb10
    // 30.897165; finishclipprice be5c6a8, childouterprice M1/M2
    // and notchgap HEAD all measure the identical 30.897165 —
    // no child_outers here, the clip guard excludes loop_count
    // 2, notchgap does not touch estFinish). Legitimate: two R30
    // loops offset inward to R26.825 each, so the merged contour
    // is 337.094, not the old single-shrink 357.043. Identities:
    // the two-loop no-island price is exactly twice one R30 loop
    // (24.406 = 2 x 12.203, the flown clean-loop nominal), the
    // classifier's merged shrink for two circles (4*pi) reproduces
    // the fallback price exactly, and a one-loop shrink (2*pi)
    // reproduces the stale 32.226 — the old pin priced only one
    // of the two loops' shrink. The attribution residual stands:
    // 30.897 - 12.203 flown = 18.694, the clipped loop + island.
    const twoLoops = pocket({
      perimeter_mm: 376.992, depth_mm: 8, loop_count: 2,
    });
    const oneLoop = pocket({
      perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
    });
    expect(estFinish(twoLoops, tool, st)).toBeCloseTo(24.406, 3);
    expect(estFinish(oneLoop, tool, st)).toBeCloseTo(12.203, 3);
    expect(estFinish(twoLoops, tool, st))
      .toBeCloseTo(2 * estFinish(oneLoop, tool, st), 9);
    const withShrink = (shrink: number) => pocket({
      perimeter_mm: 376.992, depth_mm: 8, loop_count: 2, shrink,
      bbox_mm: [20, 20, 200, 80], island_count: 1,
      islands: [island(62.832, [55, 40, 75, 60])],
    });
    expect(estFinish(withShrink(4 * Math.PI), tool, st)).toBeCloseTo(30.897, 3);
    expect(estFinish(withShrink(2 * Math.PI), tool, st)).toBeCloseTo(32.226, 3);
  });

  test("child_outers present: parent clipped, child contour included", () => {
    // Stacked composition (v426childattrib): the child bbox
    // [58,43,72,57] extends outside the layer bbox, so it is
    // not a host and no longer shields the parent clip —
    // parent prices 0, child contour 2.605 stands.
    // The child loop's finish flies even when the main loop
    // clips — zeroing the whole entry would misprice it the
    // other way. Child contour priced per record since
    // v426childouterprice (estfinishisland §4.1): 18.694 parent
    // + island + child increment 2.606 = 21.300 measured.
    const L = pocket({
      ...CIRCLE_CLIP,
      child_outers: [{
        bbox_mm: [58, 43, 72, 57] as [number, number, number, number],
        perimeter_mm: 43.982, shrink: 6.283, start_mm: [72, 50] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(21.300, 3);
  });

  test("no layer bbox: clip unprovable, priced as today", () => {
    const { bbox_mm: _drop, ...noBbox } = CIRCLE_CLIP;
    expect(estFinish(pocket(noBbox), tool, st)).toBeCloseTo(18.694, 3);
  });

  test("degenerate / outside island bbox: priced as today", () => {
    // Hand-written nonsense must not zero a flown finish.
    for (const bbox of [
      [75, 40, 55, 60], // inverted
      [55, 40, 85, 60], // pokes outside the layer bbox
      [55, 40, Number.NaN, 60],
    ] as [number, number, number, number][]) {
      const L = pocket({ ...CIRCLE_CLIP, islands: [island(62.832, bbox)] });
      expect(estFinish(L, tool, st)).toBeCloseTo(18.694, 3);
    }
  });

  test("non-pocket layer never clips", () => {
    const L: PlanInputLayer = {
      layer: "PROFILE_THRU", operation: "profile", part: "P01",
      start_depth: 0, cut_depth: 8, est: { ...CIRCLE_CLIP },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(14.861, 3);
  });
});

// §5 step-edge guard: rect 60x60, island right gap 5 (proving
// side = right), shallow floor_z 4. Full price-as-today 23.269.
const shallow = (): PlanInputLayer =>
  ({ ...pocket(rectClip(5)), layer: "POCKET_D4.00", floor_z: 4 });
function sibling(
  layer: string,
  operation: PlanInputLayer["operation"],
  bbox: [number, number, number, number] | null,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return {
    layer, operation, part: "P01", start_depth: 0, cut_depth: 8,
    est: bbox ? { bbox_mm: bbox } : {}, ...extra,
  };
}
const deeperRight = () =>
  sibling("POCKET_D8.00", "pocket", [80, 20, 140, 80], { floor_z: 0 });
const profileRight = () =>
  sibling("PROFILE_THRU", "profile", [80, 20, 140, 80]);

describe("estFinish: step edge on the proving side guards the zero (§5)", () => {
  test("deeper pocket sharing the proving wall: priced as today", () => {
    // Generator flies 34 moves (pin below); est 0 was the false zero.
    expect(estFinish(shallow(), tool, st, [deeperRight()])).toBeCloseTo(23.269, 3);
  });

  test("through profile sharing the proving wall: priced as today", () => {
    expect(estFinish(shallow(), tool, st, [profileRight()])).toBeCloseTo(23.269, 3);
  });

  test("siblings unknown (absent): priced as today, never assumed none", () => {
    expect(estFinish(shallow(), tool, st)).toBeCloseTo(23.269, 3);
  });

  test("qualifying sibling with no bbox: priced as today", () => {
    // Classify's THROUGH_CUT est carries no bbox_mm — its step
    // edge cannot be ruled out from stored fields.
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(shallow(), tool, st, [tc])).toBeCloseTo(23.269, 3);
  });

  test("annular deeper pocket containing the layer: priced as today", () => {
    // Its island loop is the shallow wall (F13 island rule); the
    // bbox edges touch no proving side, but it reaches the island.
    const annulus = sibling("POCKET_D8.00", "pocket", [0, 0, 200, 200], { floor_z: 0 });
    expect(estFinish(shallow(), tool, st, [annulus])).toBeCloseTo(23.269, 3);
  });

  test("deeper pocket in a notch near the proving island: priced as today", () => {
    // Bbox reaches within a diameter of the island without
    // touching the layer bbox side — a reentrant shared wall.
    const notch = sibling("POCKET_D8.00", "pocket", [78, 40, 79, 60], { floor_z: 0 });
    expect(estFinish(shallow(), tool, st, [notch])).toBeCloseTo(23.269, 3);
  });

  test("known empty sibling set: zero stands", () => {
    expect(estFinish(shallow(), tool, st, [])).toBe(0);
  });

  test("deeper pocket on the far wall only: zero stands", () => {
    // §5: still clipped (generator pin below), est 0 correct.
    const left = sibling("POCKET_D8.00", "pocket", [-40, 20, 20, 80], { floor_z: 0 });
    expect(estFinish(shallow(), tool, st, [left])).toBe(0);
  });

  test("outer profile containing the layer: zero stands", () => {
    // PROFILE_THRU's bbox is the part outline — containing the
    // pocket is not a step edge on the proving side.
    const outer = sibling("PROFILE_THRU", "profile", [0, 0, 200, 200]);
    expect(estFinish(shallow(), tool, st, [outer])).toBe(0);
  });

  test("shallower / equal-floor pocket on the proving wall: zero stands", () => {
    // The generator's deeperFor is strict floor_z < — mirror it.
    for (const floor_z of [4, 6]) {
      const s = sibling("POCKET_D2.00", "pocket", [80, 20, 140, 80], { floor_z });
      expect(estFinish(shallow(), tool, st, [s])).toBe(0);
    }
  });

  test("deeper pocket on another part: zero stands", () => {
    const s = { ...deeperRight(), part: "P02" };
    expect(estFinish(shallow(), tool, st, [s])).toBe(0);
  });

  test("deeper pocket disjoint from the layer: zero stands", () => {
    const s = sibling("POCKET_D8.00", "pocket", [200, 20, 260, 80], { floor_z: 0 });
    expect(estFinish(shallow(), tool, st, [s])).toBe(0);
  });

  test("one island guarded, another proving unguarded: zero stands", () => {
    // Right island gap 5 guarded by the deeper right pocket;
    // left island gap 5 proves the clip on its own — the ring
    // still clips on the left, so the loop still flies nothing.
    const L: PlanInputLayer = {
      ...pocket({
        perimeter_mm: 240, depth_mm: 8, loop_count: 1,
        bbox_mm: [20, 20, 80, 80], island_count: 2,
        islands: [island(80, [55, 40, 75, 60]), island(80, [25, 40, 45, 60])],
      }),
      layer: "POCKET_D4.00", floor_z: 4,
    };
    expect(estFinish(L, tool, st, [deeperRight()])).toBe(0);
  });
});

// Generator-level hostile (§5 first-hand): rect pocket depth 4,
// island right gap 5, EM6.35 finish. Control flies 0; a deeper
// pocket / through profile sharing the right wall flies 34 moves
// (step_overcut maxMm 3.175) and must price > 0 — price-as-today
// at depth 4 is 23.097. Deeper on the left still flies 0.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426finishclipprice-fix");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function flyFinish(neighbour: "none" | "deeper-right" | "profile-right" | "deeper-left") {
  const dir = mkdtempSync(join(SCRATCH, neighbour + "-"));
  DIRS.push(dir);
  const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  let ents = rect("POCKET_D4.00", 20, 20, 80, 80) + rect("POCKET_D4.00", 55, 40, 75, 60);
  const est = {
    depth_mm: 4, area_mm2: 3200, min_width_mm: 5, perimeter_mm: 240, loop_count: 1,
    bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
    island_count: 1, islands: [island(80, [55, 40, 75, 60])],
  };
  const layers: PlanInputLayer[] = [{
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4, est,
  }];
  if (neighbour === "deeper-right" || neighbour === "deeper-left") {
    const [x0, x1] = neighbour === "deeper-right" ? [80, 140] : [-40, 20];
    ents += rect("POCKET_D8.00", x0, 20, x1, 80);
    layers.push({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: { bbox_mm: [x0, 20, x1, 80] },
    });
  } else if (neighbour === "profile-right") {
    ents += rect("PROFILE_THRU", 80, 20, 140, 80);
    layers.push({
      layer: "PROFILE_THRU", operation: "profile", part: "P01",
      start_depth: 0, cut_depth: 8, est: { bbox_mm: [80, 20, 140, 80] },
    });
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
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[] }[] };
  };
  expect(env.ok).toBe(true);
  const moves = env.toolpaths!.operations[0]!.moves.length;
  const estS = estFinish(layers[0]!, tool, st, layers.slice(1));
  return { moves, estS };
}

describe("generator hostile: step-overcut finish ring flies (§5)", () => {
  test("control, no neighbour: flies 0, est 0", () => {
    const { moves, estS } = flyFinish("none");
    expect(moves).toBe(0);
    expect(estS).toBe(0);
  });

  test("deeper pocket sharing the island-side wall: flies 34, est priced", () => {
    const { moves, estS } = flyFinish("deeper-right");
    expect(moves).toBe(34);
    expect(estS).toBeCloseTo(23.097, 3);
  });

  test("through profile sharing the island-side wall: flies 34, est priced", () => {
    const { moves, estS } = flyFinish("profile-right");
    expect(moves).toBe(34);
    expect(estS).toBeCloseTo(23.097, 3);
  });

  test("deeper pocket on the far wall: flies 0, est 0", () => {
    const { moves, estS } = flyFinish("deeper-left");
    expect(moves).toBe(0);
    expect(estS).toBe(0);
  });
});

// wall_gap_mm proof (notchgap §4.1, v426wallgapphantom): the
// classifier now emits the TRUE island-wall gap, so a stored/hand
// plan carrying wall_gap_mm with a clipping finish dia is provably
// clipped even at a reentrant wall where every bbox side gap is
// wide (L-notch: bbox gaps 14/16/18/32, true gap 6). The planner
// already refuses to SELECT such a finish (islandFinishClip);
// estFinish still priced it — the stored/hand phantom. Measured
// §0 (battery_v426wallgapphantom_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426wallgapphantom/probe.ts, EM6.35
// feed 30 plunge 10, depth 8): L-notch wall_gap 6, known-empty
// siblings, base est 28.598; generator hand finish flies 0 moves
// + finish_clipped_by_island, also with a deeper pocket on the
// far (left) wall. A deeper pocket in the notch quadrant
// ([0,44,44,70], sharing the proving y=44 face) also flies 0 in
// this form (the variable-offset ring falls back around the
// reentrant corner), but the guard stays the §5 over-approx: a
// qualifying sibling reaching within a diameter of the island
// prices as today, since the wall_gap proof names no proving
// side and a step edge on the proving face cannot be ruled out
// from stored fields (rect gap 5 + deeper neighbour flies 34,
// pin above). A sibling touching only a bbox side whose gap is
// already >= dia - 0.01 cannot rescue: the uniform ring does not
// clip on that side, and had that side's bbox gap been under
// dia - 0.01 it would be a proving side and the touch arm of
// the guard would fire.
const notch = (wallGap?: number, extra: Partial<PlanInputLayer["est"]> = {}): PlanInputLayer => ({
  layer: "POCKET_D8.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 8, floor_z: 2,
  est: {
    perimeter_mm: 280, area_mm2: 3756, depth_mm: 8, min_width_mm: 14,
    corner_radius_mm: 0, bbox_mm: [0, 0, 70, 70], loop_count: 1,
    island_count: 1,
    islands: [{
      perim_mm: 120, bbox_mm: [14, 18, 54, 38],
      start_mm: [54, 28], outward_mm: [1, 0],
      ...(wallGap !== undefined ? { wall_gap_mm: wallGap } : {}),
    }],
    ...extra,
  },
});
const deeperNotch = () =>
  sibling("POCKET_D12.00", "pocket", [0, 44, 44, 70], { floor_z: 0 });

describe("estFinish: wall_gap_mm proves the clip at a reentrant wall", () => {
  test("L-notch wall_gap 6, known-empty siblings: est 0", () => {
    // Base: 28.598 phantom, generator flies 0 (pin below).
    expect(estFinish(notch(6), tool, st, [])).toBe(0);
  });

  test("boundary: wall_gap 6.30 clipped, 6.34 flown at full price", () => {
    expect(estFinish(notch(6.3), tool, st, [])).toBe(0);
    expect(estFinish(notch(6.34), tool, st, [])).toBeCloseTo(28.598, 3);
  });

  test("island touching the wall (wall_gap 0): priced (hairline bound)", () => {
    // v426hairlinisland: wall_gap <= 0.01 cannot prove the clip
    // — a hairline island (gap + thickness < 0.01) escapes the
    // uniform ring and flies, and thickness is not recorded.
    // The thick touching island over-prices instead of the
    // hairline false zero (pins below).
    expect(estFinish(notch(0), tool, st, [])).toBeCloseTo(28.598, 3);
  });

  test("absent wall_gap_mm: priced as today, never invented", () => {
    expect(estFinish(notch(), tool, st, [])).toBeCloseTo(28.598, 3);
  });

  test("invalid wall_gap_mm (negative / NaN): priced as today", () => {
    for (const g of [-1, Number.NaN]) {
      expect(estFinish(notch(g), tool, st, [])).toBeCloseTo(28.598, 3);
    }
  });

  test("smaller tool fits the true gap: priced, not clipped", () => {
    // EM4.76 dia < wall_gap 6: the generator flies both contours.
    const small = makeEndmill(4.76, st);
    expect(estFinish(notch(6), small, st, [])).toBeCloseTo(35.810, 3);
  });

  test("siblings unknown (absent): priced as today", () => {
    expect(estFinish(notch(6), tool, st)).toBeCloseTo(28.598, 3);
  });

  test("deeper pocket in the notch quadrant: priced as today (§5 guard)", () => {
    expect(estFinish(notch(6), tool, st, [deeperNotch()])).toBeCloseTo(28.598, 3);
  });

  test("qualifying sibling with no bbox: priced as today", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(notch(6), tool, st, [tc])).toBeCloseTo(28.598, 3);
  });

  test("deeper pocket on the far wall only: zero stands", () => {
    // Touches the left bbox side (gap 14, ring does not clip
    // there) and reaches nowhere near the island; generator
    // flies 0 (pin below).
    const left = sibling("POCKET_D12.00", "pocket", [-60, 0, 0, 44], { floor_z: 0 });
    expect(estFinish(notch(6), tool, st, [left])).toBe(0);
  });

  test("outer profile containing the layer: zero stands", () => {
    const outer = sibling("PROFILE_THRU", "profile", [-10, -10, 80, 80]);
    expect(estFinish(notch(6), tool, st, [outer])).toBe(0);
  });

  test("shallower / equal-floor pocket in the notch: zero stands", () => {
    for (const floor_z of [2, 6]) {
      const s = sibling("POCKET_D8.00", "pocket", [0, 44, 44, 70], { floor_z });
      expect(estFinish(notch(6), tool, st, [s])).toBe(0);
    }
  });

  test("deeper pocket in the notch on another part: zero stands", () => {
    const s = { ...deeperNotch(), part: "P02" };
    expect(estFinish(notch(6), tool, st, [s])).toBe(0);
  });

  test("multi-loop merged layer: priced as today (no attribution)", () => {
    expect(estFinish(notch(6, { loop_count: 2 }), tool, st, []))
      .toBeCloseTo(28.242, 3);
  });

  test("child_outers present: parent clipped, child contour included", () => {
    // Stacked composition (v426childattrib): the child bbox
    // [58,43,72,57] extends outside the layer bbox, so it is
    // not a host and no longer shields the parent clip —
    // parent prices 0, child contour 2.605 stands.
    const L = notch(6, {
      child_outers: [{
        bbox_mm: [58, 43, 72, 57], perimeter_mm: 43.982,
        shrink: 6.283, start_mm: [72, 50],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(2.605, 3);
  });

  // Bogus overstated wall_gap_mm (wallgapphantom §4.4,
  // v426boguswallgap): the true gap never exceeds the bbox
  // side gap, so wall_gap 6 against a bbox gap of 5 is
  // geometrically impossible. The inconsistent record earns
  // no wall proof (and its weaker reaching-only guard): only
  // the bbox proof stands, with its proving-side touch guard.
  // Measured §0 (probe ~/workspace/tmp-scratch/
  // v426boguswallgap/probe.ts): island [5,18,54,38], deeper
  // sibling touching the proving (left) side far from the
  // island ([-60,60,0,70]) — base est 0 via the bogus wall
  // proof; absent wall_gap prices 28.598 (bbox proof guarded);
  // consistent wall_gap 5 zeroes via the wall proof.
  const bogusNotch = (wallGap: number) => {
    const L = notch(wallGap);
    L.est.islands = [{
      perim_mm: 120, bbox_mm: [5, 18, 54, 38],
      start_mm: [54, 28], outward_mm: [1, 0], wall_gap_mm: wallGap,
    }];
    return L;
  };
  const touchFar = () =>
    sibling("POCKET_D12.00", "pocket", [-60, 60, 0, 70], { floor_z: 0 });

  test("bogus wall_gap 6 vs bbox gap 5: wall proof refused, priced", () => {
    expect(estFinish(bogusNotch(6), tool, st, [touchFar()]))
      .toBeCloseTo(28.598, 3);
  });

  test("consistent wall_gap 5 vs bbox gap 5: wall proof stands, est 0", () => {
    expect(estFinish(bogusNotch(5), tool, st, [touchFar()])).toBe(0);
  });

  test("rounding slack: wall_gap 5.002 consistent, 5.01 refused", () => {
    // Bboxes and wall_gap are 3 dp records; 0.002 slack
    // mirrors the island-in-loop containment tolerance.
    expect(estFinish(bogusNotch(5.002), tool, st, [touchFar()])).toBe(0);
    expect(estFinish(bogusNotch(5.01), tool, st, [touchFar()]))
      .toBeCloseTo(28.598, 3);
  });

  test("bogus wall_gap, no sibling: bbox proof still zeroes", () => {
    // Refusing the wall proof does not resurrect the phantom:
    // the bbox gap 5 alone proves the clip unguarded.
    expect(estFinish(bogusNotch(20), tool, st, [])).toBe(0);
  });

  test("wall_gap on an island with a degenerate bbox: priced as today", () => {
    // No usable island bbox => the step-edge guard cannot rule a
    // rescue out, so the proof does not fire.
    const L = notch(6);
    L.est.islands = [{
      perim_mm: 120, bbox_mm: [54, 18, 14, 38],
      start_mm: [54, 28], outward_mm: [1, 0], wall_gap_mm: 6,
    }];
    expect(estFinish(L, tool, st, [])).toBeCloseTo(28.598, 3);
  });
});

// Generator-level pin: L-notch hand finish EM6.35 flies 0 with
// no neighbour and with a deeper pocket on the far wall; the
// wall_gap est must agree (0), not price the 28.598 phantom.
function flyNotch(neighbour: "none" | "farleft") {
  const dir = mkdtempSync(join(SCRATCH, "notch-" + neighbour + "-"));
  DIRS.push(dir);
  const poly = (layer: string, pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  let ents =
    poly("POCKET_D8.00", [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44], [0, 0]]) +
    poly("POCKET_D8.00", [[14, 18], [54, 18], [54, 38], [14, 38], [14, 18]]);
  const layers: PlanInputLayer[] = [notch(6)];
  if (neighbour === "farleft") {
    ents += poly("POCKET_D12.00", [[-60, 0], [0, 0], [0, 44], [-60, 44], [-60, 0]]);
    layers.push(sibling("POCKET_D12.00", "pocket", [-60, 0, 0, 44],
      { floor_z: 0, cut_depth: 12 }));
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "notch-" + neighbour, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: L-notch wall_gap finish flies nothing", () => {
  test("no neighbour: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyNotch("none");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("deeper pocket on the far wall: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyNotch("farleft");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });
});

// Proving-face location (wallgapphantom §4.1, v426wallgapface):
// wall_gap_mm names no proving side, so the step-edge guard
// priced whenever a qualifying sibling reached within a
// diameter of the island. Measured §0 (battery_v426wallgapface
// _2026-12-10.log, probe ~/workspace/tmp-scratch/v426wallgapface
// /probe.ts, EM6.35 depth 8, L-notch wall_gap 6, proving face
// the y=44 segment x 0..44): deeper pockets east [54,18,70,38],
// south [14,0,54,18] and west [0,18,14,38] of the island all
// fly 0 + finish_clipped_by_island, base est 28.598 each —
// their step edges are on other walls and cannot rescue the
// y=44 channel. A deeper pocket sharing the proving face
// (notch quadrant [0,44,44,70], top strip [0,44,70,70]) also
// flies 0 in this form (the shared interval is shortened by
// toolR at the reentrant end and the uniform tail still clips
// the island top), but the same face-sharing sibling DOES
// rescue a shorter island ([14,18,38,38]: 46 moves flown), so
// a face-touching sibling must still price — face location
// alone cannot distinguish the two, and that form stays the
// measured residual. The classifier now emits the attaining
// outer line segment as islands[].wall_gap_face_mm; the
// estimator guards the wall_gap zero only on a qualifying
// sibling whose bbox comes within step tolerance (0.02 mm,
// step_overcut's boundary tolerance) of that segment.
const FACE: [number, number, number, number] = [44, 44, 0, 44];
const notchFace = (face: [number, number, number, number] | null = FACE) =>
  notch(6, {
    islands: [{
      perim_mm: 120, bbox_mm: [14, 18, 54, 38],
      start_mm: [54, 28], outward_mm: [1, 0], wall_gap_mm: 6,
      ...(face !== null ? { wall_gap_face_mm: face } : {}),
    }],
  });
const deeperBox = (bbox: [number, number, number, number]) =>
  sibling("POCKET_D12.00", "pocket", bbox, { floor_z: 0 });

describe("estFinish: wall_gap proving face narrows the step guard", () => {
  test("deeper pocket east of the island, away from the face: est 0", () => {
    // Base: 28.598 phantom, generator flies 0 (pin below).
    expect(estFinish(notchFace(), tool, st, [deeperBox([54, 18, 70, 38])])).toBe(0);
  });

  test("deeper pocket south of the island, away from the face: est 0", () => {
    expect(estFinish(notchFace(), tool, st, [deeperBox([14, 0, 54, 18])])).toBe(0);
  });

  test("deeper pocket west of the island, away from the face: est 0", () => {
    expect(estFinish(notchFace(), tool, st, [deeperBox([0, 18, 14, 38])])).toBe(0);
  });

  test("through profile east of the island, away from the face: est 0", () => {
    const p = sibling("PROFILE_THRU", "profile", [54, 18, 70, 38]);
    expect(estFinish(notchFace(), tool, st, [p])).toBe(0);
  });

  test("sibling bbox clear of the face by more than step tolerance: est 0", () => {
    // 0.03 mm north of the face: step_overcut's boundary
    // tolerance is 0.02, so no shared interval can fire.
    expect(estFinish(notchFace(), tool, st, [deeperBox([0, 44.03, 44, 70])])).toBe(0);
  });

  test("deeper pocket sharing the proving face: priced as today", () => {
    // Notch quadrant flies 0 here but rescues the shorter
    // island (generator pin below) — face location cannot
    // distinguish, so the guard stands on a face touch.
    expect(estFinish(notchFace(), tool, st, [deeperNotch()])).toBeCloseTo(28.598, 3);
  });

  test("deeper top strip covering the face: priced as today", () => {
    expect(estFinish(notchFace(), tool, st, [deeperBox([0, 44, 70, 70])]))
      .toBeCloseTo(28.598, 3);
  });

  test("sibling bbox within step tolerance of the face: priced as today", () => {
    // 0.015 mm north of the face is inside step_overcut's
    // 0.02 boundary tolerance — a shared interval may fire.
    expect(estFinish(notchFace(), tool, st, [deeperBox([0, 44.015, 44, 70])]))
      .toBeCloseTo(28.598, 3);
  });

  test("deeper pocket touching only the face endpoint: priced as today", () => {
    // NE strip [44,44,70,70] shares the adjacent x=44 wall and
    // touches the proving face at the reentrant corner only;
    // it flies 0 (§0) but the bbox cannot rule a shared
    // interval at the corner out, so it still guards.
    expect(estFinish(notchFace(), tool, st, [deeperBox([44, 44, 70, 70])]))
      .toBeCloseTo(28.598, 3);
  });

  test("containing deeper pocket (annular form): priced as today", () => {
    // Its bbox contains the face segment — the annular island
    // loop can be the shallow wall (F13 island rule).
    expect(estFinish(notchFace(), tool, st, [deeperBox([-10, -10, 80, 80])]))
      .toBeCloseTo(28.598, 3);
  });

  test("outer profile containing the layer: zero stands", () => {
    const outer = sibling("PROFILE_THRU", "profile", [-10, -10, 80, 80]);
    expect(estFinish(notchFace(), tool, st, [outer])).toBe(0);
  });

  test("qualifying sibling with no bbox: priced as today", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(notchFace(), tool, st, [tc])).toBeCloseTo(28.598, 3);
  });

  test("absent face: reaching sibling priced as today, never invented", () => {
    expect(estFinish(notchFace(null), tool, st, [deeperBox([54, 18, 70, 38])]))
      .toBeCloseTo(28.598, 3);
  });

  test("inconsistent face (far from the island): priced as today", () => {
    // A face whose distance from the island bbox exceeds
    // wall_gap_mm cannot be the attaining segment — stale or
    // hand-written nonsense falls back to the reaching guard.
    expect(estFinish(notchFace([0, 70, 44, 70]), tool, st, [deeperBox([54, 18, 70, 38])]))
      .toBeCloseTo(28.598, 3);
  });

  test("degenerate / non-finite face: priced as today", () => {
    for (const face of [[44, 44, 44, 44], [44, 44, Number.NaN, 44]] as
      [number, number, number, number][]) {
      expect(estFinish(notchFace(face), tool, st, [deeperBox([54, 18, 70, 38])]))
        .toBeCloseTo(28.598, 3);
    }
  });

  test("face outside the layer bbox: priced as today", () => {
    // Segment at the island's distance but outside the loop
    // bbox cannot be this loop's outer boundary.
    expect(estFinish(notchFace([-44, 44, 0, 44]), tool, st, [deeperBox([54, 18, 70, 38])]))
      .toBeCloseTo(28.598, 3);
  });
});

// Generator-level pins: east deeper pocket flies 0 and the
// face-guarded est must agree; the face-sharing notch sibling
// rescues a shorter island, so its price must stand.
function flyNotchFace(
  neighbour: "east" | "notch-short-island",
) {
  const dir = mkdtempSync(join(SCRATCH, "notchface-" + neighbour + "-"));
  DIRS.push(dir);
  const poly = (layer: string, pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const short = neighbour === "notch-short-island";
  const islandPts: [number, number][] = short
    ? [[14, 18], [38, 18], [38, 38], [14, 38]]
    : [[14, 18], [54, 18], [54, 38], [14, 38]];
  let ents =
    poly("POCKET_D8.00", [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]]) +
    poly("POCKET_D8.00", islandPts);
  const layer = short
    ? notch(6, {
        islands: [{
          perim_mm: 88, bbox_mm: [14, 18, 38, 38],
          start_mm: [38, 28], outward_mm: [1, 0], wall_gap_mm: 6,
          wall_gap_face_mm: FACE,
        }],
      })
    : notchFace();
  const layers: PlanInputLayer[] = [layer];
  if (short) {
    ents += poly("POCKET_D12.00", [[0, 44], [44, 44], [44, 70], [0, 70]]);
    layers.push(sibling("POCKET_D12.00", "pocket", [0, 44, 44, 70],
      { floor_z: 0, cut_depth: 12 }));
  } else {
    ents += poly("POCKET_D12.00", [[54, 18], [70, 18], [70, 38], [54, 38]]);
    layers.push(sibling("POCKET_D12.00", "pocket", [54, 18, 70, 38],
      { floor_z: 0, cut_depth: 12 }));
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "notchface-" + neighbour, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: proving-face guard vs flown finish", () => {
  test("deeper pocket east of the island: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyNotchFace("east");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("face-sharing sibling rescues shorter island: flies 46, est priced", () => {
    const { moves, estS } = flyNotchFace("notch-short-island");
    expect(moves).toBe(46);
    expect(estS).toBeGreaterThan(0);
  });
});

// Face-sharing exact interval (wallgapface §4.1,
// v426facesharingexact): a sibling sharing the proving face
// still priced whenever its bbox touched the face, even
// though the step ring rides the wall only on the shared
// interval shortened by toolR at each end
// (step_overcutOffsets) and the uniform tail past the
// shortened interval clips the island. Measured §0 (battery
// _v426facesharingexact_2026-12-10.log, probe ~/workspace/
// tmp-scratch/v426facesharingexact/probe.ts, EM6.35, L-notch
// wall_gap 6, face y=44 x 44..0, island [14,18,54,38]
// attaining t 0..30): notch quadrant / top strip / NE
// endpoint-touch / partial-share east+west / containing
// annular / profile-notch all fly 0 clipped, base est
// 28.598. The shorter island [14,18,38,38] attains t 6..30,
// inside the shortened step interval t 3.175..40.825, and
// flies 46 — the interval, not the face touch, decides.
// Island right edge swept: x39 flies 46, x39.4 clips — the
// attaining corner meets the step-transition corner
// (t 3.175, ring offset toolR) at distance
// sqrt((t0-3.175)^2 + (6-3.175)^2) < toolR - 0.01.
// Census: the five stored bench jobs carry 0 island
// records / 0 wall_gap fields; the delta is the
// classifier-emitted / stored-hand form, as wallgapface.
// Base bug pinned too: face + UNKNOWN siblings zeroed even
// the rescued short island (stepPossibleOnFace never
// checked siblings===undefined) — unknown must price
// unless the interval proves the clip against the maximal
// shortened step interval [toolR, faceLen-toolR].
const CLIP: [number, number, number, number] = [0, 30, 0, 1];
const notchClip = (
  clip: [number, number, number, number] | null = CLIP,
  islandBox: [number, number, number, number] = [14, 18, 54, 38],
  perim = 120,
) =>
  notch(6, {
    islands: [{
      perim_mm: perim, bbox_mm: islandBox,
      start_mm: [islandBox[2], 28], outward_mm: [1, 0], wall_gap_mm: 6,
      wall_gap_face_mm: FACE,
      ...(clip !== null ? { wall_gap_clip_mm: clip } : {}),
    }],
  });
const shortClip = () => notchClip([6, 30, 0, 1], [14, 18, 38, 38], 88);

describe("estFinish: attaining interval vs shortened step interval", () => {
  test("notch quadrant sharing the face: est 0 (tail clips)", () => {
    expect(estFinish(notchClip(), tool, st, [deeperNotch()])).toBe(0);
  });

  test("top strip covering the face: est 0", () => {
    expect(estFinish(notchClip(), tool, st, [deeperBox([0, 44, 70, 70])])).toBe(0);
  });

  test("NE endpoint-touch sibling: est 0 (shared interval is a point)", () => {
    expect(estFinish(notchClip(), tool, st, [deeperBox([44, 44, 70, 70])])).toBe(0);
  });

  test("partial share east / west of the face: est 0", () => {
    expect(estFinish(notchClip(), tool, st, [deeperBox([30, 44, 70, 70])])).toBe(0);
    expect(estFinish(notchClip(), tool, st, [deeperBox([0, 44, 20, 70])])).toBe(0);
  });

  test("containing deeper pocket (annular form): est 0", () => {
    expect(estFinish(notchClip(), tool, st, [deeperBox([-10, -10, 80, 80])])).toBe(0);
  });

  test("profile sharing the face: est 0", () => {
    const p = sibling("PROFILE_THRU", "profile", [0, 44, 44, 70]);
    expect(estFinish(notchClip(), tool, st, [p])).toBe(0);
  });

  test("qualifying sibling with no bbox: est 0 (maximal step interval)", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(notchClip(), tool, st, [tc])).toBe(0);
  });

  test("unknown siblings, attaining past maximal step: est 0", () => {
    expect(estFinish(notchClip(), tool, st)).toBe(0);
  });

  test("short island attaining inside shortened step: priced (flies 46)", () => {
    expect(estFinish(shortClip(), tool, st, [deeperNotch()]))
      .toBeCloseTo(26.467, 3);
  });

  test("unknown siblings, short island: priced, never assumed none", () => {
    // Base false zero: face + unknown siblings priced 0
    // although the notch sibling rescues this island.
    expect(estFinish(shortClip(), tool, st)).toBeCloseTo(26.467, 3);
  });

  test("absent clip, unknown siblings: priced as today", () => {
    expect(estFinish(notchFace(), tool, st)).toBeCloseTo(28.598, 3);
  });

  test("absent clip, face-sharing sibling: priced as today", () => {
    expect(estFinish(notchClip(null), tool, st, [deeperNotch()]))
      .toBeCloseTo(28.598, 3);
  });

  test("corner band: island right x40 (t0 4) clips at transition, est 0", () => {
    const L = notchClip([4, 30, 0, 1], [14, 18, 40, 38], 92);
    expect(estFinish(L, tool, st, [deeperNotch()])).toBe(0);
  });

  test("corner band: island right x39 (t0 5) flies, priced", () => {
    const L = notchClip([5, 30, 0, 1], [14, 18, 39, 38], 90);
    expect(estFinish(L, tool, st, [deeperNotch()])).toBeCloseTo(26.600, 3);
  });

  test("attaining interval inside the step interval: priced", () => {
    expect(estFinish(notchClip([10, 20, 0, 1]), tool, st, [deeperNotch()]))
      .toBeCloseTo(28.598, 3);
  });

  test("bogus clip records fall back to the face guard: priced", () => {
    for (const clip of [
      [0, 50, 0, 1], // past the face end
      [30, 0, 0, 1], // reversed
      [0, 30, Number.NaN, 1],
      [0, 30, -5, 1], // trim below the geometric floor
      [-1, 30, 0, 1], // interval before the face start
    ] as [number, number, number, number][]) {
      expect(estFinish(notchClip(clip), tool, st, [deeperNotch()]))
        .toBeCloseTo(28.598, 3);
    }
  });

  test("trim covering the attaining tail: priced", () => {
    // A convex-acute start trim of 2 toolR leaves no usable
    // ring segment past the shortened step interval.
    expect(estFinish(notchClip([0, 30, 2, 1]), tool, st, [deeperNotch()]))
      .toBeCloseTo(28.598, 3);
  });
});

// Generator-level pins for the interval model: the long
// island clips despite the face-sharing sibling, the short
// island and the x39 corner-band island fly.
function flyNotchClip(
  islandBox: [number, number, number, number],
  clip: [number, number, number, number],
  sibPoly: [number, number][] = [[0, 44], [44, 44], [44, 70], [0, 70]],
  sibBox: [number, number, number, number] = [0, 44, 44, 70],
) {
  const dir = mkdtempSync(join(SCRATCH, "notchclip-"));
  DIRS.push(dir);
  const poly = (layer: string, pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const perim = 2 * ((islandBox[2] - islandBox[0]) + (islandBox[3] - islandBox[1]));
  const ents =
    poly("POCKET_D8.00", [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]]) +
    poly("POCKET_D8.00", [[islandBox[0], islandBox[1]], [islandBox[2], islandBox[1]],
      [islandBox[2], islandBox[3]], [islandBox[0], islandBox[3]]]) +
    poly("POCKET_D12.00", sibPoly);
  const layers: PlanInputLayer[] = [
    notchClip(clip, islandBox, perim),
    sibling("POCKET_D12.00", "pocket", sibBox,
      { floor_z: 0, cut_depth: 12 }),
  ];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "notchclip", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: interval model vs flown finish", () => {
  test("long island + notch sibling: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyNotchClip([14, 18, 54, 38], CLIP);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("short island + notch sibling: flies 46, est priced", () => {
    const { moves, estS } = flyNotchClip([14, 18, 38, 38], [6, 30, 0, 1]);
    expect(moves).toBe(46);
    expect(estS).toBeCloseTo(26.467, 3);
  });

  test("corner-band island x40 + notch sibling: flies 0, est 0", () => {
    const { moves, skipped, estS } = flyNotchClip([14, 18, 40, 38], [4, 30, 0, 1]);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("corner-band island x39 + notch sibling: flies 46, est priced", () => {
    const { moves, estS } = flyNotchClip([14, 18, 39, 38], [5, 30, 0, 1]);
    expect(moves).toBe(46);
    expect(estS).toBeCloseTo(26.600, 3);
  });
});

// Step-extent residuals (facesharingexact §4.1-4.2,
// v426stepextentfield): (1) the 0.06 transition-corner
// margin leaves a ~0.1 mm attaining band priced — island
// right x39.35 flies 46, x39.4/x39.45 clip flown 0, base
// est zeroes only x39.5+ (probe ~/workspace/tmp-scratch/
// v426stepextentfield/probe.ts, EM6.35, notch sibling).
// The corner's worst case is tighter than the margin: the
// shared-interval bound is bisected to sampleSpacing/64
// (<= 0.016) and cannot precede the face start, so the
// transition corner sits at t >= max(toolR, sharedLo +
// toolR - 0.016); x39.45 then proves, while x39.4 stays
// priced — at the flown boundary the stored 3 dp gap /
// interval rounding makes the clip unprovable (a record
// with true gap 6.0009 flies). (2) A face-sharing sibling
// whose deeper extent E is < dia - gap - 0.01 (0.34 here)
// leaves the step ring itself clipping: strip sibling
// [0,44,44,44+E] + short island flies 0 for E <= 0.33,
// 42 for E >= 0.34, base est priced 26.467 at every E.
// Extent is not a stored field, but the sibling bbox bounds
// it: a bbox reaching only E past the face proves the
// marched extent <= E + 0.02 (step_overcut boundary
// tolerance), so E + 0.03 < dia - gap proves the clip at
// any attaining point no deeper-bbox sibling covers. A
// non-rectangular shallow sibling (L form, extent 0.2 over
// the attaining span, bbox deep) still prices — that form
// needs the shared-step record (v426sharedsteprecord).
// Census: 13 job.json in tree, 0 island records — no
// stored production delta; classifier-emitted / hand form.
describe("estFinish: corner margin + shallow step extent", () => {
  test("corner band x39.45 (t0 4.55) clips at transition: est 0", () => {
    const L = notchClip([4.55, 30, 0, 1], [14, 18, 39.45, 38], 90.9);
    expect(estFinish(L, tool, st, [deeperNotch()])).toBe(0);
  });

  test("corner band x39.45, unknown siblings: est 0", () => {
    const L = notchClip([4.55, 30, 0, 1], [14, 18, 39.45, 38], 90.9);
    expect(estFinish(L, tool, st)).toBe(0);
  });

  test("corner band mirrored face (t1 near far corner): est 0", () => {
    const L = notchClip([14, 39.45, 1, 0], [14, 18, 39.45, 38], 90.9);
    L.est.islands![0]!.wall_gap_face_mm = [0, 44, 44, 44];
    expect(estFinish(L, tool, st, [deeperNotch()])).toBe(0);
  });

  test("corner boundary x39.4 / x39.35 stay priced (rounding sliver / flies)", () => {
    const a = notchClip([4.6, 30, 0, 1], [14, 18, 39.4, 38], 90.8);
    expect(estFinish(a, tool, st, [deeperNotch()])).toBeCloseTo(26.654, 3);
    const b = notchClip([4.65, 30, 0, 1], [14, 18, 39.35, 38], 90.7);
    expect(estFinish(b, tool, st, [deeperNotch()])).toBeCloseTo(26.647, 3);
  });

  test("shallow strip sibling E=0.2 + short island: est 0 (step ring clips)", () => {
    expect(estFinish(shortClip(), tool, st, [deeperBox([0, 44, 44, 44.2])]))
      .toBe(0);
  });

  test("shallow strip E=0.3 proves; E=0.32 margin band / E=0.34 flies priced", () => {
    expect(estFinish(shortClip(), tool, st, [deeperBox([0, 44, 44, 44.3])]))
      .toBe(0);
    expect(estFinish(shortClip(), tool, st, [deeperBox([0, 44, 44, 44.32])]))
      .toBeCloseTo(26.467, 3);
    expect(estFinish(shortClip(), tool, st, [deeperBox([0, 44, 44, 44.34])]))
      .toBeCloseTo(26.467, 3);
    expect(estFinish(shortClip(), tool, st, [deeperBox([0, 44, 44, 44.5])]))
      .toBeCloseTo(26.467, 3);
  });

  test("shallow extent exactly covering the attaining span: est 0", () => {
    // Strip x14..38 shares exactly the attaining t 6..30.
    expect(estFinish(shortClip(), tool, st, [deeperBox([14, 44, 38, 44.2])]))
      .toBe(0);
  });

  test("deep sibling covering part of attaining span, shallow rest: est 0", () => {
    // Deep x14..26 covers attaining t 18..30; t 6..18 meets
    // only the shallow strip, whose step ring still clips.
    expect(estFinish(shortClip(), tool, st, [
      deeperBox([0, 44, 44, 44.2]), deeperBox([14, 44, 26, 70]),
    ])).toBe(0);
  });

  test("shallow + deep covering the whole attaining span: priced", () => {
    expect(estFinish(shortClip(), tool, st, [
      deeperBox([0, 44, 44, 44.2]), deeperNotch(),
    ])).toBeCloseTo(26.467, 3);
  });

  test("shallow + unknown / no-bbox sibling: priced, extent unprovable", () => {
    expect(estFinish(shortClip(), tool, st)).toBeCloseTo(26.467, 3);
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(shortClip(), tool, st, [
      deeperBox([0, 44, 44, 44.2]), tc,
    ])).toBeCloseTo(26.467, 3);
  });

  test("non-rect shallow sibling (bbox deep): priced as today", () => {
    // L form extent 0.2 over the attaining span flies 0
    // (generator pin below) but its bbox reaches 26 past
    // the face — no bbox extent proof; shared-step record
    // form (v426sharedsteprecord).
    expect(estFinish(shortClip(), tool, st, [deeperNotch()]))
      .toBeCloseTo(26.467, 3);
  });

  test("bogus clip interval + shallow sibling: priced (fallback)", () => {
    const L = notchClip([30, 6, 0, 1], [14, 18, 38, 38], 88);
    expect(estFinish(L, tool, st, [deeperBox([0, 44, 44, 44.2])]))
      .toBeCloseTo(26.467, 3);
  });

  test("gap margin band g=6.33 + shallow sibling: priced", () => {
    // Interval proof band is g < dia - 0.02; at 6.33 the
    // face guard prices as today.
    const L = notchClip([6, 30, 0, 1], [14, 18, 38, 38], 88);
    L.est.islands![0]!.wall_gap_mm = 6.33;
    expect(estFinish(L, tool, st, [deeperBox([0, 44, 44, 44.2])]))
      .toBeCloseTo(26.467, 3);
  });

  test("smaller gap g=5.5, shallow E=0.2: est 0 (threshold dia-g)", () => {
    const L = notchClip([6, 30, 0, 1], [14, 18, 38, 38.5], 89);
    L.est.islands![0]!.wall_gap_mm = 5.5;
    expect(estFinish(L, tool, st, [deeperBox([0, 44, 44, 44.2])])).toBe(0);
  });

  test("generator: corner x39.45 flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } =
      flyNotchClip([14, 18, 39.45, 38], [4.55, 30, 0, 1]);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("generator: shallow strip E=0.2 + short island flies 0, est 0", () => {
    const { moves, skipped, estS } = flyNotchClip(
      [14, 18, 38, 38], [6, 30, 0, 1],
      [[0, 44], [44, 44], [44, 44.2], [0, 44.2]], [0, 44, 44, 44.2]);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("generator: shallow strip E=0.34 + short island flies 42, priced", () => {
    const { moves, estS } = flyNotchClip(
      [14, 18, 38, 38], [6, 30, 0, 1],
      [[0, 44], [44, 44], [44, 44.34], [0, 44.34]], [0, 44, 44, 44.34]);
    expect(moves).toBe(42);
    expect(estS).toBeCloseTo(26.467, 3);
  });

  test("generator: non-rect L shallow flies 0, est priced (residual)", () => {
    const { moves, skipped, estS } = flyNotchClip(
      [14, 18, 38, 38], [6, 30, 0, 1],
      [[0, 44], [44, 44], [44, 70], [40, 70], [40, 44.2], [0, 44.2]],
      [0, 44, 44, 70]);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBeCloseTo(26.467, 3);
  });
});

// Decision pin (v426facesharingshortisland, wallgapface §4.1
// re-primed): premise REFUTED on base ce75833 — the exact
// interval model (v426facesharingexact, ancestor of base)
// already zeroes the face-sharing forms. Census first-hand
// (probe ~/workspace/tmp-scratch/v426facesharingshortisland/
// probe.ts, EM6.35, L-notch gap 6, face y=44 x 44..0, clip
// [0,30,0,1]): notch quadrant / top strip / NE endpoint-touch
// / shallow-extent [0,44,44,44.2] all fly 0 clipped, est
// 0.000 (was 28.598 face-only); short island [14,18,38,38]
// clip [6,30,0,1] flies 46, est 26.467. Stored census: five
// bench jobs, 61 layers, 0 islands / 0 faces / 0 clips — no
// stored production exposure. Remaining bounds, pinned
// below: absent/bogus clip prices as today (old stored/hand
// records), and the short island + shallow-extent sibling
// flies 0 but prices 26.467 (sibling deeper extent is not a
// stored field — facesharingexact §4.2, owned by
// v426stepextentfield; re-pin on composition if it lands
// first). Cross-shift: wall_gap_clip_mm is relative along
// the face, so layout translation shifts bbox/face/start and
// carries the clip byte-identical — the proof must survive
// the shift, and a hostile clip must not invent a zero
// after it either.
describe("estFinish: face-sharing short-island decision pin", () => {
  test("cross-shift: translated face+clip still proves, short still prices", () => {
    const shifted = (L: PlanInputLayer): PlanInputLayer => ({
      ...L,
      est: {
        ...L.est,
        bbox_mm: [100, 50, 170, 120],
        islands: translateIslands(L.est.islands!, 100, 50),
      },
    });
    const long = shifted(notchClip());
    expect(long.est.islands![0]!.wall_gap_face_mm).toEqual([144, 94, 100, 94]);
    expect(long.est.islands![0]!.wall_gap_clip_mm).toEqual([0, 30, 0, 1]);
    expect(estFinish(long, tool, st, [deeperBox([100, 94, 144, 120])])).toBe(0);
    const short = shifted(shortClip());
    expect(short.est.islands![0]!.wall_gap_clip_mm).toEqual([6, 30, 0, 1]);
    expect(estFinish(short, tool, st, [deeperBox([100, 94, 144, 120])]))
      .toBeCloseTo(26.467, 3);
  });

  test("hostile clip values never invent a zero", () => {
    for (const clip of [
      [0, 30, 1e9, 1], // trim swallows the usable ring
      [0, 1e9, 0, 1], // interval past any face
      [0, 30, 0, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 30, 0, 1],
    ] as [number, number, number, number][]) {
      expect(estFinish(notchClip(clip), tool, st, [deeperNotch()]))
        .toBeCloseTo(28.598, 3);
    }
  });

  test("bogus face crossing the island + valid clip: priced as today", () => {
    const L = notchClip();
    L.est.islands![0]!.wall_gap_face_mm = [44, 28, 0, 28];
    expect(estFinish(L, tool, st, [deeperNotch()])).toBeCloseTo(28.598, 3);
  });

  test("shallow-extent sibling: long and short island est 0 (stepextentfield re-pin)", () => {
    // Sibling [0,44,44,44.2]: generator flies 0 in both forms
    // (§0 probe); interval proves long form; short form
    // re-pinned 26.467 -> 0 on composition with
    // v426stepextentfield (cohort A, §5): bbox extent proof
    // now zeroes the short shallow form too. Short notch
    // with a deep sibling still prices 26.467 (above).
    const shallow = deeperBox([0, 44, 44, 44.2]);
    expect(estFinish(notchClip(), tool, st, [shallow])).toBe(0);
    expect(estFinish(shortClip(), tool, st, [shallow])).toBe(0);
  });

  test("absent clip, NE endpoint-touch sibling: priced as today", () => {
    expect(estFinish(notchClip(null), tool, st, [deeperBox([44, 44, 70, 70])]))
      .toBeCloseTo(28.598, 3);
  });
});

// Sub-toolR wall_gap (wallgapphantom §4.3, v426wallgapsubr):
// 0.01 < wall_gap_mm < toolR - 0.01 cannot be rescued even by a
// step ring riding the wall. The finish k=0 ring's offset d
// from the wall is in [0, toolR] on every segment (uniform
// toolR; F13 step min(toolR, overcutDepth)), so at the closest
// wall/island pair the ring point is |d - g| from the island,
// and |d - g| < toolR - 0.01 for every d iff 0.01 < g <
// toolR - 0.01 — the ring clips whatever siblings exist, so
// neither known siblings nor the step guard are needed in that
// band. Measured §0 (battery_v426wallgapsubr_2026-12-10.log,
// EM6.35 toolR 3.175): generator flies 0 clipped at gap 2 /
// 3.16 with deeper / profile / notch / annular neighbours;
// boundary exact — gap 3.165 + deeper flies 34. Below the band
// the proof breaks: a hairline island (gap + thickness < 0.01)
// escapes the uniform ring (sliver gap 0.004 / width 0.001
// flies 26), so g <= 0.01 stays guarded as today. The bbox arm
// stays guarded too: a bbox gap only bounds the true gap above,
// so it cannot prove true > 0.01.
describe("estFinish: sub-toolR wall_gap zeroes unconditionally", () => {
  test("L-notch wall_gap 2, siblings unknown: est 0", () => {
    // Base: 28.598 phantom; generator flies 0 (pin below).
    expect(estFinish(notch(2), tool, st)).toBe(0);
  });

  test("L-notch wall_gap 2, deeper pocket in the notch: est 0", () => {
    // The guard's reaching arm prices today; the step ring
    // still clips at gap 2 (generator pin below).
    expect(estFinish(notch(2), tool, st, [deeperNotch()])).toBe(0);
  });

  test("L-notch wall_gap 2, qualifying sibling with no bbox: est 0", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(notch(2), tool, st, [tc])).toBe(0);
  });

  test("band top: wall_gap 3.16 zeroes unknown, 3.165 / 3.17 stay guarded", () => {
    // toolR - 0.01 = 3.165: at/above it a step ring riding the
    // wall clears the island (generator flies 34 at 3.165).
    expect(estFinish(notch(3.16), tool, st)).toBe(0);
    expect(estFinish(notch(3.165), tool, st, [deeperNotch()]))
      .toBeCloseTo(28.598, 3);
    expect(estFinish(notch(3.17), tool, st)).toBeCloseTo(28.598, 3);
  });

  test("band bottom: wall_gap 0.02 zeroes unknown, 0.01 / 0 stay guarded", () => {
    // Hairline escape needs gap + thickness < 0.01, so at
    // g <= 0.01 the unconditional proof does not fire.
    expect(estFinish(notch(0.02), tool, st)).toBe(0);
    expect(estFinish(notch(0.01), tool, st)).toBeCloseTo(28.598, 3);
    expect(estFinish(notch(0), tool, st)).toBeCloseTo(28.598, 3);
  });

  test("rect gap 2 + wall_gap 2, deeper sharing the wall: est 0", () => {
    const L: PlanInputLayer = {
      ...pocket(rectClip(2)), layer: "POCKET_D4.00", floor_z: 4, cut_depth: 4,
    };
    L.est = {
      ...L.est, depth_mm: 4,
      islands: [{ ...island(80, [58, 40, 78, 60]), wall_gap_mm: 2 }],
    };
    expect(estFinish(L, tool, st, [deeperRight()])).toBe(0);
    expect(estFinish(L, tool, st)).toBe(0);
  });

  test("bbox gap 2 without wall_gap: guard stands, priced as today", () => {
    // True gap could be a hairline at a reentrant wall — the
    // bbox arm cannot prove true > 0.01.
    const L: PlanInputLayer = {
      ...pocket(rectClip(2)), layer: "POCKET_D4.00", floor_z: 4, cut_depth: 4,
    };
    L.est = { ...L.est, depth_mm: 4 };
    expect(estFinish(L, tool, st, [deeperRight()])).toBeCloseTo(23.097, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(23.097, 3);
  });

  test("no layer bbox, wall_gap 2, siblings unknown: est 0", () => {
    const L = notch(2);
    const { bbox_mm: _drop, ...est } = L.est;
    expect(estFinish({ ...L, est }, tool, st)).toBe(0);
  });

  test("multi-loop unattributed wall_gap 2: priced as today", () => {
    // No loop to subtract from stored fields; other loops fly.
    expect(estFinish(notch(2, { loop_count: 2 }), tool, st, []))
      .toBeCloseTo(28.242, 3);
    expect(estFinish(notch(2, { loop_count: 2 }), tool, st))
      .toBeCloseTo(28.242, 3);
  });

  test("child_outers wall_gap 2: parent clipped, child contour included", () => {
    // v426childattrib composition as above: outside child is
    // not a host; parent 0 + child contour 2.605.
    const L = notch(2, {
      child_outers: [{
        bbox_mm: [58, 43, 72, 57], perimeter_mm: 43.982,
        shrink: 6.283, start_mm: [72, 50],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(2.605, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(2.605, 3);
  });

  test("degenerate island bbox wall_gap 2, siblings unknown: priced", () => {
    const L = notch(2);
    L.est.islands = [{
      perim_mm: 120, bbox_mm: [54, 18, 14, 38],
      start_mm: [54, 28], outward_mm: [1, 0], wall_gap_mm: 2,
    }];
    expect(estFinish(L, tool, st)).toBeCloseTo(28.598, 3);
  });
});

// Generator-level pins: sub-toolR gap flies 0 even with the
// rescuing neighbour; the 3.165 boundary flies; the hairline
// sliver below the band flies and must stay priced unknown.
function flyRectGap(
  gap: number,
  neighbour: "none" | "deeper-right",
  islandBox?: [number, number, number, number],
) {
  const dir = mkdtempSync(join(SCRATCH, `subr-gap${gap}-${neighbour}-`));
  DIRS.push(dir);
  const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const ib = islandBox ?? [60 - gap, 40, 80 - gap, 60] as [number, number, number, number];
  let ents = rect("POCKET_D4.00", 20, 20, 80, 80) + rect("POCKET_D4.00", ...ib);
  const layers: PlanInputLayer[] = [{
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, perimeter_mm: 240, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1,
      islands: [{ ...island(80, ib), wall_gap_mm: gap }],
    },
  }];
  if (neighbour === "deeper-right") {
    ents += rect("POCKET_D8.00", 80, 20, 140, 80);
    layers.push(deeperRight());
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: `subr-gap${gap}-${neighbour}`, config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
    estUnknown: estFinish(layers[0]!, tool, st),
  };
}

describe("generator hostile: sub-toolR wall_gap finish flies nothing", () => {
  test("rect gap 2 + deeper sharing the wall: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS, estUnknown } = flyRectGap(2, "deeper-right");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
    expect(estUnknown).toBe(0);
  });

  test("rect gap 3.165 + deeper: flies 34, est priced (boundary)", () => {
    const { moves, estS } = flyRectGap(3.165, "deeper-right");
    expect(moves).toBe(34);
    expect(estS).toBeCloseTo(23.097, 3);
  });

  test("hairline sliver gap 0.004: flies 26, est unknown priced", () => {
    // Below the band: gap + width 0.005 < 0.01 escapes the
    // uniform ring. Unknown siblings must price it; the
    // known-empty form prices too since v426hairlinisland
    // (hairline bound — measured fresh on the stacked tree).
    const { moves, estS, estUnknown } =
      flyRectGap(0.004, "none", [79.995, 40, 79.996, 60]);
    expect(moves).toBe(26);
    expect(estUnknown).toBeCloseTo(23.097, 3);
    expect(estS).toBeCloseTo(23.097, 3);
  });
});

// Hairline island escape (wallgapsubr §4.1, v426hairlinisland):
// the clip proof's premise "gap < dia - 0.01 => ring clips" is
// not monotone at the low end. The uniform ring sits toolR from
// the wall and clips only when it comes within toolR - 0.01 of
// the island; an island whose gap + thickness < 0.01 lies
// entirely inside that clearance band, so the ring passes
// behind it and the finish FLIES — but the guarded known-empty
// zero priced it 0. Measured §0 on base a0f3ee6 (battery
// battery_v426hairlinisland_2026-12-10.log, probes
// ~/workspace/tmp-scratch/v426hairlinisland/probe{,2}.ts, EM6.35
// feed 30 plunge 10, depth 8): sliver gap 0.004 / thickness
// 0.001 flies 26 moves, est known-empty 0 (unknown 20.609);
// hairline L strip gap 0.004 flies 41, est 0 (28.597); notch
// strip under the y=44 face gap 0.004 flies 30, est 0 (23.939,
// wall_gap arm — every bbox gap wide); notch L strip following
// both notch faces (bbox top gap 5, wall_gap 0.004) flies 36,
// est 0 (27.400, bbox arm — a bbox gap in the band cannot
// prove the true gap > 0.01). Boundary: sliver flies at gap
// 0.0085 + 0.001, clips at 0.009 + 0.001 (gap + thickness
// reaching 0.01); thick island clips at every gap 0..5.
// Bound: a recorded wall_gap_mm <= 0.01, or any bbox side gap
// <= 0.01, proves nothing — that island prices as today. The
// thick touching island over-prices (23.269 vs flown 0); that
// is the measured cost of not recording island thickness.
// Absent wall_gap_mm with a bbox gap in the band still zeroes
// (notch L strip, est 0): the classifier always emits
// wall_gap_mm, so that form is old/hand stored only — residual.
describe("estFinish: hairline island escapes the clip proof", () => {
  const sliver = (gap: number, wallGap?: number): PlanInputLayer => pocket({
    perimeter_mm: 240, depth_mm: 8, loop_count: 1,
    bbox_mm: [20, 20, 80, 80], island_count: 1,
    islands: [{
      perim_mm: 40.002, bbox_mm: [79.999 - gap, 40, 80 - gap, 60],
      start_mm: [80 - gap, 50], outward_mm: [1, 0],
      ...(wallGap !== undefined ? { wall_gap_mm: wallGap } : {}),
    }],
  });

  test("sliver gap 0.004 / thickness 0.001: priced, not zero", () => {
    // Generator flies 26 moves (pin below). Base est 0.
    expect(estFinish(sliver(0.004, 0.004), tool, st, [])).toBeCloseTo(20.609, 3);
  });

  test("sliver without wall_gap_mm: bbox gap 0.004 proves nothing", () => {
    expect(estFinish(sliver(0.004), tool, st, [])).toBeCloseTo(20.609, 3);
  });

  test("sliver boundary: gap 0.011 / 0.02 clips, zero stands", () => {
    // Gap + thickness past 0.01: generator clips (0 moves).
    for (const g of [0.011, 0.02]) {
      expect(estFinish(sliver(g, g), tool, st, [])).toBe(0);
    }
  });

  test("hairline L strip gap 0.004: priced, not zero", () => {
    const L = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1,
      islands: [{
        perim_mm: 160, bbox_mm: [20.004, 20.004, 60, 60],
        start_mm: [60, 30], outward_mm: [1, 0], wall_gap_mm: 0.004,
      }],
    });
    // Generator flies 41 moves (§0). Base est 0.
    expect(estFinish(L, tool, st, [])).toBeCloseTo(28.597, 3);
  });

  test("notch strip wall_gap 0.004, bbox gaps wide: priced", () => {
    const L = notch(0.004);
    L.est.islands = [{
      perim_mm: 50.002, bbox_mm: [14, 43.995, 39, 43.996],
      start_mm: [39, 43.996], outward_mm: [1, 0], wall_gap_mm: 0.004,
    }];
    // Generator flies 30 moves (§0). Base est 0 (wall_gap arm).
    expect(estFinish(L, tool, st, [])).toBeCloseTo(23.939, 3);
  });

  test("notch L strip bbox top gap 5, wall_gap 0.004: priced", () => {
    const L = notch(0.004);
    L.est.islands = [{
      perim_mm: 102, bbox_mm: [14, 43.995, 43.996, 65],
      start_mm: [43.996, 54], outward_mm: [1, 0], wall_gap_mm: 0.004,
    }];
    // Generator flies 36 moves (pin below). Base est 0 (bbox arm).
    expect(estFinish(L, tool, st, [])).toBeCloseTo(27.400, 3);
  });

  test("notch L strip without wall_gap_mm: zero stands (residual)", () => {
    // Decision pin: bbox gap 5 in the band, no recorded true
    // gap — indistinguishable from a thick island at gap 5 in
    // stored fields. Classifier-emitted records always carry
    // wall_gap_mm; old/hand stored form only.
    const L = notch();
    L.est.islands = [{
      perim_mm: 102, bbox_mm: [14, 43.995, 43.996, 65],
      start_mm: [43.996, 54], outward_mm: [1, 0],
    }];
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("wall_gap boundary: 0.01 priced, 0.011 zero stands", () => {
    expect(estFinish(notch(0.01), tool, st, [])).toBeCloseTo(28.598, 3);
    expect(estFinish(notch(0.011), tool, st, [])).toBe(0);
    expect(estFinish(notch(0.02), tool, st, [])).toBe(0);
  });

  test("thick touching island: over-prices, never false-zeroes", () => {
    // Generator flies 0 (pin below); the bound prices the full
    // contour because thickness is not recorded.
    const L = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [60, 40, 80, 60],
        start_mm: [80, 50], outward_mm: [1, 0], wall_gap_mm: 0,
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(23.269, 3);
  });

  test("hairline island beside a proving island: zero stands", () => {
    // The block is per island: the gap-5 island still proves
    // the loop clipped whole.
    const L = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 2,
      islands: [
        {
          perim_mm: 40.002, bbox_mm: [79.995, 40, 79.996, 60],
          start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
        },
        island(80, [25, 40, 45, 60]),
      ],
    });
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("invalid wall_gap_mm does not block the bbox proof", () => {
    // Negative / NaN is no signal (bogus-record trust model is
    // its own line); the bbox gap 5 proof stands as today.
    for (const g of [-1, Number.NaN]) {
      const L = pocket({
        ...rectClip(5),
        islands: [{ ...island(80, [55, 40, 75, 60]), wall_gap_mm: g }],
      });
      expect(estFinish(L, tool, st, [])).toBe(0);
    }
  });
});

// Generator-level pins: the hairline forms fly, the thick
// touching form clips — est must price the first two and may
// over-price (never zero) the third under the bound.
function flyHairline(
  name: string,
  ents: [number, number][][],
  layer: PlanInputLayer,
) {
  const dir = mkdtempSync(join(SCRATCH, "hairline-" + name + "-"));
  DIRS.push(dir);
  const poly = (pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\nPOCKET_D8.00\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents.map(poly).join("")}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "hairline-" + name, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
    layers: [layer],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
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
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layer, tool, st, []),
  };
}

describe("generator hostile: hairline finish flies, est prices it", () => {
  test("sliver gap 0.004: flies 26, est priced", () => {
    const layer = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1,
      islands: [{
        perim_mm: 40.002, bbox_mm: [79.995, 40, 79.996, 60],
        start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
      }],
    });
    const { moves, skipped, estS } = flyHairline("sliver", [
      [[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]],
      [[79.995, 40], [79.996, 40], [79.996, 60], [79.995, 60], [79.995, 40]],
    ], layer);
    expect(moves).toBe(26);
    expect(skipped).not.toContain("finish_clipped_by_island");
    expect(estS).toBeCloseTo(20.609, 3);
  });

  test("notch L strip wall_gap 0.004: flies 36, est priced", () => {
    const layer = notch(0.004);
    layer.est.islands = [{
      perim_mm: 102, bbox_mm: [14, 43.995, 43.996, 65],
      start_mm: [43.996, 54], outward_mm: [1, 0], wall_gap_mm: 0.004,
    }];
    const { moves, skipped, estS } = flyHairline("notch-l", [
      [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44], [0, 0]],
      [[14, 43.995], [43.996, 43.995], [43.996, 65], [43.995, 65],
       [43.995, 43.996], [14, 43.996], [14, 43.995]],
    ], layer);
    expect(moves).toBe(36);
    expect(skipped).not.toContain("finish_clipped_by_island");
    expect(estS).toBeCloseTo(27.400, 3);
  });

  test("thick touching island: flies 0 clipped, est over-prices", () => {
    const layer = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [60, 40, 80, 60],
        start_mm: [80, 50], outward_mm: [1, 0], wall_gap_mm: 0,
      }],
    });
    const { moves, skipped, estS } = flyHairline("thick-touching", [
      [[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]],
      [[60, 40], [80, 40], [80, 60], [60, 60], [60, 40]],
    ], layer);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBeCloseTo(23.269, 3);
  });
});

// Arc proving wall (wallgapface §4.2, v426arcwallface): the
// proving wall is an arc/circle/poly, so no line face was
// emitted and the reaching guard priced whenever a qualifying
// sibling reached within a diameter of the island. Measured
// §0 (probe ~/workspace/tmp-scratch/v426arcwallface/probe.ts,
// EM6.35 depth 8, circular pocket R30 c(35,35), island R10
// c(49,35), east wall_gap 6, proving point (65,35)): deeper
// pocket west of the island [25,25,39,45] flies 0 +
// finish_clipped_by_island, base est 18.694 phantom; an
// annular deeper pocket around the proving arc (R40 outer /
// R30 island) also flies 0 in this form, but its bbox covers
// the proving point and a shared-arc step edge cannot be
// ruled out from stored fields, so it must still price. The
// classifier now emits the tangent segment at the proving
// point as wall_gap_face_mm; the estimator's face guard
// (above) already narrows on any such segment.
const TANGENT: [number, number, number, number] = [65, 34, 65, 36];
const arcFace = (face: [number, number, number, number] | null = TANGENT) => ({
  ...pocket({
    perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
    bbox_mm: [5, 5, 65, 65], island_count: 1,
    islands: [{
      perim_mm: 62.832, bbox_mm: [39, 25, 59, 45],
      start_mm: [59, 35], outward_mm: [1, 0], wall_gap_mm: 6,
      ...(face !== null ? { wall_gap_face_mm: face } : {}),
    }],
  }),
  floor_z: 2,
});

describe("estFinish: arc proving-wall tangent face narrows the step guard", () => {
  test("deeper pocket west of the island, away from the tangent: est 0", () => {
    // Base (no face): 18.694 phantom, generator flies 0 (pin below).
    expect(estFinish(arcFace(null), tool, st, [deeperBox([25, 25, 39, 45])]))
      .toBeCloseTo(18.694, 3);
    expect(estFinish(arcFace(), tool, st, [deeperBox([25, 25, 39, 45])])).toBe(0);
  });

  test("annular deeper pocket covering the proving point: priced as today", () => {
    expect(estFinish(arcFace(), tool, st, [deeperBox([-5, -5, 75, 75])]))
      .toBeCloseTo(18.694, 3);
  });

  test("east strip covering the tangent segment: priced as today", () => {
    expect(estFinish(arcFace(), tool, st, [deeperBox([60, 25, 70, 45])]))
      .toBeCloseTo(18.694, 3);
  });

  test("bogus tangent (far from the island): reaching guard, priced as today", () => {
    expect(estFinish(arcFace([5, 34, 5, 36]), tool, st, [deeperBox([25, 25, 39, 45])]))
      .toBeCloseTo(18.694, 3);
  });
});

function flyArc(neighbour: "west" | "annular") {
  const dir = mkdtempSync(join(SCRATCH, "arcface-" + neighbour + "-"));
  DIRS.push(dir);
  const circ = (layer: string, x: number, y: number, r: number) =>
    `  0\nCIRCLE\n  8\n${layer}\n 10\n${x}\n 20\n${y}\n 40\n${r}\n`;
  const poly = (layer: string, pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  let ents = circ("POCKET_D8.00", 35, 35, 30) + circ("POCKET_D8.00", 49, 35, 10);
  const layers: PlanInputLayer[] = [arcFace()];
  if (neighbour === "west") {
    ents += poly("POCKET_D12.00", [[25, 25], [39, 25], [39, 45], [25, 45]]);
    layers.push(sibling("POCKET_D12.00", "pocket", [25, 25, 39, 45],
      { floor_z: 0, cut_depth: 12 }));
  } else {
    ents += circ("POCKET_D12.00", 35, 35, 40) + circ("POCKET_D12.00", 35, 35, 30);
    layers.push(sibling("POCKET_D12.00", "pocket", [-5, -5, 75, 75],
      { floor_z: 0, cut_depth: 12 }));
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "arcface-" + neighbour, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: arc proving-wall finish flies nothing", () => {
  test("deeper pocket west of the island: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyArc("west");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("annular deeper pocket: flies 0 here, est priced as today", () => {
    const { moves, skipped, estS } = flyArc("annular");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBeCloseTo(18.694, 3);
  });
});

// Arc face neighbours carry no clip interval (facesharingexact
// §4.3, v426arcclipinterval): the proving face is a line but
// its neighbours are tangent convex arcs (filleted corners),
// so no wall_gap_clip_mm is emitted and the face guard prices
// a face-sharing sibling as today. Measured §0
// (battery_v426arcclipinterval_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426arcclipinterval/probe3.ts,
// EM6.35 toolR 3.175, gap 6): rounded rect 70x70 R10, top
// face (60,70)->(10,70), deeper top strip [0,70,70,90]
// sharing the face — island [11,58,59,64] attaining t 1..49
// flies 0 + finish_clipped_by_island, base est 26.655 (the
// shared interval shortened by toolR at each end,
// t 3.175..46.825, leaves attaining island on the uniform
// ring tail; the arc neighbours' ring joins sit at the face
// ends, trim 0); island [15,58,55,64] attaining t 5..45
// flies 46, est 25.589 — the interval decides, and the
// transition-corner distance is the boundary (x14 attaining
// t 4..46 clips: corner hypot(0.825, 2.825) = 2.943 <
// toolR - 0.01). One arc neighbour (east fillet R10, west
// sharp, face (60,70)->(0,70), trims [0,1]): x11 flies 0
// est 26.466, x15 flies 38. Arc/circle proving wall: no
// interval can prove there — a whole-arc step edge rescues
// (R15 annular deeper flies 10, est 9.501) while a partial
// arc share never overcuts (step_overcutOffsets arcs are
// whole-or-never) and the R30 annular form flies 0 (5 deg
// chord sagitta 0.029 > the 0.02 boundary tolerance);
// stored bbox fields cannot distinguish, so that form
// prices as today (decision pin in island_wall_gap.test.ts).
// Base bug pinned below: face + UNKNOWN siblings zeroed even
// the rescued form (estUnknown 0, flown 46) —
// stepPossibleOnFace never checked siblings === undefined.
const ARC_SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426arcclipinterval");
const roundedArc = (
  isl: [number, number, number, number],
  clip: [number, number, number, number] | null,
  face: [number, number, number, number] = [60, 70, 10, 70],
  perimeter = 262.832,
): PlanInputLayer => ({
  layer: "POCKET_D8.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 8, floor_z: 2,
  est: {
    perimeter_mm: perimeter, depth_mm: 8, loop_count: 1,
    bbox_mm: [0, 0, 70, 70], island_count: 1,
    islands: [{
      perim_mm: 2 * ((isl[2] - isl[0]) + (isl[3] - isl[1])),
      bbox_mm: isl, start_mm: [isl[2], 61], outward_mm: [1, 0],
      wall_gap_mm: 6, wall_gap_face_mm: face,
      ...(clip !== null ? { wall_gap_clip_mm: clip } : {}),
    }],
  },
});
const topStrip = () =>
  sibling("POCKET_D12.00", "pocket", [0, 70, 70, 90], { floor_z: 0 });

describe("estFinish: arc-neighbour clip interval proves past the shortened step", () => {
  test("rounded R10 wide island, face-sharing sibling: est 0", () => {
    // Base: 26.655 phantom, generator flies 0 (pin below).
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 0, 0]), tool, st, [topStrip()]))
      .toBe(0);
  });

  test("rounded R10 narrow island inside shortened step: priced", () => {
    // Attaining t 5..45 inside t 3.175..46.825, flies 46.
    expect(estFinish(roundedArc([15, 58, 55, 64], [5, 45, 0, 0]), tool, st, [topStrip()]))
      .toBeCloseTo(25.589, 3);
  });

  test("one arc neighbour, trims [0,1]: wide est 0, narrow priced", () => {
    const face: [number, number, number, number] = [60, 70, 0, 70];
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 0, 1], face, 260), tool, st, [topStrip()]))
      .toBe(0);
    expect(estFinish(roundedArc([15, 58, 55, 64], [5, 45, 0, 1], face, 260), tool, st, [topStrip()]))
      .toBeCloseTo(25.401, 3);
  });

  test("unknown siblings: wide interval proves, narrow prices", () => {
    // Maximal shortened step interval [toolR, faceLen-toolR]
    // still leaves attaining t 1..49 on the uniform tail.
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 0, 0]), tool, st)).toBe(0);
    expect(estFinish(roundedArc([15, 58, 55, 64], [5, 45, 0, 0]), tool, st))
      .toBeCloseTo(25.589, 3);
  });

  test("qualifying sibling with no bbox: wide interval proves", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 0, 0]), tool, st, [tc])).toBe(0);
  });

  test("partial face share: attaining past the shared interval est 0", () => {
    // Sibling bbox clips the face to t 0..30 (x 60..30), step
    // t 3.175..26.825; attaining t 1..49 lies past it.
    const partial = sibling("POCKET_D12.00", "pocket", [30, 70, 70, 90], { floor_z: 0 });
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 0, 0]), tool, st, [partial])).toBe(0);
  });

  test("sibling touching only the arc-end face endpoint: est 0", () => {
    const east = sibling("POCKET_D12.00", "pocket", [60, 60, 90, 90], { floor_z: 0 });
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 0, 0]), tool, st, [east])).toBe(0);
  });

  test("absent clip: face-sharing priced as today, never invented", () => {
    expect(estFinish(roundedArc([11, 58, 59, 64], null), tool, st, [topStrip()]))
      .toBeCloseTo(26.655, 3);
  });

  test("absent clip + unknown siblings: priced, never false-zero", () => {
    // Base: estUnknown 0 on the rescued form that flies 46.
    expect(estFinish(roundedArc([15, 58, 55, 64], null), tool, st))
      .toBeCloseTo(25.589, 3);
  });

  test("bogus clip records: priced as today", () => {
    for (const clip of [
      [49, 1, 0, 0], [1, 51, 0, 0], [-1, 49, 0, 0],
      [1, 49, -1, 0], [1, 49, 0, Number.NaN],
    ] as [number, number, number, number][]) {
      expect(estFinish(roundedArc([11, 58, 59, 64], clip), tool, st, [topStrip()]))
        .toBeCloseTo(26.655, 3);
    }
  });

  test("trim covering the attaining interval: priced as today", () => {
    // Trims 8 per toolR push the usable ring interval to
    // t 25.4..24.6 — empty, proves nothing.
    expect(estFinish(roundedArc([11, 58, 59, 64], [1, 49, 8, 8]), tool, st, [topStrip()]))
      .toBeCloseTo(26.655, 3);
  });
});

// Generator-level pins: rounded R10 wide flies 0 and the
// interval est must agree; narrow flies 46 and stays priced.
function flyRoundedArc(x: number, clip: [number, number, number, number]) {
  mkdirSync(ARC_SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(ARC_SCRATCH, `roundR10-x${x}-`));
  DIRS.push(dir);
  const b = Math.tan(Math.PI / 8);
  const pts: [number, number][] = [[10, 0], [60, 0], [70, 10], [70, 60], [60, 70], [10, 70], [0, 60], [0, 10]];
  const bulges = [0, b, 0, b, 0, b, 0, b];
  const poly = (layer: string, pp: [number, number][], bb?: number[]) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pp.length}\n 70\n1\n` +
    pp.map(([px, py], i) => ` 10\n${px}\n 20\n${py}\n` +
      (bb && bb[i] ? ` 42\n${bb[i]}\n` : "")).join("");
  const isl: [number, number, number, number] = [x, 58, 70 - x, 64];
  const ents = poly("POCKET_D8.00", pts, bulges) +
    poly("POCKET_D8.00", [[isl[0], isl[1]], [isl[2], isl[1]], [isl[2], isl[3]], [isl[0], isl[3]]]) +
    poly("POCKET_D12.00", [[0, 70], [70, 70], [70, 90], [0, 90]]);
  const layers: PlanInputLayer[] = [roundedArc(isl, clip), topStrip()];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: `roundR10-x${x}`, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: arc-neighbour interval vs flown finish", () => {
  test("rounded R10 wide island: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyRoundedArc(11, [1, 49, 0, 0]);
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("rounded R10 narrow island: flies 46, est priced", () => {
    const { moves, estS } = flyRoundedArc(15, [5, 45, 0, 0]);
    expect(moves).toBe(46);
    expect(estS).toBeCloseTo(25.589, 3);
  });
});

// Arc proving-wall sweep/extent (arcclipinterval §4.1,
// v426arcsweepextent): the tangent face cannot tell a
// deeper sibling sharing the whole proving arc (annular
// R15 flies 10 — the only share that overcuts, arcs being
// whole-or-never in stepOvercutOffsets) from one covering
// only the proving point (east strip / east sector / NE
// sector fly 0 clipped at R15 and R30, base est priced
// 10.333 / 18.694). The classifier now emits
// wall_gap_arc_mm [cx, cy, r, a0Deg, sweepDeg]; the
// estimator proves the partial share when a >1 mm run of
// arc lies outside every qualifying sibling bbox (those
// samples cannot lie on a deeper boundary, so the arc
// never overcuts and the uniform ring clips at
// |gap - toolR| < toolR - 0.01). A sibling covering the
// whole arc still prices, whatever the radius: R22+
// annular chords at 5 degrees sag past the 0.02 boundary
// tolerance and fly 0 (R21 flies 10, R22/R25/R30/R40 fly
// 0), but a fine-poly (2 degree) annular sibling at R30
// flies 10 with the identical bbox — chord-sagitta
// no-fire is not provable from stored fields and stays
// priced (decision pin below). Measured §0 (battery
// _v426arcsweepextent_2026-12-10.log, probes
// ~/workspace/tmp-scratch/v426arcsweepextent/probe{,2}.ts,
// EM6.35 gap 6).
const arcSweep = (
  R: number,
  arc: [number, number, number, number, number] | null,
  wallGap = 6,
) => {
  const r = R / 3;
  const cx = 50 + R - r - 6;
  return {
    ...pocket({
      perimeter_mm: +(2 * Math.PI * R).toFixed(3), depth_mm: 8, loop_count: 1,
      bbox_mm: [50 - R, 50 - R, 50 + R, 50 + R] as [number, number, number, number],
      island_count: 1,
      islands: [{
        perim_mm: +(2 * Math.PI * r).toFixed(3),
        bbox_mm: [cx - r, 50 - r, cx + r, 50 + r] as [number, number, number, number],
        start_mm: [cx + r, 50] as [number, number], outward_mm: [1, 0] as [number, number],
        wall_gap_mm: wallGap,
        wall_gap_face_mm: [50 + R, 49, 50 + R, 51] as [number, number, number, number],
        ...(arc !== null ? { wall_gap_arc_mm: arc } : {}),
      }],
    }),
    floor_z: 2,
  };
};
const ARC30: [number, number, number, number, number] = [50, 50, 30, 0, 360];
const ARC15: [number, number, number, number, number] = [50, 50, 15, 0, 360];

describe("estFinish: proving-arc extent proves the partial share", () => {
  test("R30 east strip covering only the tangent: est 0 (flies 0)", () => {
    expect(estFinish(arcSweep(30, ARC30), tool, st, [deeperBox([75, 40, 90, 60])])).toBe(0);
  });

  test("R30 east sector / NE sector partial share: est 0 (flies 0)", () => {
    expect(estFinish(arcSweep(30, ARC30), tool, st, [deeperBox([50, 10, 90, 90])])).toBe(0);
    expect(estFinish(arcSweep(30, ARC30), tool, st, [deeperBox([50, 50, 90, 90])])).toBe(0);
  });

  test("R15 east strip partial share: est 0 (flies 0)", () => {
    expect(estFinish(arcSweep(15, ARC15), tool, st, [deeperBox([60, 40, 75, 60])])).toBe(0);
  });

  test("R15 annular whole-arc share: priced (flies 10)", () => {
    expect(estFinish(arcSweep(15, ARC15), tool, st, [deeperBox([25, 25, 75, 75])]))
      .toBeCloseTo(10.333, 3);
  });

  test("R30 annular covering the arc: priced (sagitta decision pin)", () => {
    // Circle-annular flies 0 here (5 degree chords sag
    // 0.029 > 0.02), fine-poly annular flies 10, same bbox:
    // priced as today, never invented (generator pins below).
    expect(estFinish(arcSweep(30, ARC30), tool, st, [deeperBox([10, 10, 90, 90])]))
      .toBeCloseTo(18.694, 3);
  });

  test("joint east+west halves covering the arc: priced (flies 10 at R15)", () => {
    const west = sibling("POCKET_D14.00", "pocket", [25, 25, 50, 75],
      { floor_z: 0, cut_depth: 14 });
    expect(estFinish(arcSweep(15, ARC15), tool, st,
      [deeperBox([50, 25, 75, 75]), west])).toBeCloseTo(10.333, 3);
  });

  test("unknown siblings: priced, never assumed partial", () => {
    expect(estFinish(arcSweep(30, ARC30), tool, st)).toBeCloseTo(18.694, 3);
  });

  test("qualifying sibling with no bbox: priced", () => {
    const tc = sibling("THROUGH_CUT", "profile", null);
    expect(estFinish(arcSweep(30, ARC30), tool, st, [tc])).toBeCloseTo(18.694, 3);
  });

  test("absent arc record (old stored): tangent guard prices as today", () => {
    expect(estFinish(arcSweep(30, null), tool, st, [deeperBox([75, 40, 90, 60])]))
      .toBeCloseTo(18.694, 3);
  });

  test("bogus arc records fall back to the tangent guard: priced", () => {
    for (const arc of [
      [50, 50, Number.NaN, 0, 360],
      [50, 50, -30, 0, 360], // negative radius
      [50, 50, 30, 0, 0], // empty sweep
      [50, 50, 30, 0, 720], // sweep past a circle
      [0, 0, 30, 0, 360], // face midpoint not on the arc
      [50, 50, 10, 0, 360], // radius does not reach the face
      [50, 50, 30, 80, 20], // face angle outside the sweep
      [50, 50, 1e9, 0, 360], // huge radius
    ] as [number, number, number, number, number][]) {
      expect(estFinish(arcSweep(30, arc), tool, st, [deeperBox([75, 40, 90, 60])]))
        .toBeCloseTo(18.694, 3);
    }
  });

  test("gap margin band: wall_gap 6.33 priced, 6.32 zeroes on partial", () => {
    // dia - 0.02 = 6.33: inside the band the proof stands
    // down (generator boundary dia - 0.01 = 6.34). Island
    // bbox gap = g so the recorded gap stays consistent
    // with the bbox bound and the face distance
    // (boguswallgap / validFace guards).
    const band = (g: number) => {
      const L = arcSweep(30, ARC30, g);
      L.est.islands![0]!.bbox_mm = [60 - g, 40, 80 - g, 60];
      return L;
    };
    expect(estFinish(band(6.33), tool, st, [deeperBox([75, 40, 90, 60])]))
      .toBeCloseTo(18.694, 3);
    expect(estFinish(band(6.32), tool, st, [deeperBox([75, 40, 90, 60])]))
      .toBe(0);
  });

  test("concave bite arc, east strip partial: est 0 (flies 0)", () => {
    const L = {
      ...pocket({
        perimeter_mm: 297.124, depth_mm: 8, loop_count: 1,
        bbox_mm: [0, 0, 70, 70] as [number, number, number, number],
        island_count: 1,
        islands: [{
          perim_mm: 80, bbox_mm: [29, 25, 49, 45] as [number, number, number, number],
          start_mm: [49, 35] as [number, number], outward_mm: [1, 0] as [number, number],
          wall_gap_mm: 6,
          wall_gap_face_mm: [55, 34, 55, 36] as [number, number, number, number],
          wall_gap_arc_mm: [70, 35, 15, 90, 180] as [number, number, number, number, number],
        }],
      }),
      floor_z: 2,
    };
    expect(estFinish(L, tool, st, [deeperBox([55, 25, 75, 45])])).toBe(0);
    // Sibling covering the whole bite arc bbox: priced as today.
    expect(estFinish(L, tool, st, [deeperBox([55, 20, 90, 50])]))
      .toBeCloseTo(27.076, 3);
  });

  test("sweep 270 arc, east strip partial: est 0", () => {
    const L = {
      ...pocket({
        perimeter_mm: 183.8, depth_mm: 8, loop_count: 1,
        bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
        island_count: 1,
        islands: [{
          perim_mm: 31.416, bbox_mm: [64, 45, 74, 55] as [number, number, number, number],
          start_mm: [74, 50] as [number, number], outward_mm: [1, 0] as [number, number],
          wall_gap_mm: 6,
          wall_gap_face_mm: [80, 49, 80, 51] as [number, number, number, number],
          wall_gap_arc_mm: [50, 50, 30, 225, 270] as [number, number, number, number, number],
        }],
      }),
      floor_z: 2,
    };
    expect(estFinish(L, tool, st, [deeperBox([75, 40, 90, 60])])).toBe(0);
    expect(estFinish(L, tool, st)).toBeCloseTo(16.295, 3);
  });

  test("small convex arc r2 <= toolR: priced (offset arc vanishes)", () => {
    const L = {
      ...pocket({
        perimeter_mm: 280, depth_mm: 8, loop_count: 1,
        bbox_mm: [0, 0, 70, 70] as [number, number, number, number],
        island_count: 1,
        islands: [{
          perim_mm: 24.68, bbox_mm: [51, 51, 57.17, 57.17] as [number, number, number, number],
          start_mm: [57.17, 54] as [number, number], outward_mm: [1, 0] as [number, number],
          wall_gap_mm: 6,
          wall_gap_face_mm: [62.121, 60.707, 60.707, 62.121] as [number, number, number, number],
          wall_gap_arc_mm: [60, 60, 2, 0, 90] as [number, number, number, number, number],
        }],
      }),
      floor_z: 2,
    };
    expect(estFinish(L, tool, st, [deeperBox([61.5, 59, 70, 70])]))
      .toBeCloseTo(22.260, 3);
  });
});

// Generator-level pins for the arc-extent model: partial
// share flies 0, whole-arc annular R15 flies, R30 annular
// circle chords fly 0 while fine-poly chords fly — the
// priced decision pin's two sides.
function flyArcSweep(R: number, neighbour: "east-strip" | "annular" | "annular-poly2") {
  const dir = mkdtempSync(join(SCRATCH, `arcsweep${R}-${neighbour}-`));
  DIRS.push(dir);
  const circ = (layer: string, x: number, y: number, r: number) =>
    `  0\nCIRCLE\n  8\n${layer}\n 10\n${x}\n 20\n${y}\n 40\n${r}\n`;
  const poly = (layer: string, pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const r = R / 3;
  const cx = 50 + R - r - 6;
  let ents = circ("POCKET_D8.00", 50, 50, R) + circ("POCKET_D8.00", cx, 50, r);
  const layers: PlanInputLayer[] = [arcSweep(R, [50, 50, R, 0, 360])];
  if (neighbour === "east-strip") {
    ents += poly("POCKET_D12.00", [[50 + R - 5, 40], [50 + R + 10, 40],
      [50 + R + 10, 60], [50 + R - 5, 60]]);
    layers.push(sibling("POCKET_D12.00", "pocket", [50 + R - 5, 40, 50 + R + 10, 60],
      { floor_z: 0, cut_depth: 12 }));
  } else if (neighbour === "annular") {
    ents += circ("POCKET_D12.00", 50, 50, R + 10) + circ("POCKET_D12.00", 50, 50, R);
    layers.push(sibling("POCKET_D12.00", "pocket", [40 - R, 40 - R, 60 + R, 60 + R],
      { floor_z: 0, cut_depth: 12 }));
  } else {
    const ring = (rad: number): [number, number][] => Array.from({ length: 180 }, (_, i) => {
      const a = (i * 2 * Math.PI) / 180;
      return [50 + rad * Math.cos(a), 50 + rad * Math.sin(a)];
    });
    ents += poly("POCKET_D12.00", ring(R + 10)) + poly("POCKET_D12.00", ring(R));
    layers.push(sibling("POCKET_D12.00", "pocket", [40 - R, 40 - R, 60 + R, 60 + R],
      { floor_z: 0, cut_depth: 12 }));
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: `arcsweep${R}-${neighbour}`, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: arc extent vs flown finish", () => {
  test("R15 east strip partial: flies 0 clipped, est 0", () => {
    const { moves, skipped, estS } = flyArcSweep(15, "east-strip");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBe(0);
  });

  test("R15 annular whole arc: flies 10, est priced", () => {
    const { moves, estS } = flyArcSweep(15, "annular");
    expect(moves).toBe(10);
    expect(estS).toBeCloseTo(10.333, 3);
  });

  test("R30 annular circle chords: flies 0, est priced (decision)", () => {
    const { moves, skipped, estS } = flyArcSweep(30, "annular");
    expect(moves).toBe(0);
    expect(skipped).toContain("finish_clipped_by_island");
    expect(estS).toBeCloseTo(18.694, 3);
  }, 30000);

  test("R30 annular fine-poly chords: flies 10, est priced", () => {
    const { moves, estS } = flyArcSweep(30, "annular-poly2");
    expect(moves).toBe(10);
    expect(estS).toBeCloseTo(18.694, 3);
  }, 30000);
});
