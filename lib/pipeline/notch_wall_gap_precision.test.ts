// V4.26 notchwallgapexact (edgeys6dp/finishsculptedexact
// residual): island wall_gap_mm / wall_gap2_mm /
// wall_gap3_mm emit floored to 3 dp and their proving
// faces pyRound 3 dp, clips rounded inward/up 3 dp,
// while bbox/start around them are exact. start_mm is
// already exact at emission (loopStartOutwardMm) and
// shifts unrounded in layout (translateIslands).
//
// Census (Dec 18, 2026, base b1e4fc94; battery log §0):
// emission is classify's island record (wallGap floored,
// faces pyRound, gap2/3 floored + faces pyRound, clips
// from islandWallGapClipForMm / ArcClipForMm inward/up);
// mergeLayerEstimate has no islands case (e0 list kept
// raw, incoming dropped — post-hoc accumulation in
// classify is the union); layout translateIslands shifts
// bbox/start/faces unrounded and carries gap/clip raw
// (clip is face-relative); descriptor sanitize does not
// touch islands (nested guard only poisons non-records).
// Consumers: estFinish channel/hairline proofs and the
// planner finish guard gate on dia - 0.01 / 0.01 /
// toolR bands; bogus/host consistency tolerances are
// 0.002, above the floor error. Stored five-job
// job.json carry no wall_gap at all.
//
// Material: quarter-inch dias make dia - 0.01 not
// 3 dp-aligned (EM4.7625 -> 4.7525, EM1.5875 -> 1.5775),
// so flooring flips the gate on general coordinates:
// true gap 4.7529 prices EM4.76 finish 35.794 s and the
// planner admits it, floored 4.752 zeroes/refuses it;
// gap 1.5779 prices EM1.59 104.712 vs floored 0. The
// hairline band flips too: gap 0.0109 (above 0.01, thick
// channel clips) est 0 exact vs floored 0.01 hairline
// bound pricing 28.598 phantom. General sweep 2000 gaps
// x 6 dias = 12000 estFinish cases: 0 flips outside
// those sub-0.001 windows (max delta 0). The sampled
// gap itself overstates arc-arc truth second-order
// (diag circles: sampled 5.604913 vs true 5.604488,
// +0.000425) — the same 2-degree sampling the
// generator's ringIslandGap clips on, and flooring
// never guaranteed under-truth either (floor of the
// sampled value can still exceed truth); exact sampled
// is the generator-parity record, like edge_ys 6 dp.
//
// Fix (M2): emit exact sampled gap/gap2/gap3, exact
// faces, exact clips (interval/trims unrounded; arc
// pieces still contribute sample points only, so the
// interval never overstates attaining extent). Old
// floored records price exactly as before: the record
// is the record; only emission changes. min_width fold
// reads the same wallGap variable, so it folds exact.
//
// Run: bun test lib/pipeline/notch_wall_gap_precision.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  islandWallGapClipMm,
  islandWallGapFaceMm,
  islandWallGapMm,
  islandWallGapSecondMm,
  islandWallGapThirdMm,
  loopStartOutwardMm,
} from "./classify.ts";
import { translateIslands } from "./nested_bbox.ts";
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
const floor3 = (v: number) => Math.floor((v + 1e-9) * 1000) / 1000;

// L-notch layer (island_wall_gap.test.ts form): island
// bbox gap 14, true reentrant gap = wallGap, stale
// min_width 14 so the planner guard itself is pinned.
function layer(gap: number): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 2,
    est: {
      perimeter_mm: 280,
      area_mm2: 3756,
      depth_mm: 8,
      min_width_mm: 14,
      corner_radius_mm: 0,
      floor_fillet_radius_mm: null,
      bbox_mm: [0, 0, 70, 70],
      loop_count: 1,
      island_count: 1,
      islands: [
        {
          perim_mm: 120,
          bbox_mm: [14, 18, 54, 38],
          start_mm: [54, 28],
          outward_mm: [1, 0],
          wall_gap_mm: gap,
        },
      ],
    },
  } as PlanInputLayer;
}

function finishTools(gap: number): string[] {
  const { plans, error } = planTools([layer(gap)], st, 70, { P01: 10 });
  expect(error).toBeNull();
  const seen = new Set<string>();
  for (const p of plans)
    for (const l of p.layers.filter((x) => x.kind === "finish"))
      seen.add(l.tool_id);
  return [...seen];
}

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as ClassSeg;
// General-coordinate L outer + island, true top gap
// 43.0000001 - 38.2471001 = 4.7529.
const OUTER: ClassSeg[] = [
  line(0.1234567, 0, 70.1234567, 0),
  line(70.1234567, 0, 70.1234567, 70),
  line(70.1234567, 70, 44.1234567, 70),
  line(44.1234567, 70, 44.1234567, 43.0000001),
  line(44.1234567, 43.0000001, 0.1234567, 43.0000001),
  line(0.1234567, 43.0000001, 0.1234567, 0),
];
const ISL: ClassSeg[] = [
  line(14.1234567, 18, 54.1234567, 18),
  line(54.1234567, 18, 54.1234567, 38.2471001),
  line(54.1234567, 38.2471001, 14.1234567, 38.2471001),
  line(14.1234567, 38.2471001, 14.1234567, 18),
];

describe("notch wall_gap/start precision (v426notchwallgapexact)", () => {
  test("dia-0.01 gate: exact gap prices/admits EM4.76, floored zeroes/refuses", () => {
    const em476 = makeEndmill(4.7625, st);
    expect(estFinish(layer(4.7529), em476, st, [])).toBeCloseTo(35.794, 3);
    expect(estFinish(layer(floor3(4.7529)), em476, st, [])).toBe(0);
    expect(finishTools(4.7529)).toContain("EM4.76");
    expect(finishTools(floor3(4.7529))).not.toContain("EM4.76");
    const em159 = makeEndmill(1.5875, st);
    expect(estFinish(layer(1.5779), em159, st, [])).toBeCloseTo(104.712, 3);
    expect(estFinish(layer(floor3(1.5779)), em159, st, [])).toBe(0);
    // Below the gate both records clip: no invented fly.
    expect(estFinish(layer(4.7524), em476, st, [])).toBe(0);
  });

  test("hairline band: exact 0.0109 clips, floored 0.01 prices phantom", () => {
    const em635 = makeEndmill(6.35, st);
    expect(estFinish(layer(0.0109), em635, st, [])).toBe(0);
    expect(estFinish(layer(floor3(0.0109)), em635, st, [])).toBeCloseTo(
      28.598,
      3,
    );
    // True hairline stays priced either way.
    expect(estFinish(layer(0.0099), em635, st, [])).toBeCloseTo(28.598, 3);
  });

  test("general sweep: no est flip outside the sub-0.001 windows", () => {
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let flips = 0;
    let cases = 0;
    for (let i = 0; i < 500; i++) {
      const gap = 0.001 + rnd() * 13;
      for (const dia of [12.7, 9.525, 6.35, 4.7625, 3.175, 1.5875]) {
        const tool = makeEndmill(dia, st);
        const a = estFinish(layer(gap), tool, st, []);
        const b = estFinish(layer(floor3(gap)), tool, st, []);
        cases++;
        if (Math.abs(a - b) > 1e-9) flips++;
      }
    }
    expect(cases).toBe(3000);
    expect(flips).toBe(0);
  });

  test("producer gap/face exact on general coordinates", () => {
    expect(islandWallGapMm(OUTER, ISL)).toBeCloseTo(4.7529, 9);
    expect(islandWallGapFaceMm(OUTER, ISL)).toEqual([
      44.1234567, 43.0000001, 0.1234567, 43.0000001,
    ]);
    const second = islandWallGapSecondMm(OUTER, ISL)!;
    expect(second.gap).toBeCloseTo(14, 9);
    expect(second.face).toEqual([0.1234567, 43.0000001, 0.1234567, 0]);
    const third = islandWallGapThirdMm(OUTER, ISL)!;
    expect(third.gap).toBeCloseTo(16, 9);
    expect(third.face).toEqual([70.1234567, 0, 70.1234567, 70]);
  });

  test("producer clips exact (no inward/up 3dp rounding)", () => {
    // Second channel attaining interval starts at the
    // island top offset 4.7529... along the west face;
    // 3 dp inward rounding records 4.753.
    const second = islandWallGapSecondMm(OUTER, ISL)!;
    expect(second.clip).not.toBeNull();
    expect(second.clip![0]).toBeCloseTo(4.7529, 6);
    expect(second.clip![0]).not.toBe(4.753);
    const third = islandWallGapThirdMm(OUTER, ISL)!;
    expect(third.clip).not.toBeNull();
    expect(third.clip![1]).toBeCloseTo(38.2471001, 6);
    expect(islandWallGapClipMm(OUTER, ISL)).toEqual([0, 30, 0, 1]);
  });

  test("start_mm exact at emission and layout shift unrounded", () => {
    const [start, outward] = loopStartOutwardMm(ISL, [
      { x: 14.1234567, y: 18 },
      { x: 54.1234567, y: 18 },
      { x: 54.1234567, y: 38.2471001 },
      { x: 14.1234567, y: 38.2471001 },
    ]);
    expect(start).toEqual([14.1234567, 18]);
    expect(outward).toEqual([0, -1]);
    const moved = translateIslands(
      [
        {
          perim_mm: 120,
          bbox_mm: [14.1234567, 18, 54.1234567, 38.2471001],
          start_mm: [14.1234567, 18],
          outward_mm: [0, -1],
          wall_gap_mm: 4.7529,
          wall_gap_face_mm: [44.1234567, 43.0000001, 0.1234567, 43.0000001],
          wall_gap_clip_mm: [0, 30, 0, 1],
        },
      ],
      0.9876543,
      1.1234567,
    );
    expect(moved[0]!.start_mm).toEqual([14.1234567 + 0.9876543, 18 + 1.1234567]);
    expect(moved[0]!.wall_gap_mm).toBe(4.7529);
    expect(moved[0]!.wall_gap_face_mm).toEqual([
      44.1234567 + 0.9876543,
      43.0000001 + 1.1234567,
      0.1234567 + 0.9876543,
      43.0000001 + 1.1234567,
    ]);
    expect(moved[0]!.wall_gap_clip_mm).toEqual([0, 30, 0, 1]);
  });
});
