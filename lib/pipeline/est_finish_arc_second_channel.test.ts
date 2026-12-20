// Arc/circle second channel unrecorded (secondchannelrecord
// §4.2, v426arcsecondchannel).
//
// The second-channel record (v426secondchannelrecord, DONE
// awaiting cohort merge — not in this base) is line-only:
// wall_gap2_* names the narrowest non-proving LINE face. A
// sub-dia channel to an arc wall that is not the proving
// wall carries no record, so a sibling step edge rescuing
// the proving channel prices the phantom while the arc
// channel clips.
//
// Measured §0 (battery_v426arcsecondchannel_2026-12-10.log,
// probes ~/workspace/tmp-scratch/v426arcsecondchannel/,
// EM6.35 feed 30 plunge 10, depth 4): host rect
// [20,20,80,80] whose north wall is an arc dipping to
// y65.5 at x50 (R38.284, centre [50,103.784]), island rect
// [54.5,40,74.5,60]. Proving channel east line gap 5.5
// (face [80,20,80,80], no clip — concave arc neighbour);
// second channel to the north arc gap 5.731 (tangent point
// ~[53.914,65.701]). Deeper sibling east sharing x80:
// generator flies 0 (finish_clipped_by_island — the arc
// channel clips), base est 23.694 phantom. Legit twin arc
// dipping only to y70 (arc gap 10.169, identical first
// record): flies 36, est priced. No sibling: flies 0,
// est 0 (proving channel unrescued).
//
// Fix: classifier emits the arc/circle second channel as
// wall_gap2_mm (floored 3 dp) + wall_gap2_face_mm (tangent
// segment at the attaining point, the arcwallface form,
// clip-less) when no non-proving line face is narrower
// (that form is secondchannelrecord's, byte-identical at
// stack); estimator runs the same channel proof on
// wall_gap2_* behind consistency gates. Absent/hostile
// second values price exactly as today.
//
// Run: bun test lib/pipeline/est_finish_arc_second_channel.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import * as classify from "./classify.ts";
import { translateIslands } from "./nested_bbox.ts";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ClassSeg } from "../geometry/index.ts";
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
const tool = makeEndmill(6.35, st);

// Tangent face at the arc attaining point (dip 65.5 / 70).
const ARC_FACE = [52.919, 65.598, 54.909, 65.803] as const;
const ARC_FACE70 = [52.742, 70.065, 54.737, 70.215] as const;

function host(second?: Record<string, unknown>): PlanInputLayer {
  return {
    layer: "POCKET_D4.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 4,
    floor_z: 4,
    est: {
      depth_mm: 4,
      area_mm2: 3000,
      min_width_mm: 5.5,
      perimeter_mm: 248.947,
      loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      island_count: 1,
      islands: [
        {
          perim_mm: 80,
          bbox_mm: [54.5, 40, 74.5, 60],
          start_mm: [74.5, 50],
          outward_mm: [1, 0],
          wall_gap_mm: 5.5,
          wall_gap_face_mm: [80, 20, 80, 80],
          ...(second ?? {}),
        } as never,
      ],
    },
  };
}
const eastSibling: PlanInputLayer = {
  layer: "POCKET_D8.00",
  operation: "pocket",
  part: "P01",
  start_depth: 0,
  cut_depth: 8,
  floor_z: 0,
  est: { bbox_mm: [80, 20, 140, 80] },
};
// Sibling whose bbox reaches the arc tangent face: a step
// edge there could rescue the arc channel — prices.
const northSibling: PlanInputLayer = {
  layer: "POCKET_D8.00",
  operation: "pocket",
  part: "P01",
  start_depth: 0,
  cut_depth: 8,
  floor_z: 0,
  est: { bbox_mm: [20, 65, 80, 140] },
};
const arcSecond = {
  wall_gap2_mm: 5.73,
  wall_gap2_face_mm: [...ARC_FACE],
};

describe("estFinish: arc second channel proves the clip", () => {
  test("arc second channel + east rescue: est 0 (base 23.694 phantom)", () => {
    expect(estFinish(host(arcSecond), tool, st, [eastSibling])).toBe(0);
  });

  test("legit twin arc gap 10.169: priced byte-identical to no record", () => {
    const twin = { wall_gap2_mm: 10.168, wall_gap2_face_mm: [...ARC_FACE70] };
    expect(estFinish(host(twin), tool, st, [eastSibling]))
      .toBe(estFinish(host(), tool, st, [eastSibling]));
    expect(estFinish(host(twin), tool, st, [eastSibling])).toBeCloseTo(23.694, 3);
  });

  test("old record (no second fields): priced as today", () => {
    expect(estFinish(host(), tool, st, [eastSibling])).toBeCloseTo(23.694, 3);
  });

  test("no sibling: proving channel already zeroes", () => {
    expect(estFinish(host(arcSecond), tool, st, [])).toBe(0);
    expect(estFinish(host(), tool, st, [])).toBe(0);
  });

  test("sibling reaching the arc tangent face: priced (rescue possible)", () => {
    expect(estFinish(host(arcSecond), tool, st, [eastSibling, northSibling]))
      .toBeCloseTo(23.694, 3);
  });

  test("smaller tool EM4.76 clears both channels: priced", () => {
    const small = makeEndmill(4.76, st);
    expect(estFinish(host(arcSecond), small, st, [eastSibling])).toBeGreaterThan(0);
  });

  test("hostile second values prove nothing, stay priced finite", () => {
    const priced = estFinish(host(), tool, st, [eastSibling]);
    const hostiles: Record<string, unknown>[] = [
      { wall_gap2_mm: NaN, wall_gap2_face_mm: [...ARC_FACE] },
      { wall_gap2_mm: -5, wall_gap2_face_mm: [...ARC_FACE] },
      { wall_gap2_mm: 0.005, wall_gap2_face_mm: [...ARC_FACE] }, // hairline
      { wall_gap2_mm: 1e9, wall_gap2_face_mm: [...ARC_FACE] },
      { wall_gap2_mm: 5.0, wall_gap2_face_mm: [...ARC_FACE] }, // below proving
      { wall_gap2_mm: 5.73 }, // no face names no side
      { wall_gap2_mm: 5.73, wall_gap2_face_mm: "north" },
      { wall_gap2_mm: 5.73, wall_gap2_face_mm: [0, 0, 1, 1] }, // bogus face
      { wall_gap2_mm: 5.73, wall_gap2_face_mm: [80, 20, 80, 80] }, // duplicate/collinear
      { wall_gap2_mm: 5.73, wall_gap2_face_mm: [52.919, 65.598, NaN, 65.803] },
    ];
    for (const h of hostiles) {
      const v = estFinish(host(h), tool, st, [eastSibling]);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBe(priced);
    }
  });

  test("cross-shift: stored record round-trip + repeat plan identical", () => {
    const stored = JSON.parse(JSON.stringify(host(arcSecond))) as PlanInputLayer;
    expect(estFinish(stored, tool, st, [eastSibling])).toBe(0);
    expect(estFinish(host(arcSecond), tool, st, [eastSibling]))
      .toBe(estFinish(host(arcSecond), tool, st, [eastSibling]));
  });

  test("cross-shift: nested translation shifts the second face", () => {
    const isl = host(arcSecond).est.islands!;
    const moved = translateIslands(isl as never, 10, -5);
    // Unrounded descriptor composition: float residue on
    // the translated face (64.90899999999999); pin close.
    const face = (moved[0] as unknown as Record<string, unknown>)
      .wall_gap2_face_mm as number[];
    [62.919, 60.598, 64.909, 60.803].forEach((v, i) =>
      expect(face[i]).toBeCloseTo(v, 9));
  });
});

describe("classifier: islandWallGapSecondArcMm names the arc channel", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0), line(x1, y0, x1, y1),
    line(x1, y1, x0, y1), line(x0, y1, x0, y0),
  ];
  const outerArc = (dip: number): ClassSeg[] => {
    const sag = 80 - dip;
    const r = (900 + sag * sag) / (2 * sag);
    const cy = dip + r;
    const aE = (Math.atan2(80 - cy, 30) * 180) / Math.PI;
    const aW = (Math.atan2(80 - cy, -30) * 180) / Math.PI;
    return [
      line(20, 20, 80, 20), line(80, 20, 80, 80),
      { kind: "arc", c: { x: 50, y: cy }, r, a0: aW, a1: aE + 360 },
      line(20, 80, 20, 20),
    ];
  };
  const secondArc = (classify as unknown as Record<string, unknown>)
    .islandWallGapSecondArcMm as
    | ((o: ClassSeg[], i: ClassSeg[]) => {
        gap: number;
        face: [number, number, number, number];
        clip: unknown;
      } | null)
    | undefined;
  const island = rect(54.5, 40, 74.5, 60);

  test("dip 65.5: gap 5.731, tangent face, clip-less", () => {
    expect(typeof secondArc).toBe("function");
    const rec = secondArc!(outerArc(65.5), island)!;
    expect(rec).not.toBeNull();
    expect(rec.gap).toBeCloseTo(5.731, 3);
    expect(rec.face[0]).toBeCloseTo(ARC_FACE[0], 2);
    expect(rec.face[1]).toBeCloseTo(ARC_FACE[1], 2);
    expect(rec.face[2]).toBeCloseTo(ARC_FACE[2], 2);
    expect(rec.face[3]).toBeCloseTo(ARC_FACE[3], 2);
    expect(rec.clip).toBeNull();
  });

  test("dip 70 twin: gap 10.169 recorded (estimator prices it)", () => {
    const rec = secondArc!(outerArc(70), island)!;
    expect(rec.gap).toBeCloseTo(10.169, 3);
  });

  test("rect host, no arc: null (line second is the sibling slice's)", () => {
    expect(secondArc!(rect(20, 20, 80, 80), island)).toBeNull();
  });

  test("circle host, proving arc only: null (no second segment)", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 50, y: 50 }, r: 30 }];
    expect(secondArc!(outer, rect(54.5, 40, 74.5, 60))).toBeNull();
  });

  test("narrower line second channel: null (line record wins at stack)", () => {
    // Island south gap 5.6 to the y20 line, arc gap ~15:
    // the narrowest second channel is the line, not the arc.
    expect(secondArc!(outerArc(75), rect(54.5, 25.6, 74.5, 45.6))).toBeNull();
  });
});

// Generator hostile: the census form flown. East sibling
// rescues the proving line channel; the arc channel clips.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426arcsecondchannel/gen-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function fly(dip: number, second?: Record<string, unknown>) {
  const dir = mkdtempSync(join(SCRATCH, "x-"));
  DIRS.push(dir);
  const sag = 80 - dip;
  const r = (900 + sag * sag) / (2 * sag);
  const sweep = 2 * Math.asin(30 / r);
  const bulge = -Math.tan(sweep / 4);
  const hostEnt =
    `  0\nLWPOLYLINE\n  8\nPOCKET_D4.00\n 90\n5\n 70\n1\n` +
    [[20, 20], [80, 20]].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("") +
    ` 10\n80\n 20\n80\n 42\n${bulge}\n` +
    [[20, 80], [20, 20]].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const rectEnt = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const ents = hostEnt + rectEnt("POCKET_D4.00", 54.5, 40, 74.5, 60) +
    rectEnt("POCKET_D8.00", 80, 20, 140, 80);
  const layers = [host(second), eastSibling];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "x", config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[] }[] };
  };
  expect(env.ok).toBe(true);
  return {
    moves: env.toolpaths!.operations[0]!.moves.length,
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator: arc channel clips while east step rescues", () => {
  test("dip 65.5: flies 0, est 0 with the arc second record", () => {
    const { moves, estS } = fly(65.5, arcSecond);
    expect(moves).toBe(0);
    expect(estS).toBe(0);
  });

  test("dip 70 twin: flies 36, est priced", () => {
    const { moves, estS } = fly(70, {
      wall_gap2_mm: 10.168, wall_gap2_face_mm: [...ARC_FACE70],
    });
    expect(moves).toBe(36);
    expect(estS).toBeCloseTo(23.694, 3);
  });
});
