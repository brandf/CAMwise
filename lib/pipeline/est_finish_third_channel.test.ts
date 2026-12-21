// Third-channel attaining-interval record
// (v426thirdchannel, secondchannelrecord §4.1): only the
// narrowest two faces are recorded (wall_gap_* proving +
// wall_gap2_* second, the latter a DONE slice awaiting
// cohort merge, not in this tree). An island with three
// sub-dia channels where both recorded channels are rescued
// by sibling step edges and the third clips still prices,
// because no record names the third face/gap/interval.
//
// Census §0 on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426thirdchannel/probe2.ts,
// EM6.35): notch host (20,20)(80,20)(80,80)(20,80)(20,55)
// (45,55)(45,40)(20,40); island main 55..74 x 26..65 with a
// west tab to x51.2 at y42..50. Channels: east 6 (proving,
// east sibling rescues), south 6 (second, south sibling
// rescues), west tab 6.2 to the notch face x45 (third, no
// sibling). Generator flies 0 finish_clipped_by_island, est
// 27.133 phantom. Legit twin tab x55 (third gap 10, identical
// first record gap 6 / face [80,20,80,80] / clip [6,45,1,1])
// flies 50, est 27.133; third gap 7 flies 54. East-only
// siblings also price 27.133 on this base (second channel
// unrecorded here); at stack wall_gap2_* south record is
// rescued by the south sibling and still prices without a
// third record — composition, not duplication.
// Fix shape: classifier emits wall_gap3_mm /
// wall_gap3_face_mm / wall_gap3_clip_mm for the narrowest
// line face that is neither proving nor second nor collinear
// with either; the estimator runs the same channel proof on
// it. Absent third record (old stored) prices byte-identical;
// hostile third values never invent a zero; a hairline first
// gap still blocks every proof.
//
// Run: bun test lib/pipeline/est_finish_third_channel.test.ts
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
import { islandWallGapThirdMm } from "./classify.ts";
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
type Third = {
  wall_gap3_mm?: number;
  wall_gap3_face_mm?: Bbox;
  wall_gap3_clip_mm?: Bbox;
};
// Notch host, island main 55..74 x 26..65, west tab to tabX
// at y42..50 (third gap tabX - 45 to notch face x45).
function host(tabX: number, third?: Third, gap = 6): PlanInputLayer {
  const isl: Bbox = [tabX, 26, 74, 65];
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3225,
      min_width_mm: gap,
      perimeter_mm: 290, corner_radius_mm: 0,
      floor_fillet_radius_mm: null,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{ perim_mm: 290, shrink: 8, collapse_mm: 30, notches: [] }],
      island_count: 1,
      islands: [{
        perim_mm: 96, bbox_mm: isl,
        start_mm: [74, 45], outward_mm: [1, 0],
        wall_gap_mm: gap,
        wall_gap_face_mm: [80, 20, 80, 80],
        wall_gap_clip_mm: [6, 45, 1, 1],
        ...(third ?? {}),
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
const south = () => sibling("POCKET_D12.00", [20, -40, 80, 20]);
const westShare = () => sibling("POCKET_D12.00", [-20, 40, 45, 55]);
const est = (layers: PlanInputLayer[], dia = 6.35) =>
  estFinish(layers[0]!, tool(dia), st, layers.slice(1));

const third62: Third = {
  wall_gap3_mm: 6.2,
  wall_gap3_face_mm: [45, 55, 45, 40],
  wall_gap3_clip_mm: [5, 13, 0, 0],
};

describe("estFinish: third channel proves the clip (RED)", () => {
  test("east+south rescued, third 6.2 clips: est 0", () => {
    expect(est([host(51.2, third62), east(), south()])).toBe(0);
  });
  test("no clip / bogus clip: face guard alone proves, est 0", () => {
    // No sibling shares the notch face, so the face guard
    // proves the clip without an attaining interval (the
    // first-channel fallback); a bogus interval is ignored,
    // never trusted.
    expect(est([host(51.2, {
      wall_gap3_mm: 6.2, wall_gap3_face_mm: [45, 55, 45, 40],
    }), east(), south()])).toBe(0);
    expect(est([host(51.2, {
      wall_gap3_mm: 6.2, wall_gap3_face_mm: [45, 55, 45, 40],
      wall_gap3_clip_mm: [99, -1, Number.NaN, 0],
    }), east(), south()])).toBe(0);
  });
  test("west-share sibling: interval transition still est 0", () => {
    expect(est([host(51.2, third62), east(), south(), westShare()]))
      .toBe(0);
  });
  test("cross-shift: stored third record re-priced + translated", () => {
    const layers = [host(51.2, third62), east(), south()];
    expect(est(layers)).toBe(0);
    expect(est(layers)).toBe(0);
    const shifted = host(51.2, third62);
    shifted.est.islands = translateIslands(shifted.est.islands!, 100, 50);
    shifted.est.bbox_mm = [120, 70, 180, 130];
    const eastShifted = sibling("POCKET_D8.00", [180, 70, 240, 130]);
    const southShifted = sibling("POCKET_D12.00", [120, 10, 180, 70]);
    expect(est([shifted, eastShifted, southShifted])).toBe(0);
    // Smaller tool clears all three channels: priced.
    expect(est([host(51.2, third62), east(), south()], 4.76))
      .toBeGreaterThan(0);
  });
});

describe("estFinish: legit / hostile third records still price", () => {
  test("legit twin (third gap 10): priced byte-identical", () => {
    expect(est([host(55, {
      wall_gap3_mm: 10,
      wall_gap3_face_mm: [45, 55, 45, 40],
      wall_gap3_clip_mm: [0, 15, 0, 0],
    }), east(), south()])).toBeCloseTo(27.133, 3);
  });
  test("old stored record without third fields: priced as today", () => {
    expect(est([host(51.2), east(), south()])).toBeCloseTo(27.133, 3);
    expect(est([host(55), east(), south()])).toBeCloseTo(27.133, 3);
  });
  test("hostile third values never invent a zero", () => {
    const bad: Third[] = [
      { wall_gap3_mm: Number.NaN, wall_gap3_face_mm: [45, 55, 45, 40] },
      { wall_gap3_mm: -6.2, wall_gap3_face_mm: [45, 55, 45, 40] },
      { wall_gap3_mm: 1e9, wall_gap3_face_mm: [45, 55, 45, 40] },
      { wall_gap3_mm: 0.004, wall_gap3_face_mm: [45, 55, 45, 40] },
      // Third gap below the proving gap: inconsistent order.
      { wall_gap3_mm: 5.0, wall_gap3_face_mm: [45, 55, 45, 40] },
      // Duplicate of the proving face: same channel, no proof.
      {
        wall_gap3_mm: 6, wall_gap3_face_mm: [80, 20, 80, 80],
        wall_gap3_clip_mm: [6, 45, 1, 1],
      },
      // Bogus face far from the island.
      { wall_gap3_mm: 6.2, wall_gap3_face_mm: [20, 80, 80, 80] },
      // No face at all.
      { wall_gap3_mm: 6.2 },
      // Non-array face shape.
      { wall_gap3_mm: 6.2, wall_gap3_face_mm: "x" as never },
    ];
    for (const third of bad) {
      expect(est([host(51.2, third), east(), south()]))
        .toBeCloseTo(27.133, 3);
    }
  });
  test("hairline first gap blocks the third proof too", () => {
    expect(est([host(51.2, third62, 0.004), east(), south()]))
      .toBeGreaterThan(0);
  });
});

// Generator pins: price tracks the flown ring.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426thirdchannel-test");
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
const islPoly = (tabX: number) => poly("POCKET_D4.00",
  [[55, 26], [74, 26], [74, 65], [55, 65], [55, 50], [tabX, 50], [tabX, 42], [55, 42], [55, 26]]);
const EAST_DXF = rect("POCKET_D8.00", 80, 20, 140, 80);
const SOUTH_DXF = rect("POCKET_D12.00", 20, -40, 80, 20);
describe("generator: third channel clips, legit twin flies", () => {
  test("third 6.2 flies 0, legit 10 flies 46, est separates", () => {
    const clipped = fly("thirdclip",
      NOTCH + islPoly(51.2) + EAST_DXF + SOUTH_DXF,
      [host(51.2, third62), east(), south()]);
    expect(clipped.moves).toBe(0);
    expect(clipped.skipped).toContain("finish_clipped_by_island");
    expect(clipped.estS).toBe(0);
    const legit = fly("thirdlegit",
      NOTCH + islPoly(55) + EAST_DXF + SOUTH_DXF,
      [host(55, {
        wall_gap3_mm: 10,
        wall_gap3_face_mm: [45, 55, 45, 40],
        wall_gap3_clip_mm: [5, 13, 0, 0],
      }), east(), south()]);
    expect(legit.moves).toBe(46); // chunk52: canonical/merged contour segs, contours complete, est unmoved
    expect(legit.estS).toBeCloseTo(27.133, 3);
  });
});

// Classifier emission: the third face is the narrowest line
// face that is neither proving nor second nor collinear.
describe("classifier: islandWallGapThirdMm names the third channel", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  const polySegs = (pts: Pt[]): ClassSeg[] =>
    pts.map((pt, i) => line(pt[0], pt[1], pts[(i + 1) % pts.length]![0], pts[(i + 1) % pts.length]![1]));
  const rectSegs = (x0: number, y0: number, x1: number, y1: number) =>
    polySegs([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const notchSegs = polySegs(
    [[20, 20], [80, 20], [80, 80], [20, 80], [20, 55], [45, 55], [45, 40], [20, 40]]);
  const islSegs = (tabX: number) => polySegs(
    [[55, 26], [74, 26], [74, 65], [55, 65], [55, 50], [tabX, 50], [tabX, 42], [55, 42]]);

  test("notch east6/south6/tab6.2: notch face, clip [5,13,0,0]", () => {
    const third = islandWallGapThirdMm(notchSegs, islSegs(51.2));
    expect(third?.gap).toBeCloseTo(6.2, 9);
    expect(third?.face).toEqual([45, 55, 45, 40]);
    expect(third?.clip).toEqual([5, 13, 0, 0]);
    const legit = islandWallGapThirdMm(notchSegs, islSegs(55));
    expect(legit?.gap).toBeCloseTo(10, 9);
    expect(legit?.face).toEqual([45, 55, 45, 40]);
  });
  test("rect 6/6: third is the far north face at 34", () => {
    const third = islandWallGapThirdMm(
      rectSegs(20, 20, 80, 80), rectSegs(54, 26, 74, 46));
    expect(third?.gap).toBeCloseTo(34, 9);
    expect(third?.face).toEqual([80, 80, 20, 80]);
  });
  test("collinear split proving/second walls are not the third", () => {
    // South and east walls split at midpoints; island E6/S6.
    const outer = polySegs([[20, 20], [50, 20], [80, 20], [80, 50], [80, 80], [20, 80]]);
    const third = islandWallGapThirdMm(outer, rectSegs(54, 26, 74, 46));
    expect(third?.face).toEqual([80, 80, 20, 80]);
    expect(third?.gap).toBeCloseTo(34, 9);
  });
  test("circle host: no third line face, null", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 50, y: 50 }, r: 30 }];
    expect(islandWallGapThirdMm(outer, rectSegs(55, 45, 65, 55))).toBeNull();
  });
});
