// v426descriptorcapsunify: descriptor (perim/area/bbox)
// plausibility caps must be defined ONCE. statcapsunify §4.1:
// producer caps in descriptors.ts (perim 0..1e6, area
// 0..1e8 + exact bbox-area cross-check, bbox ordered sides
// <=10000 |coords| <=1e6) are copied on the consumer side in
// toolplan.ts (local plausibleBbox, inline perim/area in
// guardedDescriptorLayer + the estPocket area-arg cap, and
// the record forms plausibleRecordBox/Point/Perim at the
// same caps) and again in nested_bbox.ts
// (plausibleNestedBbox + MAX_SIDE/MAX_COORD). Census probe
// (tmp-scratch/v426descriptorcapsunify/probe.ts) on fbc6db86:
// boundaries agree except two measured, intentional
// divergences that must survive the unify byte-identical:
// - area cross-check: producer exact (440.005 on a 40x11
//   bbox falls back to 440), consumer tolerant
//   (<= bboxArea*(1+1e-6)+0.01 keeps 440.005, facing price
//   10.146709 vs fallback 10.146483); producer loop-sum
//   records skip the cross-check, consumer always applies it.
// - record forms are strict (perim 0< p, bbox sides >0)
//   where the descriptor forms admit 0 / degenerate.
// Perim cap: 1e6 stands both sides (profile 66669.229),
// 1e6+1/NaN/-100 fall back to the bbox rect (9.229). Bbox
// side 10000 / coord 1e6 stand, past drops (facing absent
// dispatch 5.209; degenerate bbox stands, 3.226). Hostile
// cross-shift sanitize-then-price == raw price. The defect
// is the duplicate definition: one future cap edit splits
// producer and consumer plausibility silently.
//
// Run: bun test lib/pipeline/descriptor_caps_unify.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plausibleBbox, sanitizeDescriptors } from "./descriptors.ts";
import { plausibleNestedBbox } from "./nested_bbox.ts";
import {
  estPocket,
  estProfile,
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

const layer = (operation: string, est: PlanInputLayer["est"]): PlanInputLayer =>
  ({ layer: `X__${operation.toUpperCase()}`, part: "X", operation, start_depth: 0, cut_depth: 3, est }) as PlanInputLayer;

// 30x20 sharp rect: rect perim 100, bbox area 600.
const rect = (over: Record<string, unknown> = {}): PlanInputLayer["est"] =>
  ({
    area_mm2: 597.917, perimeter_mm: 100, min_width_mm: 20, depth_mm: 3,
    bbox_mm: [0, 0, 30, 20], loop_count: 1, shrink: 8, contour_sharp: 8,
    contour_round: 14.283,
    contour_round_joins: [[1.571, 9999], [1.571, 9999], [1.571, 9999], [1.571, 9999]],
    ...over,
  }) as PlanInputLayer["est"];
const profilePrice = (est: PlanInputLayer["est"]) =>
  estProfile(layer("profile", est), makeEndmill(6.35, st), st);
const pocketPrice = (est: PlanInputLayer["est"]) =>
  estPocket(layer("pocket", est), makeEndmill(6.35, st), st);
// 40x11 facing, bbox area 440.
const facing = (over: Record<string, unknown> = {}): PlanInputLayer["est"] =>
  ({
    area_mm2: 426.265, perimeter_mm: 95.133, min_width_mm: 11, depth_mm: 3,
    bbox_mm: [0, 0, 40, 11], loop_count: 1, edge_ys_mm: [0, 11],
    contour_sharp: 8, contour_round: 14.283,
    contour_round_joins: [[1.571, 9999], [1.571, 9999], [1.571, 9999], [1.571, 9999]],
    ...over,
  }) as PlanInputLayer["est"];
const facingPrice = (est: PlanInputLayer["est"]) =>
  estPocket(layer("facing", est), makeEndmill(9.53, st), st);

describe("descriptor caps: producer/consumer boundary agreement (controls)", () => {
  test("perim cap: 0 and 1e6 stand both sides, past/hostile fall back to rect", () => {
    for (const v of [0, 1e6]) {
      expect(sanitizeDescriptors({ perimeter_mm: v, bbox_mm: [0, 0, 30, 20] }).perimeter_mm).toBe(v);
    }
    expect(profilePrice(rect({ perimeter_mm: 1e6 }))).toBeCloseTo(66669.245, 3);
    for (const v of [1e6 + 1, NaN, Infinity, -100, "100"]) {
      expect(
        sanitizeDescriptors({ perimeter_mm: v as number, bbox_mm: [0, 0, 30, 20] }).perimeter_mm,
      ).toBe(100);
      expect(profilePrice(rect({ perimeter_mm: v }))).toBeCloseTo(9.245, 3);
    }
  });

  test("area cap + cross-check divergence preserved (producer exact, consumer tolerant)", () => {
    expect(sanitizeDescriptors({ area_mm2: 440, bbox_mm: [0, 0, 40, 11] }).area_mm2).toBe(440);
    // Producer exact: 440.005 > bbox area falls back.
    expect(sanitizeDescriptors({ area_mm2: 440.005, bbox_mm: [0, 0, 40, 11] }).area_mm2).toBe(440);
    // Loop-sum producer record skips the cross-check; cap still binds.
    expect(sanitizeDescriptors({ area_mm2: 1e8, bbox_mm: [0, 0, 40, 11] }, { areaIsLoopSum: true }).area_mm2).toBe(1e8);
    expect(sanitizeDescriptors({ area_mm2: 1e8 + 1, bbox_mm: [0, 0, 40, 11] }, { areaIsLoopSum: true }).area_mm2).toBe(440);
    // Consumer tolerant: 440.005 stands (price above the 440 fallback),
    // 440.02 / 441 / 1e8 / NaN price the bbox-area fallback.
    expect(facingPrice(facing({ area_mm2: 440 }))).toBeCloseTo(10.146483, 6);
    expect(facingPrice(facing({ area_mm2: 440.005 }))).toBeCloseTo(10.146709, 6);
    for (const v of [440.02, 441, 1e8, 1e8 + 1, NaN, -1]) {
      expect(facingPrice(facing({ area_mm2: v }))).toBeCloseTo(10.146483, 6);
    }
  });

  test("bbox caps: side 10000 / coord 1e6 / degenerate stand, past/inverted/non-array drop", () => {
    for (const b of [[5, 5, 5, 5], [0, 0, 10000, 20], [1e6 - 30, 0, 1e6, 20], [0, 0, 30, 20]]) {
      expect(plausibleBbox(b)).toBe(true);
      expect(plausibleNestedBbox(b)).toBe(true);
    }
    for (const b of [[0, 0, 10001, 20], [1e6 - 29, 0, 1e6 + 1, 20], [30, 20, 0, 0], [0, 0, NaN, 20], "x", [0, 0, 30], null]) {
      expect(plausibleBbox(b)).toBe(false);
      expect(plausibleNestedBbox(b)).toBe(false);
    }
    // Consumer: implausible bbox prices the absent dispatch;
    // degenerate stands as a (zero-area) facing bbox.
    const bare = (bbox_mm: unknown) =>
      facingPrice({ area_mm2: 426.265, perimeter_mm: 95.133, min_width_mm: 11, depth_mm: 3, bbox_mm, loop_count: 1, edge_ys_mm: [0, 11] } as PlanInputLayer["est"]);
    expect(bare([0, 0, 40, 11])).toBeCloseTo(7.527, 3);
    for (const b of [[40, 11, 0, 0], [0, 0, 10001, 11], [2e6, 0, 2e6 + 40, 11]]) {
      expect(bare(b)).toBeCloseTo(5.209, 3);
    }
    expect(bare([5, 5, 5, 5])).toBeCloseTo(3.303, 3); // cohort H stack: facing slices repriced degenerate dispatch 3.226->3.302521
  });

  test("hostile cross-shift: sanitize (producer) then price (consumer) == raw price", () => {
    for (const est of [
      rect({ perimeter_mm: NaN, area_mm2: Infinity, bbox_mm: [30, 20, 0, 0] }),
      rect({ perimeter_mm: 1e12, area_mm2: 1e12 }),
      rect({ perimeter_mm: -5, area_mm2: -5, bbox_mm: "hostile" }),
      rect(),
    ]) {
      const s = sanitizeDescriptors(est, { areaIsLoopSum: true });
      const merged: Record<string, unknown> = { ...est, ...s };
      if (s.perimeter_mm === undefined) delete merged.perimeter_mm;
      if (s.area_mm2 === undefined) delete merged.area_mm2;
      if (s.bbox_mm === undefined) delete merged.bbox_mm;
      const raw = pocketPrice(est);
      expect(Number.isFinite(raw)).toBe(true);
      expect(pocketPrice(merged as PlanInputLayer["est"])).toBeCloseTo(raw, 9);
      // Repeat plan byte-identical (no state carried between runs).
      expect(pocketPrice(est)).toBe(raw);
    }
  });
});

describe("descriptor caps: single definition (RED on fbc6db86)", () => {
  const toolplan = readFileSync(join(import.meta.dir, "toolplan.ts"), "utf8");
  const descriptors = readFileSync(join(import.meta.dir, "descriptors.ts"), "utf8");
  const nested = readFileSync(join(import.meta.dir, "nested_bbox.ts"), "utf8");

  test("toolplan imports the shared descriptor-cap predicates", () => {
    expect(toolplan).toContain("plausibleDescriptorPerim");
    expect(toolplan).toContain("plausibleDescriptorArea");
    expect(toolplan).toContain("plausibleRecordBox");
    expect(toolplan).toContain("plausibleBbox,");
  });

  test("toolplan defines no local descriptor-cap predicates or inline cap literals", () => {
    expect(toolplan).not.toContain("function plausibleBbox(");
    expect(toolplan).not.toContain("function plausibleRecordBox(");
    expect(toolplan).not.toContain("function plausibleRecordPoint(");
    expect(toolplan).not.toContain("function plausibleRecordPerim(");
    expect(toolplan).not.toContain("perim <= 1e6");
    expect(toolplan).not.toContain("area <= 1e8");
    expect(toolplan).not.toContain("n.orig_mm <= 1e6");
    expect(toolplan).not.toContain("Math.abs(v) > 1e6");
    expect(toolplan).not.toContain("per > 1e6");
  });

  test("nested_bbox reuses the shared bbox predicate, no local cap constants", () => {
    expect(nested).toContain('from "./descriptors.ts"');
    expect(nested).not.toContain("MAX_SIDE_MM = 10000");
    expect(nested).not.toContain("MAX_COORD_MM = 1e6");
  });

  test("caps are named exports of descriptors.ts", () => {
    for (const name of [
      "DESCRIPTOR_PERIM_CAP_MM",
      "DESCRIPTOR_AREA_CAP_MM2",
      "DESCRIPTOR_BBOX_SIDE_CAP_MM",
      "DESCRIPTOR_COORD_CAP_MM",
    ]) {
      expect(descriptors).toContain(`export const ${name}`);
    }
  });
});
