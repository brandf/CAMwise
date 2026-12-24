// Multi-loop merged-bbox gap (v426multiloopbboxgap —
// negocphantom §4.2 residual): 2x80x12 loops merged into one
// layer (union bbox 80x36, half 18) price a phantom at
// genWallOff 13.175 (oc-10, EM6.35) although every loop's own
// bbox half-width is 6 and the generator flies no ring
// (pocketRings 80x12 @13.175 = 0; sliver ring flies at excess
// 0.02 past half 6, empty at 0.03 — the 0.03 margin).
// Census on base fbc6db86: fresh classify emits loop_rings
// collapse on every pocket loop but bbox_mm only on island
// loops (loopislandattr); per-loop bbox emission on every
// loop is owned by DONE siblings v426multiloopexact /
// v426ringbboxemit awaiting cohort merge, and the collapse-
// records proven-empty guard by v426negocphantom — neither
// reads per-loop bbox as an empty proof. Collapse proof
// misses records whose collapse is capped (9999 degenerate),
// inflated, or absent; per-loop bbox is the general proof
// (inradius <= min bbox dim / 2 for any outline in its bbox).
// Stored bench census: 60 json, 348 est layers, 24 multi-
// loop, 0 loop_rings — stored/plain forms carry no per-loop
// proof and stand (negocphantom merged-bbox bound covers
// them only past the merged half).
// Pins measured first-hand on fbc6db86 (probe in
// tmp-scratch/v426multiloopbboxgap): plain oc0 32.170473 /
// oc-10 12.2009540; bbox+collapse9999 oc0 32.171891 / oc-10
// 26.838558; mixed 80x12+80x40 oc-10 63.420 (one loop cuts).
//
// Run: bun test lib/pipeline/est_pocket_multiloop_bbox_gap.test.ts
import { describe, test, expect } from "bun:test";
import { estPocket, makeEndmill, toolplanSettings } from "./toolplan.ts";
import { pocketRings } from "../execution/toolpaths.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25],
  standard_endmills_mm: [1], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
} as ToolplanConfig;
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepdown 3

type Ring = Record<string, unknown>;
const bboxRings = (collapse: number | undefined): Ring[] =>
  [0, 24].map((y) => ({
    perim_mm: 184, shrink: 8, notches: [],
    ...(collapse === undefined ? {} : { collapse_mm: collapse }),
    bbox_mm: [0, y, 80, y + 12],
  }));
function layer(rings?: Ring[], extra: Record<string, unknown> = {}) {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: 1920, perimeter_mm: 368, shrink: 16, loop_count: 2,
      min_width_mm: 12, bbox_mm: [0, 0, 80, 36], depth_mm: 3,
      notches: [], ...(rings ? { loop_rings: rings } : {}), ...extra,
    },
  } as Parameters<typeof estPocket>[0];
}
const est = (l: ReturnType<typeof layer>, oc = 0, allow = 0) =>
  estPocket(l, tool, st, null, allow, oc);

function genRings(w: number, h: number, off: number): number {
  const pts: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  const segs = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  });
  const outer = { loop: { layer: "", segs, closed: true }, pts: pts.map((p) => ({ x: p[0], y: p[1] })), islands: [] };
  return pocketRings(outer as Parameters<typeof pocketRings>[0], off, tool.stepover_mm, 3.175).rings.length;
}

describe("multi-loop per-loop bbox proven-empty guard", () => {
  test("generator anchor: 80x12 empty at genWallOff 13.175, sliver band", () => {
    expect(genRings(80, 12, 3.175)).toBe(2);
    expect(genRings(80, 12, 6.02)).toBe(1); // excess 0.02 flies
    expect(genRings(80, 12, 6.03)).toBe(0);
    expect(genRings(80, 12, 13.175)).toBe(0);
  });

  test("per-loop bbox proves empty past every half-width (oc-10 / allow10)", () => {
    expect(est(layer(bboxRings(9999)), -10)).toBe(0);
    expect(est(layer(bboxRings(9999)), 0, 10)).toBe(0);
    expect(est(layer(bboxRings(undefined)), -10)).toBe(0); // collapse absent
    expect(est(layer(bboxRings(9999)), -2.865)).toBe(0); // gen 6.04 > 6+0.03
  });

  test("tolerance sliver and legit forms byte-identical", () => {
    expect(est(layer(bboxRings(9999)), -2.845)).toBeCloseTo(19.834208, 6); // gen 6.02
    expect(est(layer(bboxRings(9999)), 0)).toBeCloseTo(32.171891, 6);
    expect(est(layer(bboxRings(6.026)), 0)).toBeCloseTo(32.171891, 6);
  });

  test("plain no-record form stands (no per-loop proof exists)", () => {
    expect(est(layer(), -10)).toBeCloseTo(12.200954, 6);
    expect(est(layer(), 0)).toBeCloseTo(32.170473, 6);
  });

  test("mixed loops: one cutting loop stands", () => {
    const mixed = {
      layer: "POCKET_D3.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 3,
      est: {
        area_mm2: 4160, perimeter_mm: 424, shrink: 16, loop_count: 2,
        min_width_mm: 12, bbox_mm: [0, 0, 80, 64], depth_mm: 3, notches: [],
        loop_rings: [
          { perim_mm: 184, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [0, 0, 80, 12] },
          { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [0, 24, 80, 64] },
        ],
      },
    } as Parameters<typeof estPocket>[0];
    // Suite-debt chunk O CODE FIX: capped collapse (9999)
    // march/entry/tail now bound by per-loop bbox half+0.03;
    // mixed = plausible-collapse twin = single 80x40 loop
    // exact (was 63.420 absent-form, 33.190 march-only).
    expect(estPocket(mixed, tool, st, null, 0, -10)).toBeCloseTo(16.945, 3);
  });

  test("hostile records never prove empty, stay finite", () => {
    const tiny: Ring[] = [
      { perim_mm: 184, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [0, 0, 1, 1] },
      { perim_mm: 184, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [0, 0, 80, 36] },
    ];
    // min_width 12 refutes the 1mm bbox claim
    expect(est(layer(tiny), -10)).toBeGreaterThan(0);
    const nan = bboxRings(9999).map((r) => ({ ...r, bbox_mm: [0, 0, NaN, 12] }));
    expect(Number.isFinite(est(layer(nan), -10))).toBe(true);
    expect(est(layer(nan), -10)).toBeGreaterThan(0);
    const inverted = bboxRings(9999).map((r) => ({ ...r, bbox_mm: [80, 12, 0, 0] }));
    expect(est(layer(inverted), -10)).toBeGreaterThan(0);
    expect(est(layer(bboxRings(9999).slice(0, 1)), -10)).toBeGreaterThan(0); // count mismatch
    const perimLie = bboxRings(9999).map((r) => ({ ...r, perim_mm: 10 }));
    expect(est(layer(perimLie), -10)).toBeGreaterThan(0); // perim sum / span refuted
    const ledge = bboxRings(9999).map((r) => ({ ...r, notches: [{ width_mm: 2, mouth_mm: 2 }] }));
    expect(est(layer(ledge), -10)).toBeGreaterThan(0); // filled form stands
    expect(est(layer(undefined, { loop_rings: "bogus" }), -10)).toBeGreaterThan(0);
    expect(Number.isFinite(est(layer(bboxRings(9999)), NaN))).toBe(true); // NaN oc finite: entry guard landed in tree (cohort H stack)
  });

  test("cross-shift: repeat plan identical, old record unchanged", () => {
    const l = layer(bboxRings(9999));
    expect(est(l, -10)).toBe(est(l, -10));
    expect(est(layer(), -10)).toBeCloseTo(12.200954, 6); // pre-fix stored form
    expect(est(layer(bboxRings(9999)), 0)).toBeCloseTo(32.171891, 6);
  });
});
