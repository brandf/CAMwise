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

  test("child_outers present: priced, child contour included", () => {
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
