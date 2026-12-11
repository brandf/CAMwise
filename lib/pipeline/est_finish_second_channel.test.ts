// Second-channel attaining-interval record
// (v426secondchannelrecord, stepcornerchannel §4.1/§4.2/§4.5):
// wall_gap_clip_mm records only the proving (narrowest)
// channel. A second sub-dia channel on another face clips
// while a sibling step edge rescues the proving channel, and
// the estimator prices the phantom because no record names
// the second face/gap/attaining interval.
//
// Census §0 on base 5f4baaf (probes ~/workspace/tmp-scratch/
// v426secondchannelrecord/probe{,2,4}.ts, EM6.35):
//   rect corner both-sibling, classifier-shaped record
//     (gap/face/clip present): gaps 4.5+5.5 est 0 already —
//     the first face's step-transition corner encodes the
//     south gap (attaining t 5.5..25.5, transition d 2.633);
//     5/5 est 0 / flies 0, 5.5/5.5 + 5/6 + 6/5 priced /
//     fly 38, 6/6 priced / flies 38. The premise's rect
//     phantom is the hand/stored record WITHOUT the clip
//     (22.734, stepcornerchannel's census record).
//   partial-share south sibling, gaps 6/6 (south sibling
//     [50,-40,80,20] reaches the corner but its step
//     transition at x53.175 sits 2.93 from the island SW
//     corner): generator flies 0 clipped, est 22.734; full
//     south sibling flies 38, est 22.734. First-face record
//     identical in both — only a second-channel (south)
//     attaining interval separates them.
//   non-rect notch host (20,20)(80,20)(80,80)(20,80)
//     (20,55)(45,55)(45,40)(20,40), staircase island east
//     gap 4.5 attaining y50..65, west tab gap 5.5 to the
//     notch face x45: east sibling only, generator flies 0,
//     est 26.067; legit twin (west gap 10, identical first
//     record gap 4.5 / face [80,20,80,80] / clip [30,45,1,1])
//     flies 48, est 26.067. West-share sibling also flies 0
//     (step transition on the notch face). Planner admits no
//     finish on either twin (min_width fold), so exposure is
//     stored/hand plans + estimator consistency.
// Fix shape: classifier emits wall_gap2_mm /
// wall_gap2_face_mm / wall_gap2_clip_mm for the narrowest
// non-proving, non-collinear line face; the estimator runs
// the same channel proof (face guard + attaining interval)
// on the second channel. Absent second record (old stored)
// prices byte-identical; hostile second values never invent
// a zero; a hairline first gap still blocks every proof.
//
// Run: bun test lib/pipeline/est_finish_second_channel.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estFinish,
  toolplanSettings,
  makeEndmill,
  type PlanInputLayer,
} from "./toolplan.ts";
import { translateIslands } from "./nested_bbox.ts";
import { islandWallGapSecondMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.375, 0.25, 0.1875],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
const tool = (dia: number) => makeEndmill(dia, st);

type Bbox = [number, number, number, number];
type Second = {
  wall_gap2_mm?: number;
  wall_gap2_face_mm?: Bbox;
  wall_gap2_clip_mm?: Bbox;
};
function host(opts: {
  island: Bbox;
  gap: number;
  face: Bbox;
  clip?: Bbox | null;
  area?: number;
  perim?: number;
  second?: Second;
}): PlanInputLayer {
  const isl = opts.island;
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: opts.area ?? 3600,
      min_width_mm: opts.gap,
      perimeter_mm: opts.perim ?? 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: null,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{ perim_mm: opts.perim ?? 240, shrink: 8, collapse_mm: 30, notches: [] }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: isl,
        start_mm: [isl[2], (isl[1] + isl[3]) / 2], outward_mm: [1, 0],
        wall_gap_mm: opts.gap,
        wall_gap_face_mm: opts.face,
        ...(opts.clip ? { wall_gap_clip_mm: opts.clip } : {}),
        ...(opts.second ?? {}),
        loop_index: 0,
      }],
    },
  } as PlanInputLayer;
}
function sibling(name: string, bbox: Bbox): PlanInputLayer {
  return {
    layer: name, operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]),
      perimeter_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
      min_width_mm: Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1]),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{
        perim_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
        shrink: 8, collapse_mm: 30, notches: [],
      }],
    },
  } as PlanInputLayer;
}
const east = () => sibling("POCKET_D8.00", [80, 20, 140, 80]);
const southFull = () => sibling("POCKET_D12.00", [20, -40, 80, 20]);
const southPartial = () => sibling("POCKET_D12.00", [50, -40, 80, 20]);
const westShare = () => sibling("POCKET_D12.00", [-20, 40, 45, 55]);
const est = (layers: PlanInputLayer[], dia = 6.35) =>
  estFinish(layers[0]!, tool(dia), st, layers.slice(1));

// Rect corner 4.5 east + 5.5 south, hand record (no first
// clip) + second-channel south record.
const rect45 = (second?: Second) => host({
  island: [55.5, 25.5, 75.5, 45.5], gap: 4.5,
  face: [80, 20, 80, 80], clip: null, second,
});
const rect45Second: Second = {
  wall_gap2_mm: 5.5,
  wall_gap2_face_mm: [20, 20, 80, 20],
  wall_gap2_clip_mm: [35.5, 55.5, 1, 1],
};
// Gaps 6/6, classifier-shaped first record + south second.
const rect66 = (second?: Second) => host({
  island: [54, 26, 74, 46], gap: 6,
  face: [80, 20, 80, 80], clip: [6, 26, 1, 1], second,
});
const rect66Second: Second = {
  wall_gap2_mm: 6,
  wall_gap2_face_mm: [20, 20, 80, 20],
  wall_gap2_clip_mm: [34, 54, 1, 1],
};
// Notch host staircase island, east gap 4.5 / west gap 5.5.
const notch = (second?: Second, island: Bbox = [50.5, 42, 75.5, 65]) =>
  host({
    island, gap: 4.5, face: [80, 20, 80, 80], clip: [30, 45, 1, 1],
    area: 3225, perim: 290, second,
  });
const notchSecond: Second = {
  wall_gap2_mm: 5.5,
  wall_gap2_face_mm: [45, 55, 45, 40],
  wall_gap2_clip_mm: [0, 13, 0, 0],
};

describe("estFinish: second channel proves the clip (RED)", () => {
  test("notch west channel, east sibling only: est 0", () => {
    expect(est([notch(notchSecond), east()])).toBe(0);
  });
  test("notch west-share sibling: interval transition est 0", () => {
    expect(est([notch(notchSecond), east(), westShare()])).toBe(0);
  });
  test("partial-share south 6/6: second interval est 0", () => {
    expect(est([rect66(rect66Second), east(), southPartial()])).toBe(0);
  });
  test("rect 4.5+5.5 both siblings, no first clip: est 0", () => {
    expect(est([rect45(rect45Second), east(), southFull()])).toBe(0);
  });
  test("cross-shift: stored second record re-priced + translated", () => {
    const layers = [notch(notchSecond), east()];
    expect(est(layers)).toBe(0);
    expect(est(layers)).toBe(0);
    // Nested translation shifts the second face with the
    // island; the shifted record still proves against
    // shifted siblings.
    const shifted = notch(notchSecond);
    shifted.est.islands = translateIslands(shifted.est.islands!, 100, 50);
    shifted.est.bbox_mm = [120, 70, 180, 130];
    const eastShifted = sibling("POCKET_D8.00", [180, 70, 240, 130]);
    expect(est([shifted, eastShifted])).toBe(0);
    // Smaller tool clears both channels: priced.
    expect(est([notch(notchSecond), east()], 4.76)).toBeGreaterThan(0);
  });
});

describe("estFinish: legit / hostile second records still price", () => {
  test("notch legit twin (west gap 10): priced byte-identical", () => {
    const legitSecond: Second = {
      wall_gap2_mm: 10,
      wall_gap2_face_mm: [45, 55, 45, 40],
      wall_gap2_clip_mm: [0, 13, 0, 0],
    };
    expect(est([notch(legitSecond, [55, 42, 75.5, 65]), east()]))
      .toBeCloseTo(26.067, 3);
  });
  test("6/6 full south sibling: priced (flies 38)", () => {
    expect(est([rect66(rect66Second), east(), southFull()]))
      .toBeCloseTo(22.734, 3);
  });
  test("old stored record without second fields: priced as today", () => {
    expect(est([notch(), east()])).toBeCloseTo(26.067, 3);
    expect(est([rect66(), east(), southPartial()])).toBeCloseTo(22.734, 3);
    expect(est([rect45(), east(), southFull()])).toBeCloseTo(22.734, 3);
  });
  test("classifier-shaped rect corner already separated", () => {
    // First-face transition encodes the second gap on the
    // rect corner: 4.5+5.5 est 0, 6/6 priced, no second
    // record needed.
    const shaped = host({
      island: [55.5, 25.5, 75.5, 45.5], gap: 4.5,
      face: [80, 20, 80, 80], clip: [5.5, 25.5, 1, 1],
    });
    expect(est([shaped, east(), southFull()])).toBe(0);
    expect(est([rect66(), east(), southFull()])).toBeCloseTo(22.734, 3);
  });
  test("hostile second values never invent a zero", () => {
    const bad: Second[] = [
      { wall_gap2_mm: Number.NaN, wall_gap2_face_mm: [45, 55, 45, 40] },
      { wall_gap2_mm: -5.5, wall_gap2_face_mm: [45, 55, 45, 40] },
      { wall_gap2_mm: 1e9, wall_gap2_face_mm: [45, 55, 45, 40] },
      // Hairline second gap: proves nothing, never zeroes.
      { wall_gap2_mm: 0.004, wall_gap2_face_mm: [45, 55, 45, 40] },
      // Second gap below the proving gap: inconsistent order.
      { wall_gap2_mm: 4.0, wall_gap2_face_mm: [45, 55, 45, 40] },
      // Duplicate of the proving face: same channel, no proof.
      {
        wall_gap2_mm: 4.5, wall_gap2_face_mm: [80, 20, 80, 80],
        wall_gap2_clip_mm: [30, 45, 1, 1],
      },
      // Bogus face far from the island.
      { wall_gap2_mm: 5.5, wall_gap2_face_mm: [20, 80, 80, 80] },
      // No face at all.
      { wall_gap2_mm: 5.5 },
    ];
    for (const second of bad) {
      expect(est([notch(second), east()])).toBeCloseTo(26.067, 3);
    }
  });
  test("hairline first gap blocks the second proof too", () => {
    const hairline = host({
      island: [50.5, 42, 75.5, 65], gap: 0.004,
      face: [45, 55, 45, 40], clip: null,
      area: 3225, perim: 290,
      second: {
        wall_gap2_mm: 4.5,
        wall_gap2_face_mm: [80, 20, 80, 80],
        wall_gap2_clip_mm: [30, 45, 1, 1],
      },
    });
    expect(est([hairline, east()])).toBeGreaterThan(0);
  });
});

// Generator pins: price tracks the flown ring.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426secondchannelrecord-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, pts: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(layer, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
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
    estS: est(layers),
  };
}
const NOTCH = poly("POCKET_D4.00",
  [[20, 20], [80, 20], [80, 80], [20, 80], [20, 55], [45, 55], [45, 40], [20, 40], [20, 20]]);
const ISL_CLIP = poly("POCKET_D4.00",
  [[50.5, 42], [65, 42], [65, 50], [75.5, 50], [75.5, 65], [50.5, 65], [50.5, 42]]);
const ISL_LEGIT = poly("POCKET_D4.00",
  [[55, 42], [65, 42], [65, 50], [75.5, 50], [75.5, 65], [55, 65], [55, 42]]);
const EAST_DXF = rect("POCKET_D8.00", 80, 20, 140, 80);
describe("generator: second channel clips, legit twin flies", () => {
  test("notch clipped flies 0, legit flies 48, est separates", () => {
    const clipped = fly("notchclip", NOTCH + ISL_CLIP + EAST_DXF,
      [notch(notchSecond), east()]);
    expect(clipped.moves).toBe(0);
    expect(clipped.skipped).toContain("finish_clipped_by_island");
    expect(clipped.estS).toBe(0);
    const legit = fly("notchlegit", NOTCH + ISL_LEGIT + EAST_DXF,
      [notch({
        wall_gap2_mm: 10, wall_gap2_face_mm: [45, 55, 45, 40],
        wall_gap2_clip_mm: [0, 13, 0, 0],
      }, [55, 42, 75.5, 65]), east()]);
    expect(legit.moves).toBe(48);
    expect(legit.estS).toBeCloseTo(26.067, 3);
  });
  test("partial-share 6/6 flies 0, full-share flies 38", () => {
    const H = rect("POCKET_D4.00", 20, 20, 80, 80);
    const isl = rect("POCKET_D4.00", 54, 26, 74, 46);
    const partial = fly("partial66",
      H + isl + EAST_DXF + rect("POCKET_D12.00", 50, -40, 80, 20),
      [rect66(rect66Second), east(), southPartial()]);
    expect(partial.moves).toBe(0);
    expect(partial.estS).toBe(0);
    const full = fly("full66",
      H + isl + EAST_DXF + rect("POCKET_D12.00", 20, -40, 80, 20),
      [rect66(rect66Second), east(), southFull()]);
    expect(full.moves).toBe(38);
    expect(full.estS).toBeCloseTo(22.734, 3);
  });
});

// Classifier emission: the second face is the narrowest
// non-proving, non-collinear line face.
describe("classifier: islandWallGapSecondMm names the second channel", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  const polySegs = (pts: Pt[]): ClassSeg[] =>
    pts.map((pt, i) => line(pt[0], pt[1], pts[(i + 1) % pts.length]![0], pts[(i + 1) % pts.length]![1]));
  const rectSegs = (x0: number, y0: number, x1: number, y1: number) =>
    polySegs([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

  test("rect corner 4.5+5.5: south face, attaining t 35.5..55.5", () => {
    expect(islandWallGapSecondMm(rectSegs(20, 20, 80, 80), rectSegs(55.5, 25.5, 75.5, 45.5)))
      .toEqual({ gap: 5.5, face: [20, 20, 80, 20], clip: [35.5, 55.5, 1, 1] });
  });
  test("notch staircase: notch face, not its endpoint corner", () => {
    const outer = polySegs([[20, 20], [80, 20], [80, 80], [20, 80], [20, 55], [45, 55], [45, 40], [20, 40]]);
    const isl = polySegs([[50.5, 42], [65, 42], [65, 50], [75.5, 50], [75.5, 65], [50.5, 65]]);
    const second = islandWallGapSecondMm(outer, isl);
    expect(second?.gap).toBeCloseTo(5.5, 9);
    expect(second?.face).toEqual([45, 55, 45, 40]);
    expect(second?.clip).toEqual([0, 13, 0, 0]);
    const legit = polySegs([[55, 42], [65, 42], [65, 50], [75.5, 50], [75.5, 65], [55, 65]]);
    expect(islandWallGapSecondMm(outer, legit)?.gap).toBeCloseTo(10, 9);
  });
  test("collinear split proving wall is not the second channel", () => {
    // East wall split at y50; island east gap 4.5, south 10.
    const outer = polySegs([[20, 20], [80, 20], [80, 50], [80, 80], [20, 80]]);
    const second = islandWallGapSecondMm(outer, rectSegs(55.5, 30, 75.5, 50));
    expect(second?.face).toEqual([20, 20, 80, 20]);
    expect(second?.gap).toBeCloseTo(10, 9);
  });
  test("circle host: no second line face, null", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 50, y: 50 }, r: 30 }];
    expect(islandWallGapSecondMm(outer, rectSegs(55, 45, 65, 55))).toBeNull();
  });
});
